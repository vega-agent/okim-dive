import { sql } from 'drizzle-orm'
import type { NeonQueryFunction } from '@neondatabase/serverless'

// Numeric IDs can belong to a real departure on a fresh installation. Preserve
// it and use a deterministic catalog ID, while keeping canonical public slugs.
export function catalogId(id: string, slug: string) {
  return sql<string>`case when exists(select 1 from trips where id=${id} and slug<>${slug})
    then ${'CAT-'+slug} else ${id} end`
}

export async function requireHistoricalReefDemo(query: NeonQueryFunction<false,false>) {
  const [trip] = await query`select id,currency,rm_rate from trips
    where id='TRP-004' and slug='tioman-reef-weekend' and sample and sales_mode='historical_demo'`
  if (!trip) throw new Error('Expected the original historical Tioman demo at TRP-004')
  return trip
}
