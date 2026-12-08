const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { classFixture, form, actor } = require('../support/tioman-class-fixture.cjs')

test('the fourth place has its own hold after the original three have paid', async () => {
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  await classFixture(async ({ tx, client, version, students, pay, activityId }) => {
    const { manageTiomanRoster, changeTiomanHold } = require('../../src/lib/tioman-booking-actions.ts')
    const { submitPublicRoster } = require('../../src/lib/tioman-public-roster.ts')
    const { tiomanRosterSize } = require('../../src/lib/tioman-bookings.ts')
    const [partyId] = students
    await client.query('UPDATE users SET "emailVerified"=now() WHERE id=$1', [actor])
    await client.query('UPDATE tioman_participants SET party_id=$1 WHERE activity_id=$2', [partyId, activityId])
    await client.query('DELETE FROM tioman_parties WHERE activity_id=$1 AND id<>$2', [activityId, partyId])
    // Existing manual bookings and paid participants keep their original identifiers.
    await pay(students.map((_, index) => [index, 6000]))
    const history = async () => (await client.query(
      `SELECT a.participant_id, a.amount_minor, r.id, r.snapshot, d.place_secured_at
       FROM tioman_allocations a JOIN tioman_receipts r ON r.transfer_id=a.transfer_id
       JOIN tioman_participants d ON d.id=a.participant_id WHERE a.activity_id=$1 ORDER BY d.id`, [activityId],
    )).rows
    const before = await history()
    assert.equal(before.length, 3)
    assert.ok(before.every(row => row.place_secured_at))
    const manage = async (action, data = {}) => manageTiomanRoster(form({
      partyId, activityId, mutationKey: randomUUID(), expectedVersion: await version(), action, ...data,
    }))
    assert.equal((await manage('rotate')).status, 'saved')
    const growth = await manage('grow', {
      participants: JSON.stringify([{ price: '200.00', deposit: '60.00' }]),
      deadline: '2098-05-10', extraSpace: 'on',
    })
    assert.equal(growth.status, 'saved', JSON.stringify(growth))
    assert.equal(await tiomanRosterSize(tx, activityId), 4)
    const pending = (await client.query(
      `SELECT s.id, p.id AS party_id, r.link_id FROM tioman_roster_places s
       JOIN tioman_parties p ON p.id=s.party_id JOIN tioman_rosters r ON r.id=p.roster_id
       WHERE p.activity_id=$1`, [activityId],
    )).rows
    assert.equal(pending.length, 1)
    assert.notEqual(pending[0].party_id, partyId)
    await submitPublicRoster(tx, pending[0].link_id, [
      { id: pending[0].id, name: 'Fourth diver', email: 'fourth@example.com' },
    ])
    assert.equal((await client.query('SELECT id FROM tioman_participants WHERE id=$1', [pending[0].id])).rowCount, 1)
    const hold = async (action, data = {}) => {
      const { rows } = await client.query('SELECT version FROM tioman_parties WHERE id=$1', [pending[0].party_id])
      return changeTiomanHold(form({
        action, activityId, partyId: pending[0].party_id, expectedVersion: rows[0].version,
        expectedActivityVersion: await version(), mutationKey: randomUUID(), ...data,
      }))
    }
    assert.equal((await hold('extend', { deadline: '2098-05-11', shopHoldConfirmed: 'on' })).status, 'saved')
    assert.equal((await hold('release')).status, 'saved')
    assert.equal(await tiomanRosterSize(tx, activityId), 3)
    assert.deepEqual(await history(), before)
    const original = (await client.query('SELECT hold_deadline::text,hold_status FROM tioman_parties WHERE id=$1', [partyId])).rows[0]
    assert.deepEqual(original, { hold_deadline: '2098-05-01', hold_status: 'held' })
  }, { kind: 'fun_dive' })
})
