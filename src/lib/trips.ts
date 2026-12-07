/**
 * M3: trips read path — Postgres is the source of truth (MVP-SPEC §2, one record book).
 * Server-only: imported by server components/actions, never by client code
 * (client components import the Trip type only, which is erased at compile time).
 *
 * Rendering uses the EN columns; the M2 site-i18n runtime translates the DOM via
 * the same dictionary used to seed the CN columns, so EN/CN output is unchanged.
 * Outside Vercel Production, seed JSON supports local and preview browsing without a database.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { unstable_noStore as noStore } from 'next/cache'
import {tripEnquiryHref} from './trip-sales'
import { and, asc, eq, ne } from 'drizzle-orm'
import { db } from '@/db'
import { trips } from '@/db/schema'

export type Trip = {
  id: string
  enquiryHref?: string
  detailHref?: string
  title: string
  location: string
  status: string
  summary: string
  travelDates: string
  duration: string
  difficulty: string
  groupSize: string
  cost?: { amount?: string; basis?: string }
  bookingRules?: { deposit?: string; balanceDue?: string; cancellation?: string; requirements?: string }
  highlights?: string[]
  itinerary?: string[]
  included?: string[]
  additionalCosts?: string[]
  notes?: string
  inquiryLabel?: string
}

type TripRow = typeof trips.$inferSelect

// Badge labels match the seed JSON status strings (dictionary-translated in CN).
const STATUS_LABELS: Record<string, string> = {
  draft: 'Planned',
  open: 'Open',
  on_request: 'On request',
  full: 'Full',
  departed: 'Departed',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

function rowToTrip(row: TripRow): Trip {
  const status = row.salesMode === 'on_demand' ? 'on_request' : row.status
  return {
    id: row.slug,
    enquiryHref: tripEnquiryHref(row),
    detailHref: status === 'open' || status === 'full' ? '/trips/' + encodeURIComponent(row.slug) : undefined,
    title: row.titleEn,
    location: row.locationEn ?? '',
    status: row.sample && row.salesMode !== 'on_demand' ? 'Sample trip' : (STATUS_LABELS[status] ?? status),
    summary: row.summaryEn ?? '',
    travelDates: row.travelDatesEn ?? '',
    duration: row.durationEn ?? '',
    difficulty: row.difficultyEn ?? '',
    groupSize: row.groupSizeEn ?? '',
    cost: { amount: row.costDisplayEn ?? undefined, basis: row.costBasisEn ?? undefined },
    bookingRules: {
      deposit: row.depositTextEn ?? undefined,
      balanceDue: row.balanceTextEn ?? undefined,
      cancellation: row.cancellationTextEn ?? undefined,
      requirements: row.requirementsTextEn ?? undefined,
    },
    highlights: row.highlightsEn ?? undefined,
    itinerary: row.itineraryEn ?? undefined,
    included: row.includedEn ?? undefined,
    additionalCosts: row.additionalCostsEn ?? undefined,
    notes: row.notesEn ?? undefined,
    inquiryLabel: row.inquiryLabelEn ?? undefined,
  }
}

async function fromDb(): Promise<Trip[] | null> {
  if (!db) return null
  try {
    const rows = await db.select().from(trips).where(and(eq(trips.published, true),ne(trips.salesMode,'historical_demo'))).orderBy(asc(trips.sortOrder))
    return rows.map(rowToTrip)
  } catch {
    console.error('[trips] Catalogue database read failed.')
    return null
  }
}

// Fallback only: same files the seed imports, in site order (Tioman featured first).
const JSON_FILES = ['tioman-on-request.json', 'sipadan-sample.json', 'raja-ampat-sample.json']
function fromJson(): Trip[] {
  try {
    return JSON_FILES.map(file => {
      const trip = JSON.parse(readFileSync(join(process.cwd(), 'data/trips', file), 'utf8')) as Trip
      return {...trip, enquiryHref: tripEnquiryHref({slug:trip.id, locationEn:trip.location,
        salesMode:file==='tioman-on-request.json' ? 'on_demand' : 'scheduled'})}
    })
  } catch (error) {
    console.error('[trips] JSON fallback failed.', error)
    return []
  }
}

export async function getTrips(): Promise<Trip[]> {
  // Next 14.2 cached stale /trips renders when test fixtures mutated trips
  // mid-run; opt out of every cache layer (same pattern as policies.ts).
  noStore()
  return (await fromDb()) ?? (process.env.VERCEL_ENV === 'production' ? [] : fromJson())
}
