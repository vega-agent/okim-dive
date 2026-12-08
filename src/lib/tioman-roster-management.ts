import { randomUUID } from 'node:crypto'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import {
  auditLog,
  tiomanActivities,
  tiomanEntitlements,
  tiomanParticipants,
  tiomanParties,
  tiomanRosterPlaces,
  tiomanRosters,
} from '@/db/schema'
import { checkInstructorDates, type CalendarTransaction } from './instructor-availability'
import { checked, email, holdDeadline, invalid, participants, Rejected, text, value } from './tioman-booking-input'
import { tiomanRosterSize } from './tioman-bookings'
import { prospectiveTierMinor } from './tioman-pricing'
import { classAttendanceRecorded } from './tioman-finance'
import { reconcilePreviousDiverEmail } from './tioman-rewards'

type Activity = typeof tiomanActivities.$inferSelect
type Party = typeof tiomanParties.$inferSelect

/** All calls are inside the same calendar-locked transaction as the booking mutation. */
export async function checkTiomanAddition(
  tx: CalendarTransaction,
  activity: Activity,
  divers: ReturnType<typeof participants>,
  organiserEntry: boolean,
) {
  if (!activity.shopConfirmedAt || !activity.instructorConfirmedAt) invalid('activityId')
  if (organiserEntry) {
    const [classState] = await tx
      .select({ attended: classAttendanceRecorded })
      .from(tiomanActivities)
      .where(eq(tiomanActivities.id, activity.id))
    if (classState.attended) invalid('attendanceHistory')
  }
  const occupied = await tiomanRosterSize(tx, activity.id)
  if (!occupied || occupied + divers.length > activity.capacity) invalid('capacity')
  const tier = prospectiveTierMinor(activity.courseTiersMinor, occupied + divers.length)
  if (tier !== null && divers.some((diver) => diver.priceMinor !== tier)) invalid('price')
  const addresses = divers.flatMap((d) => (d.email ? [d.email.toLowerCase()] : []))
  if (addresses.length) {
    const [duplicate] = await tx
      .select({ id: tiomanParticipants.id })
      .from(tiomanParticipants)
      .where(
        and(
          eq(tiomanParticipants.activityId, activity.id),
          inArray(sql`lower(btrim(${tiomanParticipants.email}))`, addresses),
        ),
      )
      .limit(1)
    if (duplicate) invalid('duplicateEmail')
  }
  const conflicts = await checkInstructorDates(tx, { ...activity, excludeActivityId: activity.id })
  if (conflicts.length) throw new Rejected({ status: 'conflict', conflicts })
}

export async function createRoster(tx: CalendarTransaction, activityId: string) {
  const id = randomUUID()
  await tx.insert(tiomanRosters).values({ id, activityId, linkId: randomUUID() })
  return id
}

async function bindRoster(tx: CalendarTransaction, party: Party) {
  if (party.rosterId) return party.rosterId
  const id = await createRoster(tx, party.activityId)
  await tx.update(tiomanParties).set({ rosterId: id }).where(eq(tiomanParties.id, party.id))
  return id
}

async function grow(tx: CalendarTransaction, activity: Activity, party: Party, form: FormData) {
  if (!checked(form, 'extraSpace')) invalid('extraSpace')
  if (activity.privateGroup && !checked(form, 'privateConsent')) {
    const [other] = await tx
      .select({ id: tiomanParties.id })
      .from(tiomanParties)
      .where(
        and(
          eq(tiomanParties.activityId, activity.id),
          ne(tiomanParties.holdStatus, 'released'),
          ne(tiomanParties.id, party.id),
          party.rosterId ? sql`${tiomanParties.rosterId} IS DISTINCT FROM ${party.rosterId}` : undefined,
        ),
      )
      .limit(1)
    if (other) invalid('privateConsent')
  }
  const deadline = holdDeadline(form)
  const divers = participants(form, activity.kind, true)
  await checkTiomanAddition(tx, activity, divers, true)
  const rosterId = await bindRoster(tx, party)
  const newPartyId = randomUUID()
  await tx.insert(tiomanParties).values({
    id: newPartyId,
    activityId: activity.id,
    rosterId,
    organiserName: party.organiserName,
    organiserEmail: party.organiserEmail,
    organiserPhone: party.organiserPhone,
    intakeChannel: 'returning',
    holdStatus: 'held',
    shopHoldGranted: true,
    holdDeadline: deadline,
  })
  await tx
    .insert(tiomanRosterPlaces)
    .values(divers.map((d) => ({ ...d, name: d.name || null, partyId: newPartyId })))
  return rosterId
}

