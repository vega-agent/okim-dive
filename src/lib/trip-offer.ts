import { currentQueue, turnExpiresAt, validTurn, waitlistSnapshot } from './trip-waitlist'
import { cache } from 'react'
import { and, asc, count, eq, inArray } from 'drizzle-orm'
import { db } from '@/db'
import type { CalendarTransaction } from './instructor-availability'
import { bookings, tripDeposits, trips } from '@/db/schema'
import { publicTripFilter } from './public-trip-filter'
import { isScheduledDeparture } from './trip-sales'
import { buildTripStages, SLOT_STATUSES } from './trip-display'
import { publicTripStatus } from './trip-availability'
import { localCalendarDate, type StageInput } from './payment-schedule'

/** Read inventory, settings and payment stages in one statement so all surfaces see one revision. */
export async function readPublishedTripOffers(slug?: string, reader: typeof db | CalendarTransaction = db, waitlistToken?: string) {
  if (!reader) return []
  const occupied = reader.select({ tripId: bookings.productId, count: count().as('used_slots') }).from(bookings)
    .where(and(eq(bookings.productType, 'trip'), inArray(bookings.status, [...SLOT_STATUSES]),
      slug === undefined ? undefined : eq(bookings.productId, reader.select({ id: trips.id }).from(trips).where(eq(trips.slug, slug)))))
    .groupBy(bookings.productId).as('occupied')
  const rows = await reader.select({ trip: trips, deposit: tripDeposits, used: occupied.count, saved: waitlistSnapshot }).from(trips)
    .leftJoin(tripDeposits, eq(tripDeposits.tripId, trips.id))
    .leftJoin(occupied, eq(occupied.tripId, trips.id))
    .where(and(publicTripFilter(), slug === undefined ? undefined : eq(trips.slug, slug)))
    .orderBy(asc(trips.sortOrder), asc(trips.id), asc(tripDeposits.sort))
  const grouped = new Map<string, { trip: typeof trips.$inferSelect; consumed: number; saved: typeof rows[number]['saved']; deposits: (typeof tripDeposits.$inferSelect)[] }>()
  const now = new Date()
  for (const row of rows) {
    const group = grouped.get(row.trip.id) ?? { trip: row.trip, consumed: Number(row.used ?? 0), saved: row.saved, deposits: [] }
    if (row.deposit) group.deposits.push(row.deposit)
    grouped.set(row.trip.id, group)
  }
  return Array.from(grouped.values(), ({ trip, consumed, deposits, saved }) => {
    let stages: StageInput[] = []
    if (isScheduledDeparture(trip) && trip.travelStart && deposits.length) {
      try { stages = buildTripStages(trip, deposits) }
      catch (error) {
        if (!(error instanceof RangeError)) throw error
        console.error('[booking] Incomplete payment schedule for trip', trip.id)
      }
    }
    const today = localCalendarDate(now, trip.departureTimezone)
    const { turns } = currentQueue(saved, now.getTime())
    const status = publicTripStatus(trip, consumed + turns.length, stages.length > 0, today)
    const turn = waitlistToken && publicTripStatus(trip, consumed, stages.length > 0, today) === 'open'
      ? validTurn(trip.id, turns, waitlistToken) : undefined
    const invitation = turn ? { expiresAt: turnExpiresAt(turn, saved) } : null
    return { trip, stages, today, status, invitation }
  })
}

export const getPublishedTripOffer = cache(async (slug: string) => (await readPublishedTripOffers(slug))[0] ?? null)
