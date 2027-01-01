import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { auditLog, bookings, customers, inquiries, tripDeposits, trips } from '@/db/schema'
import type { PaymentTransaction } from './payment-queries'
import { localCalendarDate } from './payment-schedule'
import { publicTripStatus } from './trip-availability'
import { buildTripStages, SLOT_STATUSES, type TripDeposit } from './trip-display'

type Turn = { id: string; turnId: string; start: number }
type Snapshot = { turns: Turn[]; waiting: string[] }
export type Outcome = { id: string; status: 'expired' | 'declined' | 'booked' | 'handled'; bookingId?: string }
type Queue = Snapshot & { finished: Outcome[] }
export const turnDuration = 72 * 60 * 60 * 1000

// Only IDs and clocks are needed on a public inventory read. Read this in the
// same statement as the booked count so checkout can never expose a torn offer.
// The timestamp column stores a UTC instant. Truncate it in the departure's
// time zone so the cutoff is the same civil day used by publicTripStatus.
type TimedSnapshot = Snapshot & { closesAt: number | null }
export const waitlistCutoff = sql<number | null>`(extract(epoch from date_trunc('day',
  trips.travel_start at time zone 'UTC', trips.departure_timezone)) * 1000)::bigint`.mapWith(Number)
export const waitlistSnapshot = sql<TimedSnapshot | null>`(
  select json_build_object('turns', e.meta->'turns', 'waiting', e.meta->'waiting',
    'closesAt', ${waitlistCutoff})
  from audit_log e where e.entity = 'trip' and e.entity_id = trips.id
    and e.action = 'waitlist_allocated' order by e.at desc, e.id desc limit 1
)`

export function turnExpiresAt(turn: Turn, saved: TimedSnapshot | null) {
  return new Date(Math.min(turn.start + turnDuration, saved?.closesAt ?? Infinity)).toISOString()
}

// A replacement starts at the previous expiry even if nobody visits the site.
// Sorted starts also give simultaneous openings deterministic FIFO tie-breaking.
export function currentQueue(saved: TimedSnapshot | null, now: number): Queue {
  const turns = saved?.turns.slice() ?? []
  const waiting = saved?.waiting.slice() ?? []
  const finished: Outcome[] = []
  // An unfinished turn at departure closes with the trip. Never give a
  // diver an expiry for time when checkout was no longer possible.
  const cutoff = saved?.closesAt ?? Infinity
  while (turns.length && turns[0].start + turnDuration <= now && turns[0].start + turnDuration < cutoff) {
    const expired = turns.shift()!
    finished.push({ id: expired.id, status: 'expired' })
    if (waiting.length) turns.push({ id: waiting.shift()!, turnId: expired.turnId, start: expired.start + turnDuration })
  }
  return { turns: now < cutoff ? turns : [], waiting, finished }
}

type Interest = Pick<typeof inquiries.$inferSelect, 'id' | 'email' | 'status' | 'consentAt'>
export function activeInterest(rows: Interest[], queue: Queue) {
  const expired = new Set(queue.finished.map(row => row.id))
  const active = new Map<string, string>()
  for (const row of rows) {
    if (row.status !== 'new' || !row.consentAt || expired.has(row.id)) continue
    const email = row.email.trim().toLowerCase()
    if (active.has(email)) queue.finished.push({ id: row.id, status: 'handled' })
    else active.set(email, row.id)
  }
  return active
}

// Caller holds the trip row lock. The enquiry is the source of consent and
// contact details. A handled enquiry predating this workflow stays historical.
export async function lockedWaitlist(tx: PaymentTransaction, tripId: string) {
  const rows = await tx.select({ id: inquiries.id, email: inquiries.email, status: inquiries.status,
    consentAt: inquiries.consentAt }).from(inquiries)
    .where(and(eq(inquiries.tripId, tripId), eq(inquiries.interestDetail, 'waitlist'), eq(inquiries.status, 'new')))
    .orderBy(inquiries.createdAt, inquiries.id)
  const [snapshot] = rows.length
    ? await tx.select({ saved: waitlistSnapshot }).from(trips).where(eq(trips.id, tripId))
    : []
  const saved = snapshot?.saved ?? null
  const now = Date.now()
  const queue = currentQueue(saved, now)
  const active = activeInterest(rows, queue)
  return { tripId, now, queue, active, saved }
}

type Locked = Awaited<ReturnType<typeof lockedWaitlist>>

