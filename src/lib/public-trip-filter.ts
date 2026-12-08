import { and, eq, ne } from 'drizzle-orm'
import { trips } from '@/db/schema'

export function publicTripFilter() {
  return and(eq(trips.published, true), ne(trips.salesMode, 'historical_demo'))
}
