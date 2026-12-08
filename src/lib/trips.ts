import { unstable_noStore as noStore } from 'next/cache'
import { and, eq, notInArray } from 'drizzle-orm'
import { db } from '@/db'
import { trips } from '@/db/schema'
import { publicTripFilter } from './public-trip-filter'
import { readPublishedTripOffers } from './trip-offer'
import { tripRequirementLines } from './trip-requirements'
import { isScheduledDeparture, tiomanEnquirySlug, tripEnquiryHref } from './trip-sales'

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

export async function getHomeTiomanListing() {
  noStore()
  if (!db) return null
  try {
    const [row] = await db.select({ titleEn: trips.titleEn, titleZh: trips.titleZh,
      summaryEn: trips.summaryEn, summaryZh: trips.summaryZh }).from(trips)
      .where(and(publicTripFilter(), eq(trips.slug, tiomanEnquirySlug), eq(trips.salesMode, 'on_demand'),
        notInArray(trips.status, ['cancelled', 'departed', 'completed']))).limit(1)
    return row ?? null
  } catch {
    console.error('[home] Tioman listing could not be loaded.')
    return null
  }
}
