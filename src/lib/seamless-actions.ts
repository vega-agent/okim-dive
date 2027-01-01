'use server'

import { transactionDb } from '@/db'
import { auditLog, bookings, customers, inquiries, trips } from '@/db/schema'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { hasPendingDateDecision, lockActiveTripBookings } from './booking-lifecycle'
import { SLOT_STATUSES } from './trip-display'
import { lockedWaitlist, refreshLockedWaitlist, saveWaitlist } from './trip-waitlist'
import { readPublishedTripOffers } from './trip-offer'
import { publicTripFilter } from './public-trip-filter'
import { revalidateTrip } from './revalidate-trip'
import { lockInstructorCalendar } from './instructor-availability'
import { readLockedPaymentFacts } from './payment-queries'
import { requireInstructor } from './portal-actions'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/* ---------- S5: trip-level completion (replaces per-booking dropdown) ---------- */

export async function completeTrip(form: FormData) {
  const actor = await requireInstructor()
  if (!transactionDb) throw new Error('Database unavailable')
  const tripId = String(form.get('tripId') ?? '')
  const completed = 0
  const slug = await transactionDb.transaction(async tx => {
    await lockInstructorCalendar(tx)
    const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).for('update')
    if (trip?.salesMode==='on_demand') throw Error('An on demand listing cannot be closed as a departure')
    if (!trip?.travelEnd || trip.travelEnd > new Date()) throw new Error('Trip has not ended yet / 行程尚未结束')
    if(trip.status==='completed')return trip.slug
    if(['draft','cancelled'].includes(trip.status))throw Error('Trip cannot be closed')
    const active=await lockActiveTripBookings(tx,tripId)
    const {summaries}=await readLockedPaymentFacts(tx,active)
    if(active.some(b=>summaries.get(b.id)?.outstandingMinor!==0)) throw Error('Active bookings must be fully paid before closing the trip')
    if(await hasPendingDateDecision(tx,tripId,active.map(b=>b.id)))throw Error('Record the remaining date decisions before closing the trip')
    // Trip closure never asserts individual attendance or awards points.
    await tx.update(trips).set({ status: 'completed', published: false, updatedAt:new Date() }).where(eq(trips.id, tripId))
    await refreshLockedWaitlist(tx, tripId, actor)
    await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: 'trip_completed', entity: 'trip', entityId: tripId, meta: { bookingsCompleted: completed } })
    return trip.slug
  })
  revalidateTrip(slug)
  revalidatePath(`/portal/trips/${tripId}`)
  revalidatePath('/myokim')
}

/* ---------- S2: Register interest when a trip is full (public) ---------- */

export async function registerInterest(form: FormData) {
  const text = (key: string, max: number) => String(form.get(key) ?? '').trim().slice(0, max)
  const name = text('name', 200)
  const email = String(form.get('email') ?? '').trim()
  const tripId = text('tripId', 100)
  const choices = form.getAll('consent')
  const consent = choices.length === 1 && choices[0] === 'on'
  const locale = form.get('locale') === 'zh' ? 'zh' : 'en'
  if (!transactionDb) redirect('/trips?interest=error')
  let slug = ''
  let recorded = false
  try {
    recorded = await transactionDb.transaction(async tx => {
      const [trip] = await tx.select({ slug: trips.slug }).from(trips).where(and(eq(trips.id, tripId), publicTripFilter())).for('update')
      if (!trip) return false
      slug = trip.slug
      if (name.length < 2 || email.length > 254 || !EMAIL_RE.test(email) || /[<>,;"]/.test(email) || !consent) return false
      const [offer] = await readPublishedTripOffers(slug, tx)
      if (offer?.status !== 'full') return false
      const waiting = await lockedWaitlist(tx, tripId)
      const key = email.toLowerCase()
      if (waiting.active.has(key)) return true
      const [booked] = await tx.select({ id: bookings.id }).from(bookings)
        .leftJoin(customers, eq(customers.id, bookings.customerId))
        .where(and(eq(bookings.productType, 'trip'), eq(bookings.productId, tripId),
          inArray(bookings.status, [...SLOT_STATUSES]),
          sql`lower(trim(coalesce(${bookings.guestEmail}, ${customers.email}))) = ${key}`)).limit(1)
      if (booked) return true
      const inquiryId = randomUUID()
      await tx.insert(inquiries).values({
        id: inquiryId, createdAt: sql`clock_timestamp()`, name, email, interest: 'trip', interestDetail: 'waitlist',
        tripId, message: locale === 'zh' ? '候补登记——行程已满，希望有空位时获通知。' : 'Waitlist interest — trip full, would like a slot if one opens.',
        whatsapp: text('whatsapp', 40) || null, locale, consentAt: new Date(),
      })
      await tx.insert(auditLog).values({ id: randomUUID(), actorUserId: null, action: 'interest_registered', entity: 'trip', entityId: tripId, meta: { inquiryId } })
      if (waiting.queue.turns.length) {
        waiting.active.set(key, inquiryId)
        await saveWaitlist(tx, waiting, null, waiting.queue.turns.length)
      }
      return true
    })
  } catch {
    console.error('[interest] Registration failed.')
  }
  redirect((slug ? '/trips/' + encodeURIComponent(slug) : '/trips') + '?interest=' + (recorded ? 'registered' : 'error'))
}
