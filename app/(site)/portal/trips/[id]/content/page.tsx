import { notFound } from 'next/navigation'
import { requirePortalSession } from '@/lib/portal-session'
import { db } from '@/db'
import { bookings, trips, tripDeposits } from '@/db/schema'
import { and, eq } from 'drizzle-orm'
import { slotsConsumed } from '@/lib/trip-display'
import TripContentEditor from '@/components/trip-content-editor'
import '../../../../../../styles/portal-tabs.css'

export const dynamic = 'force-dynamic'
export default async function TripContentPage({ params: paramsPromise }: { params: Promise<{ id: string }> }) {
  const params = await paramsPromise
  await requirePortalSession()
  if (!db) throw new Error('Database unavailable')
  const [trip] = await db.select().from(trips).where(eq(trips.id, params.id))
  if (!trip) notFound()
  const rows = await db.select({ status: bookings.status }).from(bookings)
    .where(and(eq(bookings.productId, trip.id), eq(bookings.productType, 'trip')))
  const deps = await db.select({ amount: tripDeposits.amount, dueDate: tripDeposits.dueDate }).from(tripDeposits).where(eq(tripDeposits.tripId, trip.id)).orderBy(tripDeposits.sort)
  return <TripContentEditor trip={JSON.parse(JSON.stringify(trip))} consumed={slotsConsumed(rows.map(r => r.status))} deposits={JSON.parse(JSON.stringify(deps))} />
}