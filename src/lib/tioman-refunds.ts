import { currentCash } from './payment-history'
import { createHash, randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { auditLog, tiomanActivities, tiomanAllocations, tiomanReceipts, tiomanParticipants, tiomanRefunds, tiomanTransfers } from '@/db/schema'
import { lockInstructorCalendar, type CalendarTransaction } from './instructor-availability'
import { documentNumber, verifiedDocumentOwner } from './tioman-documents'
import { queueTiomanDocument } from './tioman-document-mail'
import { correctTiomanSpendAward } from './tioman-rewards'
import { localCalendarDate, parseMoneyMinor } from './payment-schedule'
import { validDay } from './tioman-bookings'
import { InvalidTiomanCash, readTiomanAccount } from './tioman-finance'

export type TiomanRefundResult =
  { status: 'saved'; refundId: string; version: number } | { status: 'invalid'; field: string } | { status: 'stale' }

function refundIntent(form: FormData) {
  function text(key: string, limit: number) {
    const value = form.get(key)
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new InvalidTiomanCash(key)
    return value.trim()
  }
  const bankDate = text('bankDate', 10)
  if (!validDay(bankDate) || bankDate > localCalendarDate(new Date(), 'Asia/Kuala_Lumpur'))
    throw new InvalidTiomanCash('bankDate')
  let amountMinor: number
  try {
    amountMinor = parseMoneyMinor(text('amount', 20))
  } catch {
    throw new InvalidTiomanCash('amount')
  }
  if (amountMinor < 1 || amountMinor > 2147483647) throw new InvalidTiomanCash('amount')
  const expectedVersion = Number(text('expectedVersion', 12))
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new InvalidTiomanCash('expectedVersion')
  return {
    activityId: text('activityId', 200),
    participantId: text('participantId', 200),
    allocationId: text('allocationId', 200),
    mutationKey: text('mutationKey', 128),
    expectedVersion,
    bankDate,
    amountMinor,
    reason: text('reason', 1000),
    ...(form.get('completedCorrection') === 'on' ? { completedCorrection: true } : {}),
  }
}

export async function postTiomanRefund(
  tx: CalendarTransaction,
  form: FormData,
  actorId: string,
): Promise<TiomanRefundResult> {
  const intent = refundIntent(form)
  const { activityId, participantId, allocationId, amountMinor, mutationKey, expectedVersion, bankDate, reason } =
    intent
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([actorId, intent]))
    .digest('hex')
  await lockInstructorCalendar(tx)
  const [activity] = await tx
    .select({ version: tiomanActivities.version })
    .from(tiomanActivities)
    .where(eq(tiomanActivities.id, activityId))
    .for('update')
  const [prior] = await tx.select().from(tiomanRefunds).where(eq(tiomanRefunds.mutationKey, mutationKey))
  if (prior) {
    if (prior.fingerprint !== fingerprint) return { status: 'invalid', field: 'mutationKey' }
    return { status: 'saved', refundId: prior.id, version: prior.version }
  }
  if (!activity) return { status: 'invalid', field: 'activityId' }
  if (activity.version !== expectedVersion) return { status: 'stale' }
  const [diver] = await tx
    .select({ name: tiomanParticipants.name })
    .from(tiomanParticipants)
    .where(and(eq(tiomanParticipants.id, participantId), eq(tiomanParticipants.activityId, activityId)))
    .for('update')
  if (!diver) return { status: 'invalid', field: 'participantId' }
  const [source] = await tx
    .select({
      amountMinor: tiomanAllocations.amountMinor, bankDate: tiomanTransfers.bankDate,
      payerName: tiomanTransfers.payerName, payerEmail: tiomanTransfers.payerEmail,
      payerPhone: tiomanTransfers.payerPhone, payerUserId: tiomanTransfers.payerUserId, receiptId: tiomanReceipts.id,
    })
    .from(tiomanAllocations)
    .innerJoin(tiomanTransfers, eq(tiomanTransfers.id, tiomanAllocations.transferId))
    .innerJoin(tiomanReceipts, eq(tiomanReceipts.transferId, tiomanTransfers.id))
    .where(
      and(
        eq(tiomanAllocations.id, allocationId),
        currentCash('tioman', tiomanTransfers.id),
        eq(tiomanAllocations.participantId, participantId),
        eq(tiomanAllocations.activityId, activityId),
      ),
    )
    .for('update')
  if (!source) return { status: 'invalid', field: 'allocationId' }
  if (bankDate < source.bankDate) return { status: 'invalid', field: 'bankDate' }
  const [refunds] = await tx
    .select({
      paid: sql<number>`coalesce(sum(${tiomanRefunds.amountMinor}),0)`.mapWith(Number),
    })
    .from(tiomanRefunds)
    .where(eq(tiomanRefunds.allocationId, allocationId))
  const account = await readTiomanAccount(tx, participantId)
  if (intent.completedCorrection && account.attendanceState !== 'completed')
    return { status: 'invalid', field: 'attendanceState' }
  const limit = intent.completedCorrection ? account.netReceivedMinor : account.refundDueMinor
  if (amountMinor > source.amountMinor - refunds.paid || amountMinor > limit)
    return { status: 'invalid', field: 'amount' }
  const refundId = randomUUID()
  const version = activity.version + 1
  const documentId = 'tioman-refund-' + refundId
  const documentUserId = source.payerUserId ?? await verifiedDocumentOwner(tx, source.payerEmail)
  const documentSnapshot = {
    name: source.payerName, date: bankDate, reference: documentNumber('payment', source.receiptId),
    lines: [{ en: diver.name, zh: diver.name, amountMinor }], totalMinor: amountMinor,
  }
  await tx.insert(tiomanRefunds).values({
    id: refundId, documentSnapshot, documentUserId,
    allocationId,
    amountMinor,
    bankDate,
    reason,
    actorId,
    mutationKey,
    fingerprint,
    version,
  })
  if (!documentUserId) {
    await queueTiomanDocument(tx, {
      id: documentId, activityId, kind: 'refund', number: documentNumber('refund', documentId),
      facts: documentSnapshot, contact: source.payerEmail ?? source.payerPhone, locale: form.get('documentLocale'),
    })
  }
  if (intent.completedCorrection && amountMinor > account.refundDueMinor) {
    const revisedFeeMinor = account.feeMinor - (amountMinor - account.refundDueMinor)
    await tx.update(tiomanParticipants).set({ revisedValueMinor: revisedFeeMinor })
      .where(eq(tiomanParticipants.id, participantId))
    await tx.insert(auditLog).values({
      id: randomUUID(), actorUserId: actorId, entity: 'tioman_participant', entityId: participantId,
      action: 'tioman_completed_fee_correction',
      meta: { refundId, allocationId, reason, previousFeeMinor: account.feeMinor, revisedFeeMinor },
    })
  }
  if (account.attendanceState === 'completed')
    await correctTiomanSpendAward(tx, participantId, allocationId, refundId, amountMinor, actorId)
  await tx.update(tiomanActivities).set({ version }).where(eq(tiomanActivities.id, activityId))
  return { status: 'saved', refundId, version }
}
