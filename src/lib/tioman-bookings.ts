import { and, eq, inArray, sql } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { auditLog, tiomanActivities, tiomanInstructors, tiomanParticipants, tiomanParties, tiomanRosterPlaces, tiomanRosters } from '@/db/schema'
import { checkInstructorDates, lockInstructorCalendar, type CalendarTransaction } from './instructor-availability'
import { tiomanAccountColumns } from './tioman-finance'
import { localCalendarDate } from './payment-schedule'
import { requireLinkedRosterOwner } from './tioman-roster-owner'

export { IRIS_INSTRUCTOR_ID } from './instructor-availability'
export { tiomanKinds, tiomanChannels, type TiomanKind, type TiomanChannel, type CourseTiersMinor } from '@/db/schema'

export function validDay(day: string | undefined): day is string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return false
  const d = new Date(day+'T00:00:00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === day
}

export async function confirmTiomanAssignment(tx: CalendarTransaction, input: {
  instructorId: string; startDay: string; endDay: string; shop: string
  instructorConfirmed: boolean; shopConfirmed: boolean; excludeActivityId?: string
}, actorId: string) {
  await lockInstructorCalendar(tx)
  if (!validDay(input.startDay) || !validDay(input.endDay) || input.endDay < input.startDay) return {status:'invalid',field:'dates'} as const
  if (!input.shop.trim()) return {status:'invalid',field:'shop'} as const
  if (!input.instructorConfirmed) return {status:'invalid',field:'instructorConfirmed'} as const
  if (!input.shopConfirmed) return {status:'invalid',field:'shopConfirmed'} as const
  const [instructor] = await tx.select({id:tiomanInstructors.id}).from(tiomanInstructors).where(eq(tiomanInstructors.id,input.instructorId))
  if (!instructor) return {status:'invalid',field:'instructorId'} as const
  const conflicts = await checkInstructorDates(tx,input)
  if (conflicts.length) return {status:'conflict',conflicts} as const
  const now = new Date()
  return {status:'ready',confirmations:{
    instructorConfirmedAt:now, instructorConfirmedBy:actorId, shopConfirmedAt:now, shopConfirmedBy:actorId,
  }} as const
}

async function readPartyAssignment(tx: CalendarTransaction, partyId: string) {
  await lockInstructorCalendar(tx)
  const [row] = await tx.select({party:tiomanParties,activity:tiomanActivities}).from(tiomanParties)
    .innerJoin(tiomanActivities,eq(tiomanActivities.id,tiomanParties.activityId)).where(eq(tiomanParties.id,partyId)).for('update')
  return row
}

export function tiomanHoldOverdue(party: Pick<typeof tiomanParties.$inferSelect,'holdStatus'|'holdDeadline'>, now = new Date()) {
  return party.holdStatus === 'held' && !!party.holdDeadline && party.holdDeadline < localCalendarDate(now,'Asia/Kuala_Lumpur')
}

export async function tiomanRosterSize(tx: CalendarTransaction, activityId: string, returningPartyId?: string) {
  const result = await tx.execute<{count:number}>(sql`
    SELECT coalesce(sum(
      (SELECT count(*) FROM tioman_participants d WHERE d.party_id=p.id AND d.delivery_state='active') +
      (SELECT count(*) FROM tioman_roster_places s WHERE s.party_id=p.id)
    ),0)::int AS count
    FROM tioman_parties p WHERE p.activity_id=${activityId}
      AND (p.hold_status <> 'released' OR p.id=${returningPartyId ?? null})
  `)
  return result.rows[0].count
}

// Plan 2 must call this in the same transaction as securing the party and
// recording the transfer. A positive result alone does not revive a release.
export async function checkTiomanReceiptAvailability(tx: CalendarTransaction, partyId: string, shopReconfirmed: boolean) {
  const row = await readPartyAssignment(tx,partyId)
  if (!row) return {status:'invalid',field:'partyId'} as const
  const {party,activity} = row
  if (!activity.instructorConfirmedAt) return {status:'invalid',field:'instructorConfirmed'} as const
  if (!activity.shopConfirmedAt) return {status:'invalid',field:'shopConfirmed'} as const
  const conflicts = await checkInstructorDates(tx,{...activity,excludeActivityId:activity.id})
  if (conflicts.length) return {status:'conflict',conflicts} as const
  if ((!party.shopHoldGranted || party.holdStatus !== 'held' || tiomanHoldOverdue(party)) && !shopReconfirmed) {
    return {status:'reconfirm'} as const
  }
  if (party.holdStatus === 'released' && await tiomanRosterSize(tx,activity.id,party.id) > activity.capacity) {
    return {status:'invalid',field:'capacity'} as const
  }
  return {status:'ready'} as const
}

