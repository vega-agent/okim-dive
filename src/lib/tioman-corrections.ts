import { createHash, randomUUID } from 'node:crypto'
import { and, eq, getTableColumns, inArray, sql, type SQL } from 'drizzle-orm'
import {
  auditLog,
  tiomanActivities,
  tiomanAllocations,
  tiomanDocumentMail,
  tiomanEntitlements,
  tiomanParticipants,
  tiomanParties,
  tiomanReceipts,
  tiomanTransfers,
} from '@/db/schema'
import { lockInstructorCalendar, type CalendarTransaction } from './instructor-availability'
import { cashKey, correctionMatches, evidenceForCash, evidenceKey, findCredit } from './payment-evidence'
import { currentCash, retireCash } from './payment-history'
import { localCalendarDate } from './payment-schedule'
import { checkTiomanReceiptAvailability, tiomanHoldOverdue, tiomanRosterSize, validDay } from './tioman-bookings'
import { paymentFacts } from './tioman-document-format'
import { documentDelivery, documentFailure, queueTiomanDocument } from './tioman-document-mail'
import { documentNumber } from './tioman-documents'
import { parseTiomanCash, tiomanAccountColumns } from './tioman-finance'
import { previewTiomanReprice, prospectiveTierMinor, type PricingParticipant } from './tioman-pricing'

type Conflict =
  | 'invalid'
  | 'stale'
  | 'closed'
  | 'attendance'
  | 'rewards'
  | 'refund'
  | 'excess'
  | 'capacity'
  | 'released'
  | 'availability'
  | 'reconfirm'
  | 'protected_fee'
  | 'group_price'
  | 'evidence_required'
  | 'evidence_conflict'
  | 'sending'

export class TiomanConflict extends Error {
  constructor(
    readonly messageKey: Conflict,
    readonly receiptId?: string,
  ) {
    super(messageKey)
  }
}

type Activity = typeof tiomanActivities.$inferSelect
type Payer = Pick<
  typeof tiomanTransfers.$inferSelect,
  'payerName' | 'payerEmail' | 'payerPhone' | 'payerUserId' | 'reference'
>
type Line = {
  participantId: string
  partyId: string
  name: string
  amountMinor: number
  feeMinor: number
  depositMinor: number
  previousNetMinor: number
  depositPortionMinor: number
  outstandingMinor: number
}

// Ordinary payments and replacements use the same frozen document and guest outbox.
// Only the caller decides the owner, availability, price and evidence link.
export async function appendTiomanCredit(
  tx: CalendarTransaction,
  activity: Activity,
  input: Payer & {
    actorId: string
    mutationKey: string
    fingerprint: string
    totalMinor: number
    bankDate: string
    lines: Line[]
    shopReconfirmed: boolean
    documentLocale: FormDataEntryValue | null
    createdAt?: SQL
  },
) {
  const {
    actorId,
    mutationKey,
    fingerprint,
    payerName,
    payerEmail,
    payerPhone,
    payerUserId,
    reference,
    totalMinor,
    bankDate,
    lines,
    shopReconfirmed,
    documentLocale,
    createdAt,
  } = input
  const transactionId = randomUUID(),
    receiptId = 'tioman-' + randomUUID(),
    version = activity.version + 1,
    activityId = activity.id
  await tx.insert(tiomanTransfers).values({
    id: transactionId,
    activityId,
    actorId,
    mutationKey,
    fingerprint,
    payerName,
    payerEmail,
    payerPhone,
    payerUserId,
    reference,
    totalMinor,
    bankDate,
    version,
    createdAt,
  })
  await tx.insert(tiomanAllocations).values(
    lines.map(({ participantId, amountMinor }) => ({
      id: randomUUID(),
      transferId: transactionId,
      activityId,
      participantId,
      amountMinor,
    })),
  )
  const facts = { payerName, bankDate, reference, totalMinor, lines }
  await tx.insert(tiomanReceipts).values({
    id: receiptId,
    transferId: transactionId,
    snapshot: {
      ...facts,
      receiptId,
      transactionId,
      currency: 'MYR',
      rateToMyr: '1',
      payerEmail,
      payerPhone,
      activityId,
      kind: activity.kind,
      shop: activity.shop,
      startDay: activity.startDay,
      endDay: activity.endDay,
      quoteVersion: activity.version,
      shopReconfirmed,
    },
  })
  if (!payerUserId)
    await queueTiomanDocument(tx, {
      id: receiptId,
      activityId,
      kind: 'payment',
      number: documentNumber('payment', receiptId),
      contact: payerEmail ?? payerPhone,
      locale: documentLocale,
      facts: paymentFacts(facts),
    })
  return { transactionId, receiptId, version }
}

