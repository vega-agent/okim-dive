const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {resolve} = require('node:path')
const {test} = require('node:test')
const {openTiomanLocal} = require('../support/tioman-local.cjs')
const path = resolve(__dirname,'../../src/db/migrations/20261204_tioman_trip_sales_mode.sql')
async function main() {
  const pool = await openTiomanLocal()
  const conn = await pool.connect()
  const source = readFileSync(path,'utf8')
  const ddl = source.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'')
  try {
    const audit = await conn.query("select id,slug,status,sample from trips where concat_ws(' ',id,slug,location_key,dive_site_en,dive_site_zh,location_en,location_zh,title_en,title_zh) ~* 'tioman|刁曼' order by id")
    console.log('Guarded local candidate inventory before migration:',audit.rows)
    for(const scenario of ['empty','historical','collisions','ambiguous','reviewed']) {
      await conn.query('begin')
      await conn.query('create temp table trips (like public.trips including defaults including constraints including indexes) on commit drop')
      await conn.query('alter table pg_temp.trips drop column if exists sales_mode')
      const put = (id,slug,sample=false,title='Fixture',site='Sipadan')=>conn.query('insert into trips(id,slug,sample,title_en,title_zh,dive_site_en,price_amount,deposit_value,currency,published,status) values($1,$2,$3,$4,$4,$5,1200,360,\'SGD\',true,\'open\')',[id,slug,sample,title,site])
      if(scenario==='historical') {
        await put('TRP-001','tioman-on-request',false,'Tioman listing','Tioman')
        await put('TRP-004','tioman-reef-weekend',true,'Tioman Reef','Tioman')
        await put('TRP-DEMO-01','tioman-demo-past',true,'Past Demo','')
        await conn.query('create temp table legacy_receipt_fixture (id text primary key,trip_id text references pg_temp.trips(id),amount numeric,currency text) on commit drop')
        await conn.query("insert into legacy_receipt_fixture values ('receipt','TRP-004',360,'SGD')")
        for (const key of ['HISTORY','TWO','ZERO']) await put('TRP-REVIEW-'+key,'trp-review-'+key.toLowerCase(),true,'Tioman fixture','Tioman')
      } else if (scenario==='collisions') {
        await put('TRP-001','sipadan-muck')
        await put('TRP-004','similan-reef',true)
      } else if(['ambiguous','reviewed'].includes(scenario)) await put('TRP-001','legacy-weekend',false,'My old plan','刁曼岛')
      if (scenario==='reviewed') {
        await conn.query('create temp table tioman_sales_review(id text primary key,slug text not null,sales_mode text not null) on commit drop')
        await conn.query("insert into tioman_sales_review values ('TRP-001','legacy-weekend','historical_demo')")
      }
      const fingerprint = async () => (await conn.query("select count(*)::int as n, md5(coalesce(string_agg((to_jsonb(t)-'sales_mode')::text,'|' order by id),'')) as digest from trips t")).rows[0]
      const before=await fingerprint()
      if(scenario==='ambiguous') {
        await assert.rejects(conn.query(ddl),/classification.*TRP-001/i)
      } else {
        await conn.query(ddl)
        const modes=(await conn.query('select sales_mode from trips order by id')).rows.map(r=>r.sales_mode)
        assert.deepEqual(modes,scenario==='empty'?[]:scenario==='historical'?['on_demand',...Array(5).fill('historical_demo')]:scenario==='reviewed'?['historical_demo']:['scheduled','scheduled'])
        assert.deepEqual(await fingerprint(),before)
        if (scenario==='historical') assert.deepEqual((await conn.query("select r.id,r.trip_id,r.amount,r.currency from legacy_receipt_fixture r join trips t on t.id=r.trip_id")).rows,
          [{id:'receipt',trip_id:'TRP-004',amount:'360',currency:'SGD'}])
        await assert.rejects(conn.query("update trips set sales_mode='invalid';insert into trips(id,slug,title_en,title_zh,price_amount,deposit_value,sales_mode) values('invalid','invalid','x','x',100,10,'invalid')"), {code:'23514'})
      }
      await conn.query('rollback')
      assert.equal((await conn.query("select to_regclass('pg_temp.trips') as name")).rows[0].name,null)
      console.log(scenario,JSON.stringify(before),'rollback confirmed')
    }
  } finally {await conn.query('rollback');conn.release();await pool.end()}
}
test('sales mode migration preserves old facts and requires reviewed ambiguous identities', main)