export async function updateTiomanPartyHold(tx: CalendarTransaction, input: {
  partyId: string; expectedVersion: number; expectedActivityVersion?: number; action: 'extend'|'release'; deadline?: string; shopHoldConfirmed?: boolean
}, actorId: string) {
  const row = await readPartyAssignment(tx,input.partyId)
  if (!row) return {status:'invalid',field:'partyId'} as const
  const {party,activity} = row
  await requireLinkedRosterOwner(tx, Boolean(party.rosterId), actorId)
  if (party.version !== input.expectedVersion || (input.expectedActivityVersion !== undefined && activity.version !== input.expectedActivityVersion)) return {status:'stale'} as const
  if (party.holdStatus === 'released') return {status:'invalid',field:'holdStatus'} as const
  const extend = input.action === 'extend'
  const roster = await tx.select({id:tiomanParticipants.id,...tiomanAccountColumns}).from(tiomanParticipants)
    .where(eq(tiomanParticipants.partyId,party.id))
  const accounts = roster.filter(person => person.deliveryState === 'active')
  if (roster.length && !accounts.length) return {status:'invalid',field:'holdStatus'} as const
  if ((!extend && accounts.some(account => account.netReceivedMinor > 0 || account.placeSecuredAt)) ||
      (extend && accounts.length && accounts.every(account => account.placeSecuredAt)))
    return {status:'invalid',field:'paidPlaces'} as const
  if (extend) {
    if (!validDay(input.deadline) || input.deadline < localCalendarDate(new Date(),'Asia/Kuala_Lumpur') ||
      (party.holdStatus === 'held' && party.holdDeadline && input.deadline <= party.holdDeadline)) return {status:'invalid',field:'deadline'} as const
    if (!input.shopHoldConfirmed) return {status:'invalid',field:'shopHoldConfirmed'} as const
    const available = await checkTiomanReceiptAvailability(tx,party.id,true)
    if (available.status !== 'ready') return available
    // A date/shop change invalidates the old place confirmation, but keeps the cash.
    const paidPlaces = accounts.filter(account => !account.placeSecuredAt && account.netReceivedMinor > 0 &&
      account.netReceivedMinor >= account.depositMinor).map(account => account.id)
    if (paidPlaces.length) await tx.update(tiomanParticipants).set({placeSecuredAt:new Date()})
      .where(inArray(tiomanParticipants.id,paidPlaces))
  }
  if (!extend && party.rosterId) {
    await tx.delete(tiomanRosterPlaces).where(eq(tiomanRosterPlaces.partyId, party.id))
    await tx.update(tiomanRosters).set({linkId:null}).where(eq(tiomanRosters.id, party.rosterId))
  }
  const [saved] = await tx.update(tiomanParties).set({
    holdStatus:extend ? 'held' : 'released', shopHoldGranted:extend, holdDeadline:extend ? input.deadline : null,
    version: sql`${tiomanParties.version} + 1`,
  }).where(eq(tiomanParties.id,party.id)).returning({version:tiomanParties.version})
  await tx.update(tiomanActivities).set({version:sql`${tiomanActivities.version} + 1`}).where(eq(tiomanActivities.id,activity.id))
  await tx.insert(auditLog).values({id:randomUUID(),actorUserId:actorId,entity:'tioman_party',entityId:party.id,
    action:extend ? 'tioman_hold_extended' : 'tioman_hold_released',
    meta:{activityId:activity.id,previousStatus:party.holdStatus,previousDeadline:party.holdDeadline,deadline:extend ? input.deadline : null}})
  return {status:'saved',partyId:party.id,activityId:activity.id,version:saved.version} as const
}
