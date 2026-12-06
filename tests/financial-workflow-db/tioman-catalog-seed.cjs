const {test} = require('node:test')
const assert = require('node:assert/strict')
const {drizzle} = require('drizzle-orm/neon-serverless')
const {openTiomanLocal} = require('../support/tioman-local.cjs')
const {trips} = require('../../src/db/schema.ts')
const {catalogId,requireHistoricalReefDemo} = require('../../scripts/trip-catalog-identity.ts')

test('catalog bootstraps around occupied numeric IDs; demo scripts refuse unrelated TRP-004', async () => {
  const pool = await openTiomanLocal()
  const conn = await pool.connect()
  try {
    await conn.query('begin')
    // Exact current column definitions, unique slugs and sales-mode constraints.
    await conn.query('create temp table trips (like public.trips including all) on commit drop')
    const database = drizzle(conn)
    const demoQuery = async strings => (await conn.query(strings[0])).rows
    const row=(id,slug,mode)=>({id,slug,salesMode:mode,titleEn:'Fixture',titleZh:'测试',priceAmount:'100',depositValue:'30',currency:'SGD',sample:mode==='historical_demo'})
    const identities=[['TRP-001','tioman-on-request','on_demand'],['TRP-004','tioman-reef-weekend','historical_demo']]
    const seed=()=>database.insert(trips).values(identities.map(([id,slug,mode])=>row(catalogId(id,slug),slug,mode))).onConflictDoNothing({target:trips.slug})
    await database.insert(trips).values([row('TRP-001','foreign-a','scheduled'),row('TRP-004','foreign-b','scheduled')])
    await seed();await seed()
    assert.deepEqual((await conn.query('select id,slug,currency from trips order by slug')).rows,[
      {id:'TRP-001',slug:'foreign-a',currency:'SGD'},{id:'TRP-004',slug:'foreign-b',currency:'SGD'},
      {id:'CAT-tioman-on-request',slug:'tioman-on-request',currency:'SGD'},{id:'CAT-tioman-reef-weekend',slug:'tioman-reef-weekend',currency:'SGD'},
    ])
    await assert.rejects(requireHistoricalReefDemo(demoQuery),/Expected the original historical/)
    await conn.query("delete from pg_temp.trips where slug in ('foreign-b','tioman-reef-weekend')")
    await seed()
    assert.equal((await requireHistoricalReefDemo(demoQuery)).id,'TRP-004')
    await conn.query("update pg_temp.trips set sales_mode='scheduled' where id='TRP-004'")
    await assert.rejects(requireHistoricalReefDemo(demoQuery),/Expected the original historical/)
  } finally {await conn.query('rollback');conn.release();await pool.end()}
})
