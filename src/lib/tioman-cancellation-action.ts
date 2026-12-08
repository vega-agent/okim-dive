import { createHash, randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { transactionDb } from '@/db'
import { tiomanActivities, tiomanDecisions, tiomanParticipants, tiomanParties, tiomanRosters } from '@/db/schema'
import { requireLinkedRosterOwner } from './tioman-roster-owner'
import { cancelPendingTiomanVisit, pendingTiomanVisit } from './tioman-visits'
import { requireInstructor } from './portal-actions'
import { lockInstructorCalendar } from './instructor-availability'
import { previewTiomanCancellation, type TiomanCause } from './tioman-cancellation'
import { InvalidTiomanCash, tiomanAccountColumns } from './tioman-finance'
import { applyTiomanRosterPrice } from './tioman-roster-price'
import { parseMoneyMinor } from './payment-schedule'

function intentFrom(form: FormData) {
  function text(field: string, max: number, optional = false) {
    const value = form.get(field)
    if (value !== null && typeof value !== 'string') throw new InvalidTiomanCash(field)
    const normalized = (value ?? '').trim()
    if ((!optional && !normalized) || normalized.length > max) throw new InvalidTiomanCash(field)
    return normalized
  }
  function amount(field: string) {
    const raw = text(field, 20, true)
    if (!raw) return undefined
    try {
      const minor = parseMoneyMinor(raw)
      if (minor <= 2147483647) return minor
    } catch {}
    throw new InvalidTiomanCash(field)
  }
  const expectedVersion = Number(text('expectedVersion', 12))
  if (!Number.isInteger(expectedVersion) || expectedVersion <= 0) throw new InvalidTiomanCash('expectedVersion')
  const cause = text('cause', 32) as TiomanCause
  if (
    ![
      'diver_withdrawal',
      'supplier_cancelled',
      'partial_delivery',
      'interrupted_course',
      'no_show_reschedule',
    ].includes(cause)
  )
    throw new InvalidTiomanCash('cause')
  const resolution = text('resolution', 16)
  if (resolution !== 'refund' && resolution !== 'reschedule') throw new InvalidTiomanCash('resolution')
  const rawRate = text('rate', 8, true)
  if (cause === 'diver_withdrawal' && rawRate !== 'tier' && rawRate !== 'keep') throw new InvalidTiomanCash('rate')
  const rate: 'tier' | 'keep' = rawRate === 'tier' ? 'tier' : 'keep'
  return {
    activityId: text('activityId', 200),
    participantId: text('participantId', 200),
    mutationKey: text('mutationKey', 128),
    expectedVersion,
    cause,
    resolution: resolution as 'refund' | 'reschedule',
    rate,
    reason: text('reason', 1000),
    retainedDepositMinor: amount('retainedDeposit'),
    revisedValueMinor: amount('revisedValue'),
  }
}

export async function commitTiomanCancellation(form: FormData) {
  const actorId = await requireInstructor()
  if (!transactionDb) throw Error('Database unavailable')
  try {
    const intent = intentFrom(form)
    const { activityId, participantId, mutationKey } = intent
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([actorId, intent]))
      .digest('hex')
    const result = await transactionDb.transaction(async (tx) => {
      await lockInstructorCalendar(tx)
      const [prior] = await tx.select().from(tiomanDecisions).where(eq(tiomanDecisions.mutationKey, mutationKey))
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new InvalidTiomanCash('mutationKey')
        return {
          status: 'saved' as const,
          decisionId: prior.id,
          version: prior.version,
        }
      }
      const [activity] = await tx
        .select()
        .from(tiomanActivities)
        .where(eq(tiomanActivities.id, activityId))
        .for('update')
      if (!activity) throw new InvalidTiomanCash('activityId')
      if (activity.version !== intent.expectedVersion) return { status: 'stale' as const }
      const [party] = await tx
        .select()
        .from(tiomanParties)
        .where(
          and(
            eq(tiomanParties.activityId, activityId),
            inArray(
              tiomanParties.id,
              tx
                .select({ id: tiomanParticipants.partyId })
                .from(tiomanParticipants)
                .where(eq(tiomanParticipants.id, participantId)),
            ),
          ),
        )
        .for('update')
      if (!party) throw new InvalidTiomanCash('participantId')
      await requireLinkedRosterOwner(tx, Boolean(party.rosterId), actorId)
      const [account] = await tx
        .select(tiomanAccountColumns)
        .from(tiomanParticipants)
        .where(and(eq(tiomanParticipants.id, participantId), eq(tiomanParticipants.activityId, activityId)))
        .for('update')
      if (account?.attendanceState === 'completed') throw new InvalidTiomanCash('attendanceState')
      if (!account || !['active', 'reschedule_required'].includes(account.deliveryState))
        throw new InvalidTiomanCash('deliveryState')
      if (intent.cause === 'supplier_cancelled' && intent.resolution === 'refund' && account.hasAttended)
        throw new InvalidTiomanCash('alreadyDelivered')
      const missedReschedule = intent.cause === 'no_show_reschedule'
      if (missedReschedule && account.attendanceState !== 'no_show') throw new InvalidTiomanCash('attendanceState')
      if (!missedReschedule && account.attendanceState === 'no_show' && intent.resolution === 'reschedule')
        throw new InvalidTiomanCash('cause')
      const decision = previewTiomanCancellation({ ...account, kind: activity.kind }, intent)
      if ('field' in decision) throw new InvalidTiomanCash(decision.field)
      if (account.deliveryState === decision.deliveryState && !missedReschedule) {
        const pending =
          decision.deliveryState === 'reschedule_required' && (await pendingTiomanVisit(tx, participantId))
        if (!pending) throw new InvalidTiomanCash('deliveryState')
      }
      await cancelPendingTiomanVisit(tx, participantId)
      const rosterChanges =
        intent.cause === 'diver_withdrawal' && account.depositQualifiedAt && activity.courseTiersMinor
          ? await applyTiomanRosterPrice(tx, activity, { kind: 'withdraw', participantId, rate: intent.rate }, actorId)
          : []
      await tx
        .update(tiomanParticipants)
        .set({
          deliveryState: decision.deliveryState,
          ...(missedReschedule ? { attendanceState: 'pending' as const } : {}),
          placeSecuredAt: null,
          revisedValueMinor: decision.deliveryState === 'reschedule_required' ? null : decision.retainedMinor,
        })
        .where(eq(tiomanParticipants.id, participantId))
      const remaining = await tx
        .select({ id: tiomanParticipants.id })
        .from(tiomanParticipants)
        .where(
          and(
            eq(tiomanParticipants.partyId, party.id),
            inArray(tiomanParticipants.deliveryState, ['active', 'reschedule_required']),
          ),
        )
        .limit(1)
      if (!remaining.length) {
        await tx
          .update(tiomanParties)
          .set({
            holdStatus: 'released',
            shopHoldGranted: false,
            holdDeadline: null,
            version: sql`${tiomanParties.version}+1`,
          })
          .where(eq(tiomanParties.id, party.id))
        if (party.rosterId)
          await tx.update(tiomanRosters).set({linkId:null}).where(eq(tiomanRosters.id, party.rosterId))
      }
      const decisionId = randomUUID(),
        version = activity.version + 1
      await tx.insert(tiomanDecisions).values({
        id: decisionId,
        participantId,
        actorId,
        version,
        mutationKey,
        fingerprint,
        snapshot: { ...intent, quote: account, decision, rosterChanges },
      })
      await tx.update(tiomanActivities).set({ version }).where(eq(tiomanActivities.id, activityId))
      return { status: 'saved' as const, decisionId, version }
    })
    if (result.status === 'saved') revalidatePath('/portal')
    return result
  } catch (e) {
    if (e instanceof InvalidTiomanCash) return { status: 'invalid' as const, field: e.field }
    throw e
  }
}
