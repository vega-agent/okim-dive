import { and, eq, ne, notInArray, or } from 'drizzle-orm'
import { trips } from '@/db/schema'

export function publicTripFilter() {
  return and(
    eq(trips.published, true),
    ne(trips.salesMode, 'historical_demo'),
    notInArray(trips.status, ['cancelled', 'completed']),
    // Older on-request listings can still have the default draft status.
    or(eq(trips.salesMode, 'on_demand'), ne(trips.status, 'draft')),
  )
}