function readIntent(form: FormData, receiptId: string) {
  const survivorId = String(form.get('survivorId') ?? '')
  if (['payerName', 'payerEmail', 'payerPhone', 'payerUserId', 'reference'].some((key) => form.has(key)))
    throw new TiomanConflict('invalid')
  if (survivorId) {
    if (survivorId === receiptId || ['bankDate', 'allocations', 'total'].some((key) => form.has(key)))
      throw new TiomanConflict('invalid')
    return { survivorId, bankDate: '', totalMinor: 0, allocations: [] }
  }
  const bankDate = String(form.get('bankDate') ?? '')
  const raw = String(form.get('allocations') ?? '')
  if (!validDay(bankDate) || raw.length > 300000) throw new TiomanConflict('invalid')
  try {
    return { survivorId: null, bankDate, ...parseTiomanCash(String(form.get('total') ?? ''), JSON.parse(raw)) }
  } catch {
    throw new TiomanConflict('invalid')
  }
}

async function linkedEvidence(tx: CalendarTransaction, id: string, receiptId: string) {
  const evidence = await evidenceForCash(tx, 'tioman', id)
  if (!evidence) throw new TiomanConflict('evidence_required', receiptId)
  const current = await findCredit(tx, evidence)
  if (current?.flow !== 'tioman' || current.id !== id) throw new TiomanConflict('evidence_conflict', receiptId)
  return evidenceKey(evidence)
}

async function readTransfer(tx: CalendarTransaction, receiptId: string) {
  const [source] = await tx
    .select({ transfer: tiomanTransfers, snapshot: tiomanReceipts.snapshot })
    .from(tiomanReceipts)
    .innerJoin(tiomanTransfers, eq(tiomanTransfers.id, tiomanReceipts.transferId))
    .where(and(eq(tiomanReceipts.id, receiptId), currentCash('tioman', tiomanTransfers.id)))
    .for('update')
  if (!source) throw new TiomanConflict('stale')
  return source
}

// Roster names can change after issue. Compare the immutable printed lines
// against the actual split before showing Iris what the old payer saw.
function issuedLines(snapshot: unknown, split: Map<string, number>) {
  if (!snapshot || typeof snapshot !== 'object' || !('lines' in snapshot) || !Array.isArray(snapshot.lines))
    throw new TiomanConflict('invalid')
  const remaining = new Map(split)
  const lines = snapshot.lines.map((line) => {
    const participantId: string = line?.participantId ?? (split.size === 1 ? [...split.keys()][0] : undefined)
    const amountMinor = remaining.get(participantId)
    if (!amountMinor || line?.amountMinor !== amountMinor || typeof line.name !== 'string')
      throw new TiomanConflict('invalid')
    remaining.delete(participantId)
    return { participantId, amountMinor, name: String(line.name) }
  })
  if (remaining.size) throw new TiomanConflict('invalid')
  return lines
}

async function checkEvidence(
  tx: CalendarTransaction,
  source: typeof tiomanTransfers.$inferSelect,
  receiptId: string,
  survivorId: string | null,
) {
  if (!survivorId) return { evidence: await linkedEvidence(tx, source.id, receiptId), survivor: null }
  const { transfer: survivor } = await readTransfer(tx, survivorId)
  const [existing] = await tx
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(eq(auditLog.id, cashKey('tioman', source.id)))
  if (
    existing ||
    survivor.activityId !== source.activityId ||
    source.totalMinor !== survivor.totalMinor ||
    source.bankDate !== survivor.bankDate ||
    source.payerUserId !== survivor.payerUserId ||
    source.payerName !== survivor.payerName ||
    source.payerEmail !== survivor.payerEmail ||
    source.payerPhone !== survivor.payerPhone
  )
    throw new TiomanConflict('evidence_conflict', receiptId)
  return { evidence: await linkedEvidence(tx, survivor.id, survivorId), survivor }
}

