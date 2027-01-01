import { createHash } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { auditLog } from '@/db/schema'
import { requireLinkedRosterOwner } from './tioman-roster-owner'
import type { PaymentTransaction } from './payment-queries'

export type CashFlow = 'overseas' | 'tioman'
export type BankEvidence = { receivingAccount: string } & (
  { bankId: string } | { statementPeriod: string; statementLine: number }
)
export type EvidenceHint = { ending: string } | { month: string; line: number }
export function evidenceHint(bank: BankEvidence): EvidenceHint {
  return 'bankId' in bank
    ? { ending: bank.bankId.length > 4 ? bank.bankId.slice(-4) : '' }
    : { month: bank.statementPeriod, line: bank.statementLine }
}
type CreditMatch = { flow: CashFlow; receiptId: string; hint: EvidenceHint | null }
export type EvidenceConflict =
  | { status: 'already_recorded' }
  | { status: 'owner_required' }
  | { status: 'possible_duplicate'; paymentId: string; matches: CreditMatch[]; distinctFrom: string }
  | { status: 'legacy_match'; paymentId: string; matches: CreditMatch[] }
export class InvalidEvidence extends Error {}

export function parseEvidence(form: FormData): BankEvidence {
  function field(name: string, max: number) {
    const values = form.getAll(name)
    const raw = values[0] ?? ''
    if (values.length > 1 || typeof raw !== 'string' || raw.length > max) throw new InvalidEvidence()
    const value = raw.normalize('NFKC').trim().replace(/\s+/gu, ' ').toUpperCase()
    if (/[\p{Cc}\p{Cf}]/u.test(value) || value.length > max) throw new InvalidEvidence()
    return value
  }
  const receivingAccount = field('receivingAccount', 80)
  const bankId = field('bankId', 128).replaceAll(' ', '')
  const statementPeriod = field('statementPeriod', 7)
  const line = field('statementLine', 10)
  if (!/[\p{L}\p{N}]/u.test(receivingAccount)) throw new InvalidEvidence()
  if (bankId && /[\p{L}\p{N}]/u.test(bankId) && !statementPeriod && !line) return { receivingAccount, bankId }
  if (bankId || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(statementPeriod) || !/^\d+$/.test(line) || !Number(line))
    throw new InvalidEvidence()
  return { receivingAccount, statementPeriod, statementLine: Number(line) }
}

export const evidenceKey = (evidence: BankEvidence) =>
  'bank-evidence:' + createHash('sha256').update(JSON.stringify(evidence)).digest('hex')
export const cashKey = (flow: CashFlow, id: string) => 'cash-evidence:' + flow + ':' + id
export const retiredKey = (flow: CashFlow, id: string) => 'cash-retired:' + flow + ':' + id

