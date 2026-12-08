const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')
const { IRIS_INSTRUCTOR_ID } = require('../../src/lib/instructor-availability.ts')

test('competing organisers cannot take the same final two places in a five-place class', async () => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool, { schema })
  const actor = randomUUID()
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  for (const [module, exports] of [
    ['@/db', { db, transactionDb: db }],
    ['@/auth', { auth: async () => ({ user: { id: actor, role: 'instructor' } }) }],
    ['next/cache', { revalidatePath() {} }],
  ]) {
    const id = require.resolve(module)
    assert.equal(require.cache[id], undefined)
    require.cache[id] = { id, filename: id, loaded: true, exports }
  }
  const { saveTiomanBooking } = require('../../src/lib/tioman-booking-actions.ts')
  const { readPublicRoster, submitPublicRoster } = require('../../src/lib/tioman-public-roster.ts')
  const { tiomanRosterSize } = require('../../src/lib/tioman-bookings.ts')
  const reserve = (organiserName, count, extra) => {
    const form = new FormData()
    const data = {
      mode: 'create', entryMode: 'organiser', mutationKey: randomUUID(), organiserName, intakeChannel: 'whatsapp',
      organiserPhone: '+60123456789', kind: 'fun_dive', shop: 'Fixture shop', startDay: '2094-03-12',
      endDay: '2094-03-13', instructorId: IRIS_INSTRUCTOR_ID, capacity: 5, instructorConfirmed: 'on',
      shopConfirmed: 'on', shopHoldGranted: 'on', deadline: '2094-03-01',
      participants: JSON.stringify(Array.from({ length: count }, () => ({ name:'', email:'', price:'120' }))),
      ...extra,
    }
    for (const [key, value] of Object.entries(data)) form.set(key, String(value))
    return saveTiomanBooking(form)
  }
  let activityId
  try {
    await pool.query('INSERT INTO users(id,email,"emailVerified") VALUES($1,$1||\'@example.com\',now())', [actor])
    const first = await reserve('First group', 3)
    assert.equal(first.status, 'saved', JSON.stringify(first))
    activityId = first.activityId
    const joining = { mode:'join', extraSpace:'on', activityId, expectedVersion:first.version }
    const attempts = await Promise.all([reserve('Second group', 2, joining), reserve('Third group', 2, joining)])
    assert.deepEqual(attempts.map(a => a.status).sort(), ['saved','stale'])
    const winner = attempts.find(a => a.status === 'saved')
    assert.equal((await reserve('Another place', 1, { ...joining, expectedVersion:winner.version })).field, 'capacity')
    const links = (await pool.query('SELECT p.id,r.link_id FROM tioman_parties p JOIN tioman_rosters r ON r.id=p.roster_id WHERE p.activity_id=$1', [activityId])).rows
    const firstLink = links.find(r => r.id === first.partyId).link_id
    const secondLink = links.find(r => r.id === winner.partyId).link_id
    const occupied = () => db.transaction(tx => tiomanRosterSize(tx, activityId))
    const groups = await Promise.all([firstLink, secondLink].map(link =>
      db.transaction(tx => readPublicRoster(tx,link))))
    assert.deepEqual(groups.map(g => g.places.length), [3,2])
    assert.equal(await occupied(), 5)
    for (const [groupIndex, group] of groups.entries()) {
      const link = groupIndex === 0 ? firstLink : secondLink
      const entries = group.places.map((place, i) => ({
        id: place.id, name: 'Group ' + groupIndex + ' diver ' + i, email: groupIndex + '-' + i + '@example.com',
      }))
      const results = await Promise.all([0,1].map(() => db.transaction(tx => submitPublicRoster(tx,link,entries))))
      assert.deepEqual(results, [{status:'submitted'}, {status:'submitted'}])
      assert.equal(await occupied(), 5)
    }
    assert.equal((await pool.query('SELECT id FROM tioman_participants WHERE activity_id=$1',[activityId])).rowCount, 5)
  } finally {
    const conn = await pool.connect()
    try {
      await conn.query('BEGIN')
      await conn.query('DELETE FROM tioman_roster_places WHERE party_id IN (SELECT id FROM tioman_parties WHERE activity_id=$1)', [activityId])
      for (const table of ['tioman_mutations','tioman_participants','tioman_parties','tioman_rosters']) {
        await conn.query('DELETE FROM ' + table + ' WHERE activity_id=$1', [activityId])
      }
      await conn.query('DELETE FROM audit_log WHERE actor_user_id=$1 OR meta->>\'activityId\'=$2', [actor,activityId])
      await conn.query('DELETE FROM tioman_activities WHERE id=$1', [activityId])
      await conn.query('DELETE FROM users WHERE id=$1', [actor])
      await conn.query('COMMIT')
    } catch (error) {
      await conn.query('ROLLBACK')
      throw error
    } finally {
      conn.release()
      await pool.end()
    }
  }
})