function checkTier(activity: Activity, before: PricingParticipant[], after: PricingParticipant[]) {
  const tiers = activity.courseTiersMinor
  if (!tiers || before.every((d, i) => d.depositQualified === after[i].depositQualified)) return
  const prior = before.filter((d) => d.active && d.depositQualified)
  const next = previewTiomanReprice(tiers, after, { kind: 'join' })
  const previousRate = prospectiveTierMinor(tiers, prior.length)
  const newRate = prospectiveTierMinor(tiers, next.length)
  // A lost deposit is not a withdrawal. Never apply the withdrawal rate or
  // leave a discount dependent on a group that no longer qualifies for it.
  if (
    next.some((d) => d.afterFeeMinor !== d.beforeFeeMinor) ||
    (next.length < prior.length && previousRate !== newRate && next.length > 0)
  )
    throw new TiomanConflict('group_price')
}

// Only qualified divers appear in a withdrawal's frozen roster. A single
// increase fixes the terms on both sides of that decision. More complicated
// price histories need Iris to reconcile them. Use activity versions because
// receipt dates can be corrected and transaction timestamps can tie.
async function raisedDeposits(tx: CalendarTransaction, activityId: string) {
  const { rows } = await tx.execute<{
    id: string
    version: number
    lost: boolean
    changedSpace: boolean
  }>(sql`
    select p.id, d.version,
      exists (
        select from audit_log a, json_array_elements(a.meta->'impact'->'balances') b
        where a.action='payment_corrected' and a.meta->>'flow'='tioman'
          and a.meta->'impact'->>'activityId'=p.activity_id
          and (a.meta->'versions'->>'activity')::int >= d.version
          and b->>'participantId'=p.id and b->'after'->>'depositQualified'='false'
      ) as lost,
      exists (
        select from audit_log a where a.action='tioman_rescheduled' and a.entity_id=p.activity_id
          and (a.meta->>'version')::int > d.version
          and (a.meta->'previous'->>'shop', a.meta->'previous'->>'startDay', a.meta->'previous'->>'endDay')
            is distinct from (a.meta->'current'->>'shop', a.meta->'current'->>'startDay', a.meta->'current'->>'endDay')
      ) as "changedSpace"
    from tioman_decisions d, jsonb_array_elements(d.snapshot->'rosterChanges') r,
      tioman_participants p
    where p.activity_id=${activityId} and d.snapshot->>'activityId'=p.activity_id
      and d.snapshot->>'cause'='diver_withdrawal' and r->>'participantId'=p.id
      and (r->>'beforeDepositMinor')::int=p.initial_deposit_minor
      and (r->>'afterDepositMinor')::int=p.deposit_minor
      and (r->>'netReceivedMinor')::int >= p.initial_deposit_minor
      and (select count(*) from tioman_price_changes c where c.participant_id=p.id
        and c.old_deposit_minor<>c.new_deposit_minor)=1`)
  return rows
}

