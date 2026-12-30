import { unstable_noStore as noStore } from 'next/cache'
import { db } from '@/db'
import { trips } from '@/db/schema'
import { readPublishedTripOffers } from './trip-offer'
import { tripRequirementLines } from './trip-requirements'
import { isScheduledDeparture, tripEnquiryHref } from './trip-sales'

type TripRow = typeof trips.$inferSelect

function catalogueCopy(row: TripRow, language: 'En' | 'Zh') {
  return {
    title: row[`title${language}`] || row.titleEn,
    location: row[`location${language}`],
    summary: row[`summary${language}`],
    travelDates: row[`travelDates${language}`],
    duration: row[`duration${language}`],
    difficulty: row[`difficulty${language}`],
    groupSize: row[`groupSize${language}`],
    cost: row[`costDisplay${language}`],
    costBasis: row[`costBasis${language}`],
    deposit: row[`depositText${language}`],
    balance: row[`balanceText${language}`],
    cancellation: row[`cancellationText${language}`],
    requirements: row[`requirementsText${language}`],
    requirementLines: isScheduledDeparture(row) ? tripRequirementLines(row, language === 'En' ? 'en' : 'zh') : [],
    highlights: row[`highlights${language}`],
    itinerary: row[`itinerary${language}`],
    included: row[`included${language}`],
    additionalCosts: row[`additionalCosts${language}`],
    notes: row[`notes${language}`],
    inquiryLabel: row[`inquiryLabel${language}`],
  }
}

function rowToTrip({ trip: row, status }: Awaited<ReturnType<typeof readPublishedTripOffers>>[number]) {
  return {
    id: row.id,
    slug: row.slug,
    enquiryHref: tripEnquiryHref(row),
    detailHref: isScheduledDeparture(row) && (row.status === 'open' || row.status === 'full') ? '/trips/' + encodeURIComponent(row.slug) : undefined,
    status,
    sample: row.sample && row.salesMode !== 'on_demand',
    en: catalogueCopy(row, 'En'),
    zh: catalogueCopy(row, 'Zh'),
  }
}

export type Trip = ReturnType<typeof rowToTrip>

export async function getTrips(): Promise<Trip[] | null> {
  noStore()
  if (!db) return null
  try {
    const rows = await readPublishedTripOffers()
    return rows.map(rowToTrip)
  } catch {
    console.error('[trips] Catalogue database read failed.')
    return null
  }
}
