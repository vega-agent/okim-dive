'use server'

import { createHash } from 'node:crypto'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import {
  tiomanActivities,
  tiomanParties,
  tiomanParticipants,
  tiomanTransfers,
  tiomanReceipts,
  tiomanVisits,
} from '@/db/schema'
import { checkCredit, InvalidEvidence, lockEvidence, parseEvidence, retiredCash, saveEvidence, type EvidenceConflict } from './payment-evidence'
import { requireInstructor } from './portal-actions'
import { checkTiomanReceiptAvailability } from './tioman-bookings'
import { checkInstructorDates, lockInstructorCalendar, type CalendarConflict } from './instructor-availability'
import { localCalendarDate } from './payment-schedule'
import { commitTiomanOutcome } from './tioman-completion'
import { commitTiomanCancellation } from './tioman-cancellation-action'
import { applyTiomanRosterPrice } from './tioman-roster-price'
import { requireLinkedRosterOwner } from './tioman-roster-owner'
import { verifiedDocumentOwner } from './tioman-documents'
import { appendTiomanCredit } from './tioman-corrections'
import { deliverTiomanDocument } from './tioman-document-mail'
import { postTiomanRefund } from './tioman-refunds'
import { InvalidTiomanCash, parseTiomanCash, tiomanAccountColumns } from './tioman-finance'

type Saved = { status: 'saved'; transactionId: string; receiptId: string; version: number; mailUnconfirmed?: boolean }
export type TiomanPaymentResult =
  | Saved
  | EvidenceConflict
  | { status: 'invalid'; field: string }
  | { status: 'stale' | 'reconfirm' }
  | { status: 'conflict'; conflicts: CalendarConflict[] }

class PaymentRejected extends Error {
  constructor(readonly result: TiomanPaymentResult) {
    super(result.status)
  }
}
function invalid(field: string): never {
  throw new InvalidTiomanCash(field)
}

function paymentIntent(form: FormData) {
  const field = (key: string, max: number, optional = false) => {
    const raw = form.get(key)
    if (raw !== null && typeof raw !== 'string') invalid(key)
    const value = (raw ?? '').trim()
    if ((!optional && !value) || value.length > max) invalid(key)
    return value
  }
  const activityId = field('activityId', 200)
  const expectedVersion = Number(field('expectedVersion', 12))
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) invalid('expectedVersion')
  const mutationKey = field('mutationKey', 128)
  const payerName = field('payerName', 200)
  const payerEmail = field('payerEmail', 254, true) || null
  const payerPhone = field('payerPhone', 60, true) || null
  if (!payerEmail && !payerPhone) invalid('contact')
  if (payerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail)) invalid('payerEmail')
  const reference = field('reference', 200)
  const bankDate = field('bankDate', 10)
  const day = new Date(bankDate + 'T00:00:00Z')
  if (
    !/^\d{4}-\d\d-\d\d$/.test(bankDate) ||
    bankDate.startsWith('0000') ||
    !Number.isFinite(day.getTime()) ||
    day.toISOString().slice(0, 10) !== bankDate ||
    bankDate > localCalendarDate(new Date(), 'Asia/Kuala_Lumpur')
  )
    invalid('bankDate')
  let allocations: unknown
  try {
    allocations = JSON.parse(field('allocations', 300000))
  } catch {
    invalid('allocations')
  }
  const cash = parseTiomanCash(field('total', 20), allocations)
  return {
    activityId,
    expectedVersion,
    mutationKey,
    payerName,
    payerEmail,
    payerPhone,
    reference,
    bankDate,
    evidence: parseEvidence(form),
    distinctFrom: field('distinctFrom', 200, true) || null,
    documentLocale: form.get('documentLocale') === 'zh' ? 'zh' : 'en',
    shopReconfirmed: form.get('shopReconfirmed') === 'on',
    ...cash,
  }
}