async function removePlace(tx: CalendarTransaction, party: Party, placeId: string) {
  if (!party.rosterId) invalid('partyId')
  const [place] = await tx
    .delete(tiomanRosterPlaces)
    .where(and(eq(tiomanRosterPlaces.partyId, party.id), eq(tiomanRosterPlaces.id, placeId)))
    .returning({ id: tiomanRosterPlaces.id })
  if (!place) invalid('placeId')
  const [remaining] = await tx
    .select({ id: tiomanRosterPlaces.id })
    .from(tiomanRosterPlaces)
    .where(eq(tiomanRosterPlaces.partyId, party.id))
    .limit(1)
  if (!remaining) {
    // Each tranche is submitted as a whole, so an emptied pending tranche contains no participants.
    await tx
      .update(tiomanParties)
      .set({ holdStatus: 'released', shopHoldGranted: false, holdDeadline: null })
      .where(eq(tiomanParties.id, party.id))
  }
  return party.rosterId
}

async function correctParticipant(tx: CalendarTransaction, party: Party, form: FormData, actor: string) {
  const name = text(value(form, 'name'), 200, 'participants')
  const address = email(value(form, 'email'), 'participantEmail')
  if (!name) invalid('participants')
  if (!address) invalid('participantEmail')
  const [diver] = await tx
    .select({
      id: tiomanParticipants.id,
      name: tiomanParticipants.name,
      email: tiomanParticipants.email,
      claimDeadline: tiomanEntitlements.claimDeadline,
      points: tiomanEntitlements.awardPoints,
      issuedCustomerId: tiomanEntitlements.issuedCustomerId,
    })
    .from(tiomanParticipants)
    .leftJoin(tiomanEntitlements, eq(tiomanEntitlements.participantId, tiomanParticipants.id))
    .where(and(eq(tiomanParticipants.id, value(form, 'participantId')), eq(tiomanParticipants.partyId, party.id)))
  if (!diver) invalid('participantId')
  const changedEmail = diver.email?.trim().toLowerCase() !== address.toLowerCase()
  if (changedEmail) {
    // Pending claims use the existing award correction action. Issued awards keep their frozen owner.
    if (diver.claimDeadline && diver.points && !diver.issuedCustomerId) invalid('rewardEmail')
    const [duplicate] = await tx
      .select({ id: tiomanParticipants.id })
      .from(tiomanParticipants)
      .where(
        and(
          eq(tiomanParticipants.activityId, party.activityId),
          ne(tiomanParticipants.id, diver.id),
          sql`lower(btrim(${tiomanParticipants.email})) = ${address.toLowerCase()}`,
        ),
      )
      .limit(1)
    if (duplicate) invalid('duplicateEmail')
  }
  await tx.update(tiomanParticipants).set({ name, email: address }).where(eq(tiomanParticipants.id, diver.id))
  await tx.insert(auditLog).values({
    id: randomUUID(),
    actorUserId: actor,
    entity: 'tioman_participant',
    entityId: diver.id,
    action: 'tioman_roster_corrected',
    meta: { before: { name: diver.name, email: diver.email }, after: { name, email: address } },
  })
  if (changedEmail && diver.email)
    await reconcilePreviousDiverEmail(tx, party.activityId, diver.email.trim().toLowerCase())
}

export async function manageRoster(tx: CalendarTransaction, actor: string, activity: Activity, form: FormData) {
  const [party] = await tx
    .select()
    .from(tiomanParties)
    .where(and(eq(tiomanParties.activityId, activity.id), eq(tiomanParties.id, value(form, 'partyId'))))
    .for('update')
  if (!party || party.holdStatus === 'released') invalid('partyId')
  const action = value(form, 'action')
  let rotateId: string | undefined
  switch (action) {
    case 'rotate':
      if (!party.shopHoldGranted || party.holdStatus !== 'held') invalid('shopHoldConfirmed')
      rotateId = await bindRoster(tx, party)
      break
    case 'grow':
      rotateId = await grow(tx, activity, party, form)
      break
    case 'remove':
      rotateId = await removePlace(tx, party, value(form, 'placeId'))
      break
    case 'correct':
      await correctParticipant(tx, party, form, actor)
      break
    default:
      invalid('action')
  }
  if (rotateId) {
    const [remaining] = await tx
      .select({ id: tiomanParties.id })
      .from(tiomanParties)
      .where(and(eq(tiomanParties.rosterId, rotateId), ne(tiomanParties.holdStatus, 'released')))
      .limit(1)
    await tx
      .update(tiomanRosters)
      .set({ linkId: remaining ? randomUUID() : null })
      .where(eq(tiomanRosters.id, rotateId))
  }
  const version = activity.version + 1
  await tx.update(tiomanActivities).set({ version }).where(eq(tiomanActivities.id, activity.id))
  await tx
    .update(tiomanParties)
    .set({ version: sql`${tiomanParties.version} + 1` })
    .where(eq(tiomanParties.id, party.id))
  await tx.insert(auditLog).values({
    id: randomUUID(),
    actorUserId: actor,
    entity: 'tioman_party',
    entityId: party.id,
    action: 'tioman_roster_' + action,
    meta: { activityId: activity.id, version },
  })
  return { status: 'saved', activityId: activity.id, partyId: party.id, version } as const
}
