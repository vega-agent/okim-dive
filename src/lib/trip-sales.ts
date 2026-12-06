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

export function tripEnquiryHref(trip: TripSite & { slug: string; salesMode: SalesMode }) {
  return (trip.salesMode === 'on_demand' && trip.slug === 'tioman-on-request') || isTiomanSite(trip)
    ? '/contact?interest=trip-tioman-island' : '/contact'
}