export async function recordTiomanPayment(form: FormData): Promise<TiomanPaymentResult> {
  const actorId = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  try {
    const intent = paymentIntent(form)
    const { activityId, mutationKey, payerName, payerEmail, payerPhone, reference, bankDate, totalMinor, allocations } =
      intent
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([actorId, intent]))
      .digest('hex')
    const result: Saved = await transactionDb.transaction(async (tx) => {
      await lockEvidence(tx)
      await lockInstructorCalendar(tx)
      const [prior] = await tx
        .select({
          transactionId: tiomanTransfers.id,
          fingerprint: tiomanTransfers.fingerprint,
          version: tiomanTransfers.version,
          receiptId: tiomanReceipts.id,
        })
        .from(tiomanTransfers)
        .innerJoin(tiomanReceipts, eq(tiomanReceipts.transferId, tiomanTransfers.id))
        .where(eq(tiomanTransfers.mutationKey, mutationKey))
      if (prior) {
        if (prior.fingerprint !== fingerprint) invalid('mutationKey')
        if (await retiredCash(tx,'tioman',prior.transactionId)) throw new PaymentRejected({status:'already_recorded'})
        return {
          status: 'saved' as const,
          transactionId: prior.transactionId,
          receiptId: prior.receiptId,
          version: prior.version,
        }
      }
      const [activity] = await tx
        .select()
        .from(tiomanActivities)
        .where(eq(tiomanActivities.id, activityId))
        .for('update')
      if (!activity) invalid('activityId')
      if (activity.version !== intent.expectedVersion) throw new PaymentRejected({ status: 'stale' })
      const conflict = await checkCredit(tx,actorId,intent.evidence,{
        currency:'MYR', amountMinor:totalMinor, day:bankDate, reference, distinctFrom:intent.distinctFrom,
      })
      if (conflict) throw new PaymentRejected(conflict)
      const ids = allocations.map((row) => row.participantId)
      const parties = await tx
        .select()
        .from(tiomanParties)
        .where(
          and(
            eq(tiomanParties.activityId, activityId),
            inArray(
              tiomanParties.id,
              tx
                .select({ partyId: tiomanParticipants.partyId })
                .from(tiomanParticipants)
                .where(inArray(tiomanParticipants.id, ids))
            )
          )
        )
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
        .where(and(eq(tiomanParticipants.activityId, activityId), inArray(tiomanParticipants.id, ids)))
        .orderBy(tiomanParticipants.id)
        .for('update')
      if (divers.length !== ids.length) invalid('allocations')
      const byId = new Map(divers.map((diver) => [diver.id, diver]))
      const visits = await tx.select().from(tiomanVisits).where(and(inArray(tiomanVisits.participantId,ids),
        isNull(tiomanVisits.deliveredAt),isNull(tiomanVisits.cancelledAt))).orderBy(tiomanVisits.id).for('update')
      const returning = new Set(visits.map(visit => visit.participantId))
      for (const visit of visits) {
        const conflicts = await checkInstructorDates(tx,{...visit,excludeVisitId:visit.id})
        if (conflicts.length) throw new PaymentRejected({status:'conflict',conflicts})
      }
      const lines = allocations.map(({ participantId, amountMinor }) => {
        const diver = byId.get(participantId)!
        if (!['active', 'partial_delivered'].includes(diver.deliveryState) &&
          !(diver.deliveryState === 'reschedule_required' && returning.has(diver.id))) invalid('deliveryState')
        if (amountMinor > diver.outstandingMinor) invalid('allocations')
        const depositPortionMinor = Math.min(amountMinor, Math.max(0, diver.depositMinor - diver.netReceivedMinor))
        return {
          participantId,
          name: diver.name,
          partyId: diver.partyId,
          amountMinor,
          depositPortionMinor,
          feeMinor: diver.feeMinor,
          depositMinor: diver.depositMinor,
          previousNetMinor: diver.netReceivedMinor,
          outstandingMinor: diver.outstandingMinor - amountMinor,
        }
      })
      for (const party of parties) {
        const requiringSpace = divers.filter((diver) => diver.partyId === party.id && diver.deliveryState === 'active' && !returning.has(diver.id))
        if (!requiringSpace.length) continue
        const alreadySecured = requiringSpace.every((diver) => diver.placeSecuredAt)
        const available = await checkTiomanReceiptAvailability(
          tx,
          party.id,
          intent.shopReconfirmed || (party.holdStatus !== 'released' && alreadySecured)
        )
        if (available.status !== 'ready') throw new PaymentRejected(available)
        // Restore explicitly reconfirmed places before checking the next party's capacity.
        if (party.holdStatus === 'released') {
          await requireLinkedRosterOwner(tx, Boolean(party.rosterId), actorId)
          await tx
            .update(tiomanParties)
            .set({ holdStatus: 'quoted', version: sql`${tiomanParties.version}+1` })
            .where(eq(tiomanParties.id, party.id))
        }
      }
      const newlySecured = lines
        .filter(
          (line) =>
            byId.get(line.participantId)?.deliveryState === 'active' &&
            !byId.get(line.participantId)?.placeSecuredAt &&
            line.previousNetMinor + line.amountMinor >= line.depositMinor
        )
        .map((line) => line.participantId)
      if (newlySecured.length)
        await tx
          .update(tiomanParticipants)
          .set({ placeSecuredAt: new Date() })
          .where(inArray(tiomanParticipants.id, newlySecured))
      const qualifies = lines
        .filter(
          (line) =>
            byId.get(line.participantId)?.deliveryState === 'active' &&
            !byId.get(line.participantId)?.depositQualifiedAt &&
            line.previousNetMinor + line.amountMinor >= line.depositMinor
        )
        .map((line) => line.participantId)
      if (qualifies.length)
        await tx
          .update(tiomanParticipants)
          .set({ depositQualifiedAt: new Date() })
          .where(inArray(tiomanParticipants.id, qualifies))
      const settled = lines
        .filter((line) => !byId.get(line.participantId)?.settledOnce && line.outstandingMinor === 0)
        .map((line) => line.participantId)
      if (settled.length)
        await tx.update(tiomanParticipants).set({ settledOnce: true }).where(inArray(tiomanParticipants.id, settled))
      const payerUserId = await verifiedDocumentOwner(tx, payerEmail)
      const { transactionId, receiptId, version } = await appendTiomanCredit(tx, activity, {
        actorId, mutationKey, fingerprint, payerName, payerEmail, payerPhone, payerUserId,
        bankDate, reference, totalMinor, lines,
        shopReconfirmed: intent.shopReconfirmed, documentLocale: intent.documentLocale,
      })
      if (qualifies.length && activity.courseTiersMinor) {
        await applyTiomanRosterPrice(tx, activity, { kind: 'join' }, actorId)
      }
      await saveEvidence(tx,actorId,'tioman',transactionId,intent.evidence,intent.distinctFrom)
      await tx.update(tiomanActivities).set({ version }).where(eq(tiomanActivities.id, activityId))
      return { status: 'saved' as const, transactionId, receiptId, version }
    })
    try { if (await deliverTiomanDocument(result.receiptId) === 'unconfirmed') result.mailUnconfirmed = true }
    catch { result.mailUnconfirmed = true }
    revalidatePath('/portal')
    revalidatePath('/myokim')
    return result
  } catch (e) {
    if (e instanceof InvalidEvidence) return { status: 'invalid', field:'evidence' }
    if (e instanceof InvalidTiomanCash) return { status: 'invalid', field: e.field }
    if (e instanceof PaymentRejected) return e.result
    throw e
  }
}

export async function recordTiomanRefund(form: FormData) {
  const actorId = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  try {
    const result = await transactionDb.transaction((tx) => postTiomanRefund(tx, form, actorId))
    if (result.status === 'saved') {
      await deliverTiomanDocument('tioman-refund-' + result.refundId)
      revalidatePath('/portal')
      revalidatePath('/myokim')
    }
    return result
  } catch (error) {
    if (error instanceof InvalidTiomanCash) return { status: 'invalid' as const, field: error.field }
    throw error
  }
}

export async function recordTiomanCancellation(form: FormData) {
  return commitTiomanCancellation(form)
}


export async function recordTiomanOutcome(form:FormData) {
  return commitTiomanOutcome(form)
}

export async function retryTiomanDocument(form: FormData) {
  await requireInstructor()
  await deliverTiomanDocument(String(form.get('documentId')), String(form.get('mailRevision') ?? ''))
  revalidatePath('/portal')
}