export async function saveWaitlist(tx: PaymentTransaction, state: Locked, actor: string | null, places: number,
  outcome?: Outcome) {
  const { tripId, queue, active, now, saved } = state
  if (outcome) queue.finished.push(outcome)
  const ids = [...active.values()].filter(id => id !== outcome?.id)
  const available = new Set(ids)
  // A reduction withdraws the newest offers first. Those divers keep their
  // original queue position. A later opening starts a fresh turn.
  queue.turns = queue.turns.filter(turn => available.has(turn.id)).slice(0, Math.max(0, places))
  const offered = new Set(queue.turns.map(turn => turn.id))
  queue.waiting = ids.filter(id => !offered.has(id))
  while (queue.waiting.length && queue.turns.length < places) {
    queue.turns.push({ id: queue.waiting.shift()!, turnId: randomUUID(), start: now })
  }
  if (!queue.finished.length && !queue.turns.length && !saved?.turns.length) return
  if (queue.finished.length) {
    await tx.update(inquiries).set({ status: 'handled' }).where(and(eq(inquiries.tripId, tripId),
      inArray(inquiries.id, queue.finished.map(row => row.id))))
  }
  await tx.insert(auditLog).values({ id: randomUUID(), entity: 'trip', entityId: tripId, actorUserId: actor,
    action: 'waitlist_allocated', at: sql`clock_timestamp()`, meta: queue })
}

export function waitlistToken(tripId: string, turn: Turn) {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw Error('Missing authentication configuration')
  return createHmac('sha256', secret)
    .update('okim-trip-waitlist:v1:' + JSON.stringify([tripId, turn.id, turn.turnId, turn.start]))
    .digest('base64url')
}

export function validTurn(tripId: string, turns: Turn[], token: unknown) {
  if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return
  return turns.find(turn => timingSafeEqual(Buffer.from(token), Buffer.from(waitlistToken(tripId, turn))))
}

export function waitlistClosed(trip: typeof trips.$inferSelect, now: number) {
  if (['cancelled', 'completed', 'departed'].includes(trip.status)) return true
  return !!trip.travelStart && localCalendarDate(new Date(now), trip.departureTimezone) >=
    localCalendarDate(trip.travelStart, trip.departureTimezone)
}

type Trip = typeof trips.$inferSelect
type InventoryChange = 'withdrawal' | { trip: Trip; deposits?: TripDeposit[] }

function availablePlaces(trip: Trip, deposits: TripDeposit[], used: number, now: number) {
  if (!trip.published || trip.status !== 'open' || !deposits.length) return 0
  try {
    buildTripStages(trip, deposits)
    const today = localCalendarDate(new Date(now), trip.departureTimezone)
    return publicTripStatus(trip, used, true, today) === 'open' ? trip.capacity - used : 0
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return 0
  }
}

// Apply an inventory change before writing it so the clock still sees the
// original departure cutoff and a withdrawing diver still has a booking.
export async function refreshLockedWaitlist(tx: PaymentTransaction, tripId: string, actor: string, change?: InventoryChange) {
  const state = await lockedWaitlist(tx, tripId)
  if (!state.active.size && !state.queue.finished.length) return
  // Old requests and corrected contact details can match a reservation made
  // under another address. Resolve them before offering any vacant places.
  const occupied = await tx.select({ id: bookings.id, guest: bookings.guestEmail, member: customers.email })
    .from(bookings).leftJoin(customers, eq(customers.id, bookings.customerId))
    .where(and(eq(bookings.productType, 'trip'), eq(bookings.productId, tripId), inArray(bookings.status, [...SLOT_STATUSES])))
  for (const booking of occupied) {
    const email = (booking.guest ?? booking.member)?.trim().toLowerCase()
    if (!email) continue
    const id = state.active.get(email)
    if (!id) continue
    state.active.delete(email)
    state.queue.finished.push({ id, status: 'booked', bookingId: booking.id })
  }
  const rows = await tx.select({ trip: trips, deposit: tripDeposits })
    .from(trips).leftJoin(tripDeposits, eq(tripDeposits.tripId, trips.id))
    .where(eq(trips.id, tripId)).orderBy(tripDeposits.sort)
  const { trip } = rows[0]
  const used = occupied.length
  const deposits = rows.flatMap(row => row.deposit ? [row.deposit] : [])
  const before = availablePlaces(trip, deposits, used, state.now)
  const after = change === 'withdrawal'
    ? availablePlaces(trip, deposits, used - 1, state.now)
    : availablePlaces(change?.trip ?? trip, change?.deposits ?? deposits, used, state.now)
  // Existing public vacancies stay public. Remove surplus before withdrawing
  // a protected place, and start turns only for newly available inventory.
  const openings = Math.max(0, after - before)
  await saveWaitlist(tx, state, actor, Math.min(after, state.queue.turns.length + openings))
}
