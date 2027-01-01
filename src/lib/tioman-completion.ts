import { createHash, randomUUID } from 'node:crypto'
import { and, eq, ne, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import {
  auditLog,
  tiomanActivities as activities,
  tiomanParticipants as participants,
  tiomanParties,
  tiomanOutcomes as outcomes,
} from '@/db/schema'
import { documentNumber, verifiedDocumentOwner } from './tioman-documents'
import { queueTiomanDocument, deliverTiomanDocument } from './tioman-document-mail'
import { kindLabels } from './tioman-options'
import { deliverTiomanClaimInvitation } from './tioman-claim-mail'
import { ensureTiomanEntitlement, reconcilePreviousDiverEmail } from './tioman-rewards'
import { requireInstructor } from './portal-actions'
import { requireLinkedRosterOwner } from './tioman-roster-owner'
import { validEmail } from './registration-invitations'
import { IRIS_INSTRUCTOR_ID, lockInstructorCalendar, type CalendarTransaction } from './instructor-availability'
import { InvalidTiomanCash, tiomanAccountColumns } from './tioman-finance'
import { localCalendarDate } from './payment-schedule'
import {
  scheduleTiomanVisit,
  pendingTiomanVisit,
  markTiomanVisitDelivered,
  verifyTiomanStartPayment,
  cancelPendingTiomanVisit,
} from './tioman-visits'

function reject(field: string): never {
  throw new InvalidTiomanCash(field)
}

/** Only a verified attendance event inserted by the outcome transaction can establish first completion. */
export async function completeTiomanParticipant(
  tx: CalendarTransaction,
  participantId: string,
  expectedRevision: number,
  actor: string,
  locale: 'en' | 'zh' = 'en',
) {
  const [fact] = await tx
    .select({ recordedAt: outcomes.recordedAt, prior: participants.completedAt })
    .from(outcomes)
    .innerJoin(participants, eq(participants.id, outcomes.participantId))
    .innerJoin(activities, eq(activities.id, outcomes.activityId))
    .where(
      and(
        eq(outcomes.participantId, participantId),
        eq(outcomes.outcome, 'complete'),
        eq(outcomes.actorId, actor),
        eq(outcomes.attendanceConfirmed, true),
        eq(outcomes.version, expectedRevision + 1),
        eq(activities.version, expectedRevision)
      )
    )
  if (!fact) reject('attendanceConfirmed')
  if (!fact.prior) {
    await tx
      .update(participants)
      .set({ attendanceState: 'completed', completedAt: fact.recordedAt, completedBy: actor })
      .where(eq(participants.id, participantId))
    await ensureTiomanEntitlement(tx, participantId, locale)
  }
  return fact.prior ?? fact.recordedAt
}

export { readTiomanCompletion } from './tioman-completion-facts'

export async function commitTiomanOutcome(form: FormData) {
  const actorId = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  try {
    const field = (key: string) => String(form.get(key) ?? '').trim()
    const mutationKey = field('mutationKey')
    if (!mutationKey || mutationKey.length > 128) reject('mutationKey')
    const activityId = field('activityId'),
      participantId = field('participantId'),
      expectedVersion = Number(field('expectedVersion'))
    const action = field('outcome') as typeof outcomes.$inferInsert.outcome
    if (!['complete', 'no_show', 'needs_return', 'schedule_visit'].includes(action)) reject('outcome')
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) reject('expectedVersion')
    const rawEmail = action === 'complete' ? form.get('participantEmail') : null
    if (rawEmail !== null && typeof rawEmail !== 'string') reject('participantEmail')
    const participantEmail = rawEmail?.trim()
    if (participantEmail && (!validEmail(participantEmail) || participantEmail.includes(';')))
      reject('participantEmail')
    const attendanceConfirmed = form.get('attendanceConfirmed') === 'on'
    const reportConfirmed = form.get('reportConfirmed') === 'on'
    const visitDelivered = form.get('visitDelivered') === 'on'
    const fields = Array.from(form.entries())
      .filter(([k]) => !k.startsWith('$ACTION_') && k !== 'documentLocale')
      .sort(([a], [b]) => a.localeCompare(b))
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([actorId, fields]))
      .digest('hex')
    const result = await transactionDb.transaction(async (tx) => {
      await lockInstructorCalendar(tx)
      const [prior] = await tx.select().from(outcomes).where(eq(outcomes.mutationKey, mutationKey))
      if (prior) {
        if (prior.fingerprint !== fingerprint) reject('mutationKey')
        return {
          status: 'saved' as const,
          outcomeId: prior.id,
          version: prior.version,
          completedAt: prior.outcome === 'complete' ? prior.recordedAt.toISOString() : null,
        }
      }
      const [activity] = await tx.select().from(activities).where(eq(activities.id, activityId)).for('update')
      if (!activity) reject('activityId')
      if (expectedVersion !== activity.version) return { status: 'stale' as const }
      const [student] = await tx
        .select({
          id: participants.id, name: participants.name, priceMinor: participants.priceMinor,
          partyId: participants.partyId, email: participants.email, ...tiomanAccountColumns,
        })
        .from(participants)
        .where(and(eq(participants.id, participantId), eq(participants.activityId, activityId)))
        .for('update')
      if (!student) reject('participantId')
      if (participantEmail && participantEmail !== student.email) {
        const [party] = await tx.select({rosterId:tiomanParties.rosterId}).from(tiomanParties)
          .where(eq(tiomanParties.id, student.partyId))
        await requireLinkedRosterOwner(tx, Boolean(party?.rosterId), actorId)
      }
      if (['completed', 'no_show'].includes(student.attendanceState)) reject('attendanceState')
      if (!['active', 'reschedule_required', 'partial_delivered'].includes(student.deliveryState))
        reject('deliveryState')
      const pending = await pendingTiomanVisit(tx, participantId)
      if (action === 'schedule_visit') {
        if (student.attendanceState !== 'needs_return' && student.deliveryState !== 'reschedule_required')
          reject('attendanceState')
        if (pending) reject('visit')
        const saved = await scheduleTiomanVisit(tx, activity, student, form, actorId)
        if (saved.status !== 'ready') return saved
      } else {
        if ((student.attendanceState === 'needs_return' || student.deliveryState === 'reschedule_required') && !pending)
          reject('visit')
        const startDay = pending?.startDay ?? activity.startDay
        const endDay = pending?.endDay ?? activity.endDay
        if (localCalendarDate(new Date(), 'Asia/Kuala_Lumpur') < endDay) reject('endDay')
        if ((pending?.instructorId ?? activity.instructorId) !== IRIS_INSTRUCTOR_ID && !reportConfirmed)
          reject('reportConfirmed')
        if (action === 'no_show') {
          if (pending) await cancelPendingTiomanVisit(tx, participantId)
          await tx
            .update(participants)
            .set({ attendanceState: 'no_show', placeSecuredAt: null })
            .where(eq(participants.id, participantId))
        } else {
          if (!attendanceConfirmed) reject('attendanceConfirmed')
          if (student.outstandingMinor) reject('outstanding')
          if (student.refundDueMinor) reject('refundDue')
          if (action === 'needs_return' && activity.kind === 'fun_dive') reject('outcome')
          if (pending && !visitDelivered) reject('visitDelivered')
          if (!(await verifyTiomanStartPayment(tx, participantId, startDay, student.feeMinor))) reject('paymentAtStart')
          if (pending) await markTiomanVisitDelivered(tx, pending.id)
          if (action === 'needs_return')
            await tx
              .update(participants)
              .set({ attendanceState: 'needs_return' })
              .where(eq(participants.id, participantId))
        }
      }
      const outcomeId = randomUUID(),
        version = activity.version + 1,
        recordedAt = new Date()
      const email = participantEmail || student.email
      let documentUserId: string | null = null
      let documentSnapshot = null
      if (action === 'complete') {
        // An empty input does not erase an existing roster contact. That address still needs confirmation.
        if (email && (form.get('confirmedParticipantEmail') !== email.trim() ||
            !validEmail(email.trim()) || email.includes(';'))) reject('confirmedParticipantEmail')
        const [en, zh] = kindLabels[activity.kind]
        const lines = [{ en, zh, amountMinor: student.priceMinor }]
        if (student.visitChargesMinor) {
          lines.push({ en: 'Return visit charges', zh: '返访费用', amountMinor: student.visitChargesMinor })
        }
        const adjustment = student.feeMinor - student.priceMinor - student.visitChargesMinor
        if (adjustment) lines.push({ en: 'Agreed fee adjustment', zh: '约定费用调整', amountMinor: adjustment })
        documentSnapshot = {
          name: student.name, date: localCalendarDate(recordedAt, 'Asia/Kuala_Lumpur'), lines, totalMinor: student.feeMinor,
        }
        if (email) {
          const [shared] = await tx.select({id: participants.id}).from(participants)
            .where(and(eq(participants.activityId, activityId), ne(participants.id, participantId),
              sql`lower(btrim(${participants.email})) = ${email.trim().toLowerCase()}`)).limit(1)
          if (!shared) documentUserId = await verifiedDocumentOwner(tx, email)
        }
      }
      await tx
        .insert(outcomes)
        .values({
          id: outcomeId, documentSnapshot, documentUserId,
          activityId,
          participantId,
          actorId,
          mutationKey,
          fingerprint,
          outcome: action,
          version,
          attendanceConfirmed,
          reportConfirmed,
          visitDelivered,
          recordedAt,
        })
      if (documentSnapshot && !documentUserId) {
        const id = 'tioman-invoice-' + outcomeId
        await queueTiomanDocument(tx, {
          id, activityId, kind: 'invoice', number: documentNumber('invoice', id),
          facts: documentSnapshot, contact: email, locale: form.get('documentLocale'),
        })
      }
      if (action === 'complete' && email) {
        const changed = email !== student.email
        if (changed) await tx.update(participants).set({email}).where(eq(participants.id,participantId))
        await tx.insert(auditLog).values({
          id:randomUUID(), actorUserId:actorId, action:changed ? 'tioman_participant_email_corrected' : 'tioman_participant_email_confirmed',
          entity:'tioman_participant', entityId:participantId, meta:{ before:student.email, after:email },
        })
      }
      const previousEmail = student.email?.trim().toLowerCase()
      if (participantEmail && previousEmail && previousEmail !== participantEmail.toLowerCase())
        await reconcilePreviousDiverEmail(tx, activityId, previousEmail)
      const locale = form.get('documentLocale') === 'zh' ? 'zh' : 'en'
      const completedAt =
        action === 'complete' ? await completeTiomanParticipant(tx, participantId, expectedVersion, actorId, locale) : null
      await tx.update(activities).set({ version }).where(eq(activities.id, activityId))
      return { status: 'saved' as const, outcomeId, version, completedAt: completedAt?.toISOString() ?? null }
    })
    if (result.status === 'saved') {
      if (result.completedAt) {
        await deliverTiomanDocument('tioman-invoice-' + result.outcomeId)
        await deliverTiomanClaimInvitation(participantId)
      }
      revalidatePath('/portal')
      revalidatePath('/myokim')
    }
    return result
  } catch (error) {
    if (error instanceof InvalidTiomanCash) return { status: 'invalid' as const, field: error.field }
    throw error
  }
}
