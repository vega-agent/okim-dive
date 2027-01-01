// M4: booking flow entry (MVP-SPEC §10 /book/[tripSlug]).
import type { Metadata } from 'next'
import { isScheduledDeparture, tripEnquiryHref } from '@/lib/trip-sales'
import { notFound, redirect } from 'next/navigation'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { auth } from '@/auth'
import { db } from '@/db'
import { bookings, customers, policyVersions } from '@/db/schema'
import SiteFooter from '@/components/site-footer'
import { getPublishedTripOffer } from '@/lib/trip-offer'
import { bookingDeparture, SLOT_STATUSES } from '@/lib/trip-display'
import { completeBookingPolicy } from '@/lib/booking-validation'
import { offerFingerprint } from '@/lib/booking-reservation'
import { getTripRequirements } from '@/lib/trip-requirements'
import BookingWizard, { BookingAvailability, BookingHero } from '@/components/booking-wizard'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = { title: 'Book a trip - Okim Dive' }

export default async function BookPage({ params: paramsPromise, searchParams }: {
  params: Promise<{ tripSlug: string }>
  searchParams: Promise<{ signIn?: string; priority?: string }>
}) {
  const params = await paramsPromise
  const { signIn, priority } = await searchParams
  const signInRequested = signIn === '1'
  if (!db) notFound()
  const offer = await getPublishedTripOffer(params.tripSlug)
  // The last seat may go while a member still has the invitation open.
  if (signInRequested && offer?.status !== 'open') redirect('/myokim')
  if (!offer) notFound()
  const { trip, stages, today, status } = offer
  if (!isScheduledDeparture(trip)) redirect(tripEnquiryHref(trip))

  const session = await auth()
  const policies = await db.selectDistinctOn([policyVersions.kind], {
    kind: policyVersions.kind, id: policyVersions.id, version: policyVersions.version,
    bodyEn: policyVersions.bodyEn, bodyZh: policyVersions.bodyZh,
  }).from(policyVersions).orderBy(policyVersions.kind, desc(policyVersions.version))
  const refund = policies.find((p) => p.kind === 'refund')
  const terms = policies.find((p) => p.kind === 'terms')
  const privacy = policies.find((p) => p.kind === 'privacy')

  let diverProfile: {agency?:string;level?:string;agencyOther?:string;levelOther?:string;dives?:number;phone?:string} | undefined
  let equipmentProfile: unknown
  let customerName = ''
  if (session?.user?.customerId) {
    const rows = await db.select({ name: customers.name, locale: customers.locale, profile: customers.diverProfile, phone: customers.phone }).from(customers)
      .where(eq(customers.id, session.user.customerId)).limit(1)
    diverProfile = {...rows[0]?.profile,phone:rows[0]?.phone ?? undefined}
    equipmentProfile = rows[0]?.profile?.equipment
    customerName = rows[0]?.name ?? ''
  }

  const ownBooking = session?.user?.customerId ? await db.select({ id: bookings.id }).from(bookings)
    .where(and(eq(bookings.productType, 'trip'), eq(bookings.productId, trip.id),
      eq(bookings.customerId, session.user.customerId), inArray(bookings.status, [...SLOT_STATUSES]))).limit(1) : []
  const reserved = ownBooking.length > 0
  const full = status === 'full'
  const departure = bookingDeparture(trip)
  const bookable = status === 'open' && !reserved && departure !== null
  const policy = completeBookingPolicy(refund) && completeBookingPolicy(terms) && completeBookingPolicy(privacy)
    ? { refund, terms, privacy } : null
  // Consume the invitation flag before checkout. Revalidation after the last
  // seat is booked must keep the guest's confirmation on this page.
  if (signInRequested) {
    if (!bookable || !policy) redirect('/myokim')
    redirect('/book/' + encodeURIComponent(trip.slug) + '#booking-email')
  }
  // '' = name setup pending (unique diver names, owner decision 2026-11-21).
  const needsSetup = Boolean(session?.user?.customerId) && customerName === ''

  return (
    <>
      <BookingHero />
      <main className="ocean-journey">
        <section className="trips-section">
          <div className="container">
            <BookingWizard
              key={JSON.stringify([trip.slug, session?.user?.id, session?.user?.customerId, session?.user?.email])}
              resumeWaitlist={priority === '1'}
              canUseWaitlist={(full || bookable) && !reserved && departure !== null}
              needsSetup={needsSetup}
              unavailable={bookable ? null : (
                <BookingAvailability full={full} reserved={reserved}
                  slug={trip.slug} titleEn={trip.titleEn} titleZh={trip.titleZh} />
              )}
              slug={trip.slug}
              reviewId={crypto.randomUUID()}
              departure={departure}
              currency={trip.currency} stages={stages} today={today}
              requirements={getTripRequirements(trip)}
              requirementsTextEn={trip.requirementsTextEn}
              requirementsTextZh={trip.requirementsTextZh}
              acceptedOffer={offerFingerprint(trip, stages)}
              authenticated={Boolean(session?.user)}
              customerId={session?.user?.customerId ?? null}
              diverProfile={diverProfile}
              equipmentProfile={equipmentProfile}
              customerName={customerName}
              sessionEmail={session?.user?.email ?? ''}
              policies={policy}
            />
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}