// Acquire before calendar, trip and booking locks. READ COMMITTED sees the winner
// in the following statement even when the two forms name different workflows.
export async function lockEvidence(tx: PaymentTransaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('payment-evidence',0))`)
}

export async function retiredCash(tx: PaymentTransaction, flow: CashFlow, id: string) {
  const [row] = await tx
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(eq(auditLog.id, retiredKey(flow, id)))
  return Boolean(row)
}

// Keep one permanent key per credit. Corrections append the cash-side pointer for
// each replacement, leaving the original evidence and request fingerprints intact.
export async function saveEvidence(
  tx: PaymentTransaction,
  actorUserId: string,
  flow: CashFlow,
  cashId: string,
  evidence: BankEvidence,
  distinctFrom: string | null = null,
) {
  const key = evidenceKey(evidence)
  const base = { actorUserId, entity: 'bank_evidence', entityId: cashId }
  await tx.insert(auditLog).values([
    { ...base, id: key, action: 'bank_credit_identified', meta: { flow, evidence } },
    { ...base, id: cashKey(flow, cashId), action: 'cash_evidence_linked', meta: { key, distinctFrom } },
  ])
}

export async function evidenceForCash(tx: PaymentTransaction, flow: CashFlow, cashId: string) {
  const {
    rows: [row],
  } = await tx.execute<{ evidence: BankEvidence }>(sql`
    select bank.meta->'evidence' as evidence from audit_log cash
    join audit_log bank on bank.id=cash.meta->>'key' where cash.id=${cashKey(flow, cashId)}`)
  return row?.evidence ?? null
}

export async function findCredit(tx: PaymentTransaction, evidence: BankEvidence) {
  // UNION also terminates a corrupt cycle. Never release the original key.
  const {
    rows: [row],
  } = await tx.execute<{ flow: CashFlow; id: string }>(sql`
    with recursive history(flow,id) as (
      select meta->>'flow', entity_id from audit_log where id=${evidenceKey(evidence)}
      union
      select h.flow, event.meta->>'replacementId' from history h
      join audit_log event on event.id='cash-retired:'||h.flow||':'||h.id
      where event.meta->>'replacementId' is not null
    )
    select h.* from history h left join audit_log event on event.id='cash-retired:'||h.flow||':'||h.id
    order by (event.id is null) desc limit 1`)
  return row
}

type CreditFacts = { currency: string; amountMinor: number; day: string; reference: string }
type CashSource = { flow: CashFlow; cashId: string }

async function creditCandidates(
  tx: PaymentTransaction,
  { currency, amountMinor, day, reference }: CreditFacts,
  exclude?: CashSource,
) {
  // A changed diver can also change the payer-facing reference. Prefer exact
  // reference matches, but require separate evidence even across bookings.
  const { rows } = await tx.execute<{
    flow: CashFlow; receiptId: string; evidenceKey: string | null; bank: BankEvidence | null
  }>(sql`
    with candidates as (
      select 'overseas' as flow,p.id,p.id as receipt,coalesce(c.reference,p.booking_id) as reference,
        p.verified_at at time zone 'UTC' as recorded
      from payments p left join payment_claims c on c.id=p.claim_id
      where p.verified_at is not null and p.kind<>'refund' and p.currency=${currency}
        and p.amount=${amountMinor}::numeric/100
        and coalesce(p.receipt_snapshot->>'paidOn',to_char(c.paid_on,'YYYY-MM-DD'),
          case when coalesce(c.reference,p.booking_id)=${reference} then ${day} end)=${day}
      union all
      select 'tioman', t.id, r.id, t.reference, t.created_at
      from tioman_transfers t join tioman_receipts r on r.transfer_id=t.id
      where ${currency}='MYR' and t.total_minor=${amountMinor}::bigint and t.bank_date=${day}::date
    )
    select c.flow, c.receipt as "receiptId", bank.id as "evidenceKey", bank.meta->'evidence' as bank
    from candidates c
    left join audit_log e on e.id='cash-evidence:'||c.flow||':'||c.id
    left join audit_log bank on bank.id=e.meta->>'key' and bank.action='bank_credit_identified'
      and bank.meta->>'flow'=c.flow and bank.meta->>'evidence' is not null
    where not exists (select 1 from audit_log retired where retired.id='cash-retired:'||c.flow||':'||c.id)
      ${exclude ? sql`and (c.flow<>${exclude.flow} or c.id<>${exclude.cashId})` : sql``}
    order by (bank.id is null) desc, (c.reference=${reference}) desc, c.recorded desc,c.id desc,c.flow`)
  return rows
}

export class UnlinkedMatch extends Error {
  constructor(
    readonly flow: CashFlow,
    readonly receiptId: string,
  ) {
    super('Link the matching receipt first')
  }
}

// Corrections sign the entire list, including the evidence pointers. A new
// match must invalidate review even when another match still ranks first.
export async function correctionMatches(tx: PaymentTransaction, input: CreditFacts, source: CashSource) {
  const candidates = await creditCandidates(tx, input, source)
  return candidates.map(({ flow, receiptId, evidenceKey }) => {
    if (!evidenceKey) throw new UnlinkedMatch(flow, receiptId)
    return { flow, receiptId, evidenceKey }
  })
}

export async function checkCredit(
  tx: PaymentTransaction,
  actor: string,
  evidence: BankEvidence,
  input: CreditFacts & { distinctFrom: string | null },
): Promise<EvidenceConflict | null> {
  if (await findCredit(tx, evidence)) return { status: 'already_recorded' }
  const candidates = await creditCandidates(tx, input)
  if (!candidates.length) {
    if (input.distinctFrom) throw new InvalidEvidence()
    return null
  }
  // Only Iris can confirm equal credits, even if a client submits the earlier
  // receipt ID directly without first displaying the warning.
  try {
    await requireLinkedRosterOwner(tx, true, actor)
  } catch (error) {
    if (error instanceof Error && error.message === 'Forbidden') return { status: 'owner_required' }
    throw error
  }
  const paymentId = candidates[0].receiptId
  const matches = candidates.map(({ flow, receiptId, bank }) => ({
    flow, receiptId, hint: bank ? evidenceHint(bank) : null,
  }))
  if (matches.some((match) => !match.hint)) return { status: 'legacy_match', paymentId, matches }
  // Keep existing single-receipt retries valid. For multiple matches, bind
  // the confirmation to every current receipt and immutable evidence link.
  const distinctFrom = candidates.length === 1 ? paymentId : createHash('sha256')
    .update(JSON.stringify(candidates.map(({ flow, receiptId, evidenceKey }) => [flow, receiptId, evidenceKey])))
    .digest('hex')
  if (input.distinctFrom !== distinctFrom) return { status: 'possible_duplicate', paymentId, matches, distinctFrom }
  return null
}

export async function linkReceipt(
  tx: PaymentTransaction,
  actor: string,
  flow: CashFlow,
  receiptId: string,
  evidence: BankEvidence,
) {
  const {
    rows: [cash],
  } = await tx.execute<{ id: string }>(
    flow === 'overseas'
      ? sql`select id from payments where id=${receiptId} and verified_at is not null and kind<>'refund'
        and receipt_no is not null and receipt_snapshot is not null for update`
      : sql`select transfer_id as id from tioman_receipts where id=${receiptId} for update`,
  )
  if (!cash || (await retiredCash(tx, flow, cash.id))) return { status: 'invalid' as const }
  const current = await evidenceForCash(tx, flow, cash.id)
  if (current && evidenceKey(current) === evidenceKey(evidence)) return { status: 'linked' as const }
  if (current || (await findCredit(tx, evidence))) return { status: 'already_recorded' as const }
  await saveEvidence(tx, actor, flow, cash.id, evidence)
  return { status: 'linked' as const }
}
