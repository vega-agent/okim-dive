import { asc } from 'drizzle-orm'
import { db } from '@/db'
import { trips } from '@/db/schema'
import { publicTripFilter } from './public-trip-filter'
import { tripInterestValue } from './trip-sales'
import type { ContactTripOption } from './contact-options'

export async function getContactTripOptions(): Promise<ContactTripOption[] | null> {
  if (!db) return null
  try {
    const rows = await db.select({
      id: trips.id, slug: trips.slug, salesMode: trips.salesMode,
      titleEn: trips.titleEn, titleZh: trips.titleZh,
    }).from(trips).where(publicTripFilter()).orderBy(asc(trips.sortOrder), asc(trips.id))
    return rows.map(row => ({
      value: tripInterestValue(row), titleEn: row.titleEn, titleZh: row.titleZh,
    }))
  } catch {
    console.error('[contact] Trip options could not be loaded.')
    return null
  }
}
