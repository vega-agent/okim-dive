import { matchSite } from './locations'
import type { trips } from '../db/schema'

export type SalesMode = typeof trips.$inferSelect['salesMode']
type TripSite = {
  locationKey?: string | null
  diveSiteEn?: string | null
  diveSiteZh?: string | null
  locationEn?: string | null
  locationZh?: string | null
}

export function isTiomanSite(trip: TripSite) {
  const tioman = matchSite('Tioman')
  return [trip.locationKey, trip.diveSiteEn, trip.diveSiteZh, trip.locationEn, trip.locationZh]
    .some(site => site && matchSite(site) === tioman)
}

export function isScheduledDeparture(trip: TripSite & { salesMode: SalesMode }) {
  return trip.salesMode === 'scheduled' && !isTiomanSite(trip)
}

export const tiomanEnquiryInterest = 'trip-tioman-island'
export const tiomanEnquirySlug = 'tioman-on-request'

type EnquiryTrip = { id: string; slug: string; salesMode: SalesMode }

export function tripInterestValue(trip: EnquiryTrip) {
  return trip.slug === tiomanEnquirySlug && trip.salesMode === 'on_demand'
    ? tiomanEnquiryInterest
    : 'trip:' + trip.id
}

export function tripEnquiryHref(trip: EnquiryTrip) {
  return '/contact?interest=' + encodeURIComponent(tripInterestValue(trip))
}
