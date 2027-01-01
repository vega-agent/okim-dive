// M4: trip detail page (MVP-SPEC §10) — replaces the dialog-only flow for booking.
// Design follows the DESIGN-SYSTEM §5 trip-detail pattern as a full page:
// atmospheric header, compact fact strip, detail sections, planning note, CTA.
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getTripRequirements } from '@/lib/trip-requirements'
import { isScheduledDeparture, tripEnquiryHref } from '@/lib/trip-sales'
import { getPublishedTripOffer } from '@/lib/trip-offer'
import { publicMetadata } from '@/lib/public-metadata'
import SiteFooter from '@/components/site-footer'
import TripDetail from '@/components/trip-detail'
import '../../../../styles/portal-tabs.css'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params: paramsPromise }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const params = await paramsPromise
  const offer = await getPublishedTripOffer(params.slug)
  const trip = offer?.trip
  if (!trip) return { title: 'Trip not found - Okim Dive', robots: { index: false } }
  if (trip.sample) return { title: 'Dive Trips - Okim Dive', robots: { index: false, follow: false } }
  return publicMetadata('trips', {
    title: `${trip.titleEn} - Okim Dive`,
    description: trip.summaryEn?.trim() || 'Review the trip details and ask Okim Dive what to prepare.',
  }, trip.slug)
}

export default async function TripPage({ params: paramsPromise, searchParams: searchParamsPromise }: { params: Promise<{ slug: string }>; searchParams: Promise<{ interest?: string }> }) {
  const params = await paramsPromise
  const searchParams = await searchParamsPromise
  const offer = await getPublishedTripOffer(params.slug)
  if (!offer) notFound()
  const { trip, stages, today, status } = offer
  const interestState = searchParams.interest === 'registered' ? 'registered' : searchParams.interest === 'error' ? 'error' : null

  return (
    <>
      <TripDetail trip={{
        id: trip.id,
        enquiryHref: tripEnquiryHref(trip),
        slug: trip.slug,
        status,
        sample: trip.sample && trip.salesMode !== 'on_demand',
        currency: trip.currency, stages, today,
        requirements: isScheduledDeparture(trip) ? getTripRequirements(trip) : null,
        interestState,
        titleEn: trip.titleEn, titleZh: trip.titleZh,
        locationEn: trip.locationEn, locationZh: trip.locationZh,
        airportEn: trip.airportEn, airportZh: trip.airportZh,
        jettyEn: trip.jettyEn, jettyZh: trip.jettyZh,
        summaryEn: trip.summaryEn, summaryZh: trip.summaryZh,
        travelDatesEn: trip.travelDatesEn, travelDatesZh: trip.travelDatesZh,
        durationEn: trip.durationEn, durationZh: trip.durationZh,
        difficultyEn: trip.difficultyEn, difficultyZh: trip.difficultyZh,
        groupSizeEn: trip.groupSizeEn, groupSizeZh: trip.groupSizeZh,
        costDisplayEn: trip.costDisplayEn, costDisplayZh: trip.costDisplayZh,
        costBasisEn: trip.costBasisEn, costBasisZh: trip.costBasisZh,
        highlightsEn: trip.highlightsEn, highlightsZh: trip.highlightsZh,
        itineraryEn: trip.itineraryEn, itineraryZh: trip.itineraryZh,
        includedEn: trip.includedEn, includedZh: trip.includedZh,
        additionalCostsEn: trip.additionalCostsEn, additionalCostsZh: trip.additionalCostsZh,
        depositTextEn: trip.depositTextEn, depositTextZh: trip.depositTextZh,
        balanceTextEn: trip.balanceTextEn, balanceTextZh: trip.balanceTextZh,
        cancellationTextEn: trip.cancellationTextEn, cancellationTextZh: trip.cancellationTextZh,
        requirementsTextEn: trip.requirementsTextEn, requirementsTextZh: trip.requirementsTextZh,
        notesEn: trip.notesEn, notesZh: trip.notesZh,
      }} />
      <SiteFooter />
    </>
  )
}
