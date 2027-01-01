import { and, eq, inArray, isNotNull, ne, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { auditLog, payments, overseasGuestMail, tiomanReceipts, tiomanDocumentMail } from '@/db/schema'
import { cashKey, retiredKey, type CashFlow } from './payment-evidence'
import type { PaymentTransaction } from './payment-queries'
import { requireLinkedRosterOwner } from './tioman-roster-owner'

// Nested SQL preserves the outer column's qualifier in single-table Drizzle
// projections. A bare "id" inside the subquery would match the audit row.
export function currentCash(flow: CashFlow, id: SQLWrapper): SQL<boolean> {
  return sql<boolean>`not exists (select 1 from audit_log retired
    where retired.id = ${retiredKey(flow, '')} || ${sql`${id}`})`
}

export const currentGuestMail = sql`(${overseasGuestMail.kind} <> 'receipt' or
  ${currentCash('overseas', sql`substring(${overseasGuestMail.id} from 9)`)})`

// Each correction copies the original ID so the secondary sort remains stable
// even when a replacement UUID would place an instalment on the other side of a tie.
export const paymentOrderId = sql<string>`coalesce((select link.meta->>'orderId' from audit_log link
  where link.id = ${cashKey('overseas', '')} || ${sql`${payments.id}`}), ${payments.id})`

type Retirement = {
  actorUserId: string
  flow: CashFlow
  cashId: string
  replacementId: string
  correctionId: string
  duplicate?: boolean
}

// Caller holds lockEvidence and the workflow locks and has inserted the new
// receipt (or verified a duplicate's survivor). Failures abort that transaction.
export async function retireCash(tx: PaymentTransaction, input: Retirement) {
  const { actorUserId, flow, cashId, replacementId, correctionId, duplicate = false } = input
  await requireLinkedRosterOwner(tx, true, actorUserId)
  const ids = [cashId, replacementId]
  const receipts =
    flow === 'overseas'
      ? await tx
          .select({ id: payments.id, cash: payments.id })
          .from(payments)
          .where(
            and(
              inArray(payments.id, ids),
              isNotNull(payments.verifiedAt),
              isNotNull(payments.receiptNo),
              ne(payments.kind, 'refund'),
              currentCash(flow, payments.id),
            ),
          )
      : await tx
          .select({ id: tiomanReceipts.id, cash: tiomanReceipts.transferId })
          .from(tiomanReceipts)
          .where(and(inArray(tiomanReceipts.transferId, ids), currentCash(flow, tiomanReceipts.transferId)))
  const receipt = receipts.find((row) => row.cash === cashId)
  if (!receipt || receipts.length !== 2) throw Error('Both receipts must be current')

  const [mail] =
    flow === 'overseas'
      ? await tx
          .select({ status: overseasGuestMail.status })
          .from(overseasGuestMail)
          .where(eq(overseasGuestMail.id, 'receipt:' + receipt.id))
          .for('update')
      : await tx
          .select({ status: tiomanDocumentMail.status })
          .from(tiomanDocumentMail)
          .where(eq(tiomanDocumentMail.id, receipt.id))
          .for('update')
  if (mail?.status === 'sending') throw Error('Receipt delivery in progress')

  const [link] = await tx
    .select({ meta: auditLog.meta })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.id, cashKey(flow, duplicate ? replacementId : cashId)),
        sql`exists (select 1 from audit_log bank where bank.id = ${auditLog.meta}->>'key'
        and bank.action = 'bank_credit_identified' and bank.meta->>'flow' = ${flow}
        and bank.meta->>'evidence' is not null)`,
      ),
    )
  const key = link?.meta?.key
  if (typeof key !== 'string') throw Error('Link the bank entry first')
  if (!duplicate) {
    await tx.insert(auditLog).values({
      id: cashKey(flow, replacementId),
      actorUserId,
      entity: 'bank_evidence',
      entityId: replacementId,
      action: 'cash_evidence_linked',
      meta: { key, distinctFrom: link.meta?.distinctFrom ?? null, orderId: link.meta?.orderId ?? cashId },
    })
  }
  const mailStatus = mail?.status ?? null
  await tx.insert(auditLog).values({
    id: retiredKey(flow, cashId),
    actorUserId,
    entity: 'payment',
    entityId: cashId,
    action: 'cash_retired',
    meta: { flow, correctionId, replacementId, duplicate, receiptId: receipt.id, mailStatus },
  })
  return { receiptId: receipt.id, mailStatus }
}
