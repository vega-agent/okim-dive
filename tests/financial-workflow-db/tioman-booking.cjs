const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { openTiomanLocal } = require('../support/tioman-local.cjs')

test('one enquiry becomes one independent party with three named participants', async () => {
  const pool = await openTiomanLocal()
  const tx = await pool.connect()
  const id = 'tioman-db-' + randomUUID()
  try {
    await tx.query('BEGIN')
    await tx.query("INSERT INTO trips(id,slug,title_en,title_zh,price_amount,deposit_value) VALUES ($1,$1,'Overseas','Overseas',1300,50)", [id])
    await tx.query("INSERT INTO customers(id,name,email) VALUES ($1,$1,$1 || '@example.com')", [id])
    await tx.query("INSERT INTO bookings(id,customer_id,product_id,currency,declarations,original_price_amount,departure_timezone) VALUES ($1,$1,$1,'MYR','{}',1300,'Asia/Kuala_Lumpur')", [id])
    await tx.query("INSERT INTO inquiries(id,name,email,message) VALUES ($1,'Organiser','organiser@example.com','Three divers')", [id])
    const baseline = () => tx.query('SELECT (SELECT count(*) FROM customers) AS customers,(SELECT count(*) FROM users) AS users,to_jsonb(t) AS trip,to_jsonb(b) AS booking FROM trips t JOIN bookings b ON b.product_id=t.id WHERE t.id=$1', [id])
    const before = (await baseline()).rows
    const activity = `INSERT INTO tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity)
      SELECT $1,'fun_dive',id,'Fixture shop','2030-06-05','2030-06-05',4 FROM tioman_instructors WHERE is_iris`
    assert.equal((await tx.query(activity, [id])).rowCount, 1)
    const party = `INSERT INTO tioman_parties(id,activity_id,source_inquiry_id,organiser_name,organiser_email,intake_channel)
      VALUES ($1,$2,$3,'Organiser','organiser@example.com','website')`
    await tx.query(party, [id,id,id])
    const participant = `INSERT INTO tioman_participants(id,party_id,activity_id,name,price_minor,deposit_minor)
      VALUES ($1,$2,$3,$1,20000,10000) RETURNING id`
    const participants = []
    for (const name of ['A','B','C']) participants.push((await tx.query(participant, [id+name,id,id])).rows[0])
    assert.equal(participants.length, 3)
    const counts = await tx.query(`SELECT count(DISTINCT a.id)::int AS activities,count(DISTINCT p.id)::int AS parties,count(d.id)::int AS participants
      FROM tioman_activities a JOIN tioman_parties p ON p.activity_id=a.id JOIN tioman_participants d ON d.party_id=p.id WHERE a.id=$1`, [id])
    assert.deepEqual(counts.rows[0], {activities:1, parties:1, participants:3})
    assert.deepEqual((await baseline()).rows, before)
    async function rejected(query, params, code) {
      await tx.query('SAVEPOINT invalid_write')
      await assert.rejects(tx.query(query, params), {code})
      await tx.query('ROLLBACK TO SAVEPOINT invalid_write')
    }
    const tiers = {'1':180000, '2':170000, '3':140000, '4':140000}
    const tierUpdate = 'UPDATE tioman_activities SET course_tiers_minor=$2 WHERE id=$1 RETURNING course_tiers_minor'
    assert.deepEqual((await tx.query(tierUpdate, [id, JSON.stringify(tiers)])).rows[0].course_tiers_minor, tiers)
    for (const invalid of [{...tiers, 5:1}, {...tiers, 4:-1}, {...tiers, 1:3.5}, {...tiers, 1:'3'}, {...tiers, 2:2147483648}, {'1':1}]) {
      await rejected(tierUpdate, [id,JSON.stringify(invalid)], '23514')
    }
    await rejected(party, [id+'copy', id, id], '23505')
    await tx.query(activity, [id+'other'])
    await rejected(participant, [id+'wrong',id,id+'other'], '23503')
    await rejected("UPDATE tioman_participants SET deposit_minor=price_minor+1 WHERE id=$1", [participants[0].id], '23514')
    await rejected("UPDATE tioman_activities SET end_day=start_day-1 WHERE id=$1", [id], '23514')
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
    await pool.end()
  }
})