// The caller holds lockEvidence and has verified the owner. Keep calculation
// read-only until the caller has checked the signed review and any matches.
export async function calculateTiomanCorrection(tx: CalendarTransaction, form: FormData, receiptId: string) {
  const activityId = String(form.get('activityId') ?? '')
  const expectedVersion = Number(form.get('expectedVersion'))
  const shopReconfirmed = form.get('shopReconfirmed') === 'on'
  const { survivorId, bankDate, totalMinor, allocations } = readIntent(form, receiptId)
  if (!activityId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new TiomanConflict('invalid')
  await lockInstructorCalendar(tx)
  const [activity] = await tx.select().from(tiomanActivities).where(eq(tiomanActivities.id, activityId)).for('update')
  if (!activity) throw new TiomanConflict('invalid')
  if (activity.version !== expectedVersion) throw new TiomanConflict('stale')
  const parties = await tx
    .select()
    .from(tiomanParties)
    .where(eq(tiomanParties.activityId, activityId))
    .orderBy(tiomanParties.id)
    .for('update')
  const divers = await tx
    .select({
      id: tiomanParticipants.id,
      partyId: tiomanParticipants.partyId,
      name: tiomanParticipants.name,
      ...tiomanAccountColumns,
    })
    .from(tiomanParticipants)
    .where(eq(tiomanParticipants.activityId, activityId))
    .orderBy(tiomanParticipants.id)
    .for('update')
  const now = new Date()
  const today = localCalendarDate(now, 'Asia/Kuala_Lumpur')
  if (activity.startDay <= today) throw new TiomanConflict('closed')
  if (bankDate > today) throw new TiomanConflict('invalid')
  const { transfer: source, snapshot } = await readTransfer(tx, receiptId)
  if (source.activityId !== activityId) throw new TiomanConflict('invalid')
  const { evidence, survivor } = await checkEvidence(tx, source, receiptId, survivorId)
  const [mail] = await tx
    .select({ ...getTableColumns(tiomanDocumentMail), failure: documentFailure })
    .from(tiomanDocumentMail)
    .where(eq(tiomanDocumentMail.id, receiptId))
    .for('update')
  if (mail?.status === 'sending') throw new TiomanConflict('sending', receiptId)

  // Original activity versions order transfers even when PostgreSQL timestamps
  // tie or a payment has already been replaced several times.
  const history = await tx
    .select({
      transferId: tiomanTransfers.id,
      participantId: tiomanAllocations.participantId,
      amountMinor: tiomanAllocations.amountMinor,
      bankDate: tiomanTransfers.bankDate,
      position: sql<number>`coalesce((select original.version from tioman_transfers original
      where original.id=${auditLog.meta}->>'orderId'),${tiomanTransfers.version})`,
    })
    .from(tiomanAllocations)
    .innerJoin(tiomanTransfers, eq(tiomanTransfers.id, tiomanAllocations.transferId))
    .leftJoin(auditLog, sql`${auditLog.id}=${cashKey('tioman', '')}||${tiomanTransfers.id}`)
    .where(and(eq(tiomanTransfers.activityId, activityId), currentCash('tioman', tiomanTransfers.id)))
    .orderBy(tiomanAllocations.participantId, tiomanTransfers.version)
  const original = history.filter((row) => row.transferId === source.id)
  if (original.reduce((sum, row) => sum + row.amountMinor, 0) !== source.totalMinor) throw new TiomanConflict('invalid')
  const old = new Map(original.map((row) => [row.participantId, row.amountMinor]))
  const revised = new Map(allocations.map((row) => [row.participantId, row.amountMinor]))
  if (
    source.bankDate === bankDate &&
    old.size === revised.size &&
    allocations.every((row) => row.amountMinor === old.get(row.participantId))
  )
    throw new TiomanConflict('invalid')
  const ids = new Set([...old.keys(), ...revised.keys()])
  const affected = divers.filter((d) => ids.has(d.id))
  if (affected.length !== ids.size) throw new TiomanConflict('invalid')
  const [award] = await tx
    .select({ id: tiomanEntitlements.id })
    .from(tiomanEntitlements)
    .where(inArray(tiomanEntitlements.participantId, [...ids]))
    .limit(1)
  if (award) throw new TiomanConflict('rewards')
  if ((await tiomanRosterSize(tx, activityId)) > activity.capacity) throw new TiomanConflict('capacity')
  const partyById = new Map(parties.map((p) => [p.id, p]))
  const previousNet = (participantId: string) => history
    .filter((row) => row.participantId === participantId && row.position < original[0].position)
    .reduce((sum, row) => sum + row.amountMinor, 0)
  const reducingRaisedDeposit = affected.some(
    (d) => d.originalDepositMinor < d.depositMinor && (revised.get(d.id) ?? 0) < (old.get(d.id) ?? 0),
  )
  const raises = reducingRaisedDeposit ? await raisedDeposits(tx, activityId) : []
  const balances = affected.map((d) => {
    const party = partyById.get(d.partyId)!
    if (party.holdStatus === 'released') throw new TiomanConflict('released')
    if (d.actualRefundsMinor) throw new TiomanConflict('refund')
    if (d.attendanceState !== 'pending' || d.completedAt || d.hasAttended) throw new TiomanConflict('attendance')
    if (d.deliveryState !== 'active' || d.revisedValueMinor !== null || d.visitChargesMinor)
      throw new TiomanConflict('closed')
    const amount = revised.get(d.id) ?? 0
    const net = d.netReceivedMinor - (old.get(d.id) ?? 0) + amount
    if (net > d.feeMinor) throw new TiomanConflict('excess')
    if (d.settledOnce && net < d.feeMinor) throw new TiomanConflict('protected_fee')
    // A reduced group fee may have lowered this very deposit. Do not let
    // the resulting discount retrospectively qualify the transfer that
    // earned it, even if all divers would meet today's lower threshold.
    if (
      activity.courseTiersMinor &&
      d.depositQualifiedAt &&
      d.originalDepositMinor > d.depositMinor &&
      net < d.originalDepositMinor &&
      net < d.netReceivedMinor
    )
      throw new TiomanConflict('group_price')
    const paidByStart = history
      .filter((row) => row.participantId === d.id && row.bankDate <= activity.startDay)
      .reduce((sum, row) => sum + row.amountMinor, 0)
    const revisedAtStart = paidByStart - (source.bankDate <= activity.startDay ? (old.get(d.id) ?? 0) : 0) + amount
    const meetsDeposit = net > 0 && net >= d.depositMinor
    let preserve = net > 0 && net >= d.netReceivedMinor
    if (
      !meetsDeposit && !preserve && net > 0 && net >= d.originalDepositMinor &&
      (d.depositQualifiedAt || d.placeSecuredAt)
    ) {
      const raise = raises.find((row) => row.id === d.id)
      if (!raise || (raise.changedSpace && d.placeSecuredAt)) throw new TiomanConflict('group_price')
      // After a loss, any new qualification required the higher deposit.
      // Otherwise only cash already in place at withdrawal proves coverage.
      if (!raise.lost) {
        const covered = history
          .filter((row) => row.participantId === d.id && row.position < raise.version)
          .reduce((sum, row) => sum + (row.transferId === source.id ? amount : row.amountMinor), 0)
        if (covered < d.originalDepositMinor) throw new TiomanConflict('group_price')
        preserve = true
      }
    }
    return {
      participantId: d.id,
      partyId: d.partyId,
      name: d.name,
      feeMinor: d.feeMinor,
      depositMinor: d.depositMinor,
      holdStatus: party.holdStatus,
      holdDeadline: party.holdDeadline,
      overdue: tiomanHoldOverdue(party, now),
      before: {
        netReceivedMinor: d.netReceivedMinor,
        outstandingMinor: d.outstandingMinor,
        depositQualified: !!d.depositQualifiedAt,
        placeSecured: !!d.placeSecuredAt,
        settledOnce: d.settledOnce,
        settledByStart: paidByStart >= d.feeMinor,
      },
      after: {
        netReceivedMinor: net,
        outstandingMinor: d.feeMinor - net,
        depositQualified: meetsDeposit || (preserve && !!d.depositQualifiedAt),
        placeSecured: meetsDeposit || (preserve && !!d.placeSecuredAt),
        settledOnce: net === d.feeMinor,
        settledByStart: revisedAtStart >= d.feeMinor,
      },
    }
  })
  for (const party of parties) {
    const rows = balances.filter((b) => b.partyId === party.id)
    if (!rows.length) continue
    // Losing coverage on an expired hold restores overdue review. The hold
    // remains in force for review, but cannot secure a new diver on its own.
    const needsShop = rows.some(
      (row) => row.before.placeSecured !== row.after.placeSecured && !(row.overdue && !row.after.placeSecured),
    )
    const available = await checkTiomanReceiptAvailability(tx, party.id, !needsShop || shopReconfirmed)
    if (available.status === 'reconfirm') throw new TiomanConflict('reconfirm')
    if (available.status !== 'ready') throw new TiomanConflict('availability')
  }
  const roster = divers.map((d) => ({
    id: d.id,
    feeMinor: d.baseFeeMinor,
    depositMinor: d.depositMinor,
    netReceivedMinor: d.netReceivedMinor,
    depositQualified: !!d.depositQualifiedAt,
    settledOnce: d.settledOnce,
    attendanceState: d.attendanceState,
    active:
      partyById.get(d.partyId)!.holdStatus !== 'released' &&
      ['active', 'reschedule_required'].includes(d.deliveryState),
  }))
  checkTier(
    activity,
    roster,
    roster.map((d) => ({ ...d, ...balances.find((b) => b.participantId === d.id)?.after })),
  )
  const { payerName, payerEmail, payerPhone, payerUserId, reference } = source
  const lines = allocations.map(({ participantId, amountMinor }) => {
    const { partyId, name, feeMinor, depositMinor } = balances.find((b) => b.participantId === participantId)!
    const previousNetMinor = previousNet(participantId)
    return {
      participantId,
      partyId,
      name,
      feeMinor,
      depositMinor,
      amountMinor,
      previousNetMinor,
      depositPortionMinor: Math.min(amountMinor, Math.max(0, depositMinor - previousNetMinor)),
      outstandingMinor: feeMinor - previousNetMinor - amountMinor,
    }
  })
  const matches = survivor
    ? []
    : await correctionMatches(
        tx,
        { currency: 'MYR', amountMinor: totalMinor, day: bankDate, reference },
        { flow: 'tioman', cashId: source.id },
      )
  const before = {
    payerName,
    bankDate: source.bankDate,
    reference,
    totalMinor: source.totalMinor,
    lines: issuedLines(snapshot, old),
  }
  const after = survivor ? null : { payerName, bankDate, reference, totalMinor, lines }
  const impact = {
    flow: 'tioman' as const,
    activityId,
    startDay: activity.startDay,
    shop: activity.shop,
    shopReconfirmed,
    balances,
    survivorId,
    matches,
    receipts: [
      {
        receiptId,
        receiptNo: documentNumber('payment', receiptId),
        mailStatus: mail ? documentDelivery(mail).status : null,
        attemptedAt: mail?.attemptedAt?.toISOString() ?? null,
        evidence,
        before,
        after,
      },
    ],
  }
  const versions = {
    activity: activity.version,
    parties: parties.map((p) => [p.id, p.version]),
    transferId: source.id,
    survivorTransferId: survivor?.id ?? null,
    recordedAt: source.createdAt.toISOString(),
  }
  async function post(actor: string, correctionId: string) {
    const replacement = survivor
      ? null
      : await appendTiomanCredit(tx, activity, {
          actorId: actor,
          mutationKey: correctionId,
          fingerprint: createHash('sha256').update(JSON.stringify(impact)).digest('hex'),
          payerName,
          payerEmail,
          payerPhone,
          payerUserId,
          reference,
          bankDate,
          totalMinor,
          lines,
          shopReconfirmed,
          documentLocale: form.get('documentLocale'),
          createdAt: sql`(select created_at from tioman_transfers where id=${source.id})`,
        })
    await retireCash(tx, {
      flow: 'tioman',
      actorUserId: actor,
      cashId: source.id,
      correctionId,
      replacementId: survivor?.id ?? replacement!.transactionId,
      duplicate: !!survivor,
    })
    for (const { participantId, before, after } of balances) {
      await tx
        .update(tiomanParticipants)
        .set({
          depositQualifiedAt: after.depositQualified ? (before.depositQualified ? undefined : now) : null,
          placeSecuredAt: after.placeSecured ? (before.placeSecured ? undefined : now) : null,
          settledOnce: after.settledOnce,
        })
        .where(eq(tiomanParticipants.id, participantId))
    }
    await tx
      .update(tiomanActivities)
      .set({ version: activity.version + 1 })
      .where(eq(tiomanActivities.id, activityId))
    const receiptIds = replacement ? [replacement.receiptId] : []
    return { receiptIds, forwardIds: payerUserId ? [] : receiptIds, survivorId }
  }
  return { impact, versions, post }
}
