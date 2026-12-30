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
import { SLOT_STATUSES } from '@/lib/trip-display'
import { offerFingerprint } from '@/lib/booking-reservation'
import { getTripRequirements } from '@/lib/trip-requirements'
import BookingWizard, { BookingAvailability, BookingHero } from '@/components/booking-wizard'
import CustomerSetup from '@/components/customer-setup'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = { title: 'Book a trip - Okim Dive' }

export default async function BookPage({ params: paramsPromise }: { params: Promise<{ tripSlug: string }> }) {
  const params = await paramsPromise
  if (!db) notFound()
  const offer = await getPublishedTripOffer(params.tripSlug)
  if (!offer) notFound()
  const { trip, stages, today, status } = offer
  if (!isScheduledDeparture(trip)) redirect(tripEnquiryHref(trip))

  const session = await auth()
  const policies = await db.select().from(policyVersions).orderBy(desc(policyVersions.version))
  const refund = policies.find((p) => p.kind === 'refund')
  const terms = policies.find((p) => p.kind === 'terms')
  if (!refund || !terms) notFound()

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
  const bookable = status === 'open' && !reserved
  // '' = name setup pending (unique diver names, owner decision 2026-11-21).
  const needsSetup = Boolean(session?.user?.customerId) && customerName === ''

  return (
    <>
      <BookingHero />
        <main className="ocean-journey">
        <section className="trips-section">
          <div className="container">
            {bookable && needsSetup ? <CustomerSetup /> : (
              <BookingWizard
                key={JSON.stringify([trip.slug, session?.user?.id])}
                unavailable={bookable ? null : (
                  <BookingAvailability full={full} reserved={reserved}
                    slug={trip.slug} titleEn={trip.titleEn} titleZh={trip.titleZh} />
                )}
                slug={trip.slug}
                titleEn={trip.titleEn}
                titleZh={trip.titleZh}
                priceDisplay={trip.currency + ' ' + Number(trip.priceAmount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                currency={trip.currency} stages={stages} today={today}
                requirements={getTripRequirements(trip)}
                requirementsTextEn={trip.requirementsTextEn}
                requirementsTextZh={trip.requirementsTextZh}
                acceptedOffer={offerFingerprint(trip, stages)}
                authenticated={Boolean(session?.user)}
                diverProfile={diverProfile}
                equipmentProfile={equipmentProfile}
                customerName={customerName}
                sessionEmail={session?.user?.email ?? ''}
                refund={{ id: refund.id, version: refund.version, bodyEn: refund.bodyEn, bodyZh: refund.bodyZh }}
                terms={{ id: terms.id, version: terms.version, bodyEn: terms.bodyEn, bodyZh: terms.bodyZh }}
              />
            )}
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}
