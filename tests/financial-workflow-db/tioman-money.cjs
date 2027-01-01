const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')

function stub(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}

test('Mei transfers RM1700 for two divers across parties: one receipt, two exact allocations, zero awards', async () => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool, { schema })
  const actor = 'mei-test-' + randomUUID()
  console.log('Fixture root '+actor)
  const key = randomUUID()
  const divers = ['A', 'B', 'C'].map((n) => actor + n)
  let role = 'instructor'
  let injectFailure = false
  stub('@/db', {
    db,
    transactionDb: {
      transaction: (write) =>
        db.transaction(async (tx) => {
          const result = await write(tx)
          if (injectFailure) throw Error('Injected before commit')
          return result
        }),
    },
  })
  stub('@/auth', { auth: async () => ({ user: { id: actor, role } }) })
  stub('next/cache', { revalidatePath() {} })
  const form = (overrides = {}) => {
    const f = new FormData()
    const base = {
      activityId: actor,
      expectedVersion: 1,
      mutationKey: key,
      receivingAccount: 'Main',
      bankId: overrides.mutationKey ?? key,
      payerName: 'Mei',
      payerEmail: 'mei@example.com',
      bankDate: '2026-01-20',
      reference: 'BANK-001',
      total: '1700',
      allocations: JSON.stringify(divers.slice(0, 2).map((participantId) => ({ participantId, amount: '850' }))),
    }
    for (const [k, v] of Object.entries({ ...base, ...overrides })) f.set(k, String(v))
    return f
  }
  const previousOwner = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  let seeded = false
  try {
    const { recordTiomanPayment: record } = require('../../src/lib/tioman-payment-actions.ts')
    await pool.query("INSERT INTO users(id,email,\"emailVerified\") VALUES($1,$1||'@example.com',now())", [actor])
    seeded = true
    for (const activity of [actor, actor + 'other']) {
      await pool.query(
        "INSERT INTO tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at) SELECT $1,'open_water',id,'Shop',$2,$2,3,$3,now(),$3,now() FROM tioman_instructors WHERE is_iris",
        [activity, activity === actor ? '2098-05-01' : '2098-05-03', actor]
      )
    }
    for (const [i, id] of divers.entries()) {
      const activity = i === 2 ? actor + 'other' : actor
      await pool.query(
        "INSERT INTO tioman_parties(id,activity_id,intake_channel,organiser_name,organiser_email,hold_status,shop_hold_granted,hold_deadline) VALUES($1,$2,'walk_in','Organiser','o@example.com','held',true,'2098-04-29')",
        [id, activity]
      )
      await pool.query(
        'INSERT INTO tioman_participants(id,party_id,activity_id,name,price_minor,deposit_minor) VALUES($1,$1,$2,$1,170000,85000)',
        [id, activity]
      )
    }
    const awards = async () => (await pool.query('SELECT count(*) FROM points_ledger')).rows[0].count
    const before = await awards()
    role = 'customer'
    await assert.rejects(record(form()), /Forbidden/)
    role = 'instructor'
    for (const overrides of [
      { total: '1699.99' },
      { total: '0' },
      { total: '-1' },
      { total: '1700.01', allocations: JSON.stringify([{ participantId: divers[0], amount: '1700.01' }]) },
      {
        allocations: JSON.stringify([divers[0], divers[2]].map((participantId) => ({ participantId, amount: '850' }))),
      },
    ]) {
      assert.equal((await record(form(overrides))).status, 'invalid')
    }
    const counts = async () =>
      (
        await pool.query(
          `SELECT
      (SELECT count(*)::int FROM tioman_transfers WHERE activity_id=$1) AS transfers,
      (SELECT count(*)::int FROM tioman_allocations WHERE activity_id=$1) AS allocations,
      (SELECT version FROM tioman_activities WHERE id=$1) AS version`,
          [actor]
        )
      ).rows[0]
    assert.deepEqual(await counts(), { transfers: 0, allocations: 0, version: 1 })
    injectFailure = true
    await assert.rejects(record(form()), /Injected before commit/)
    injectFailure = false
    assert.deepEqual(await counts(), { transfers: 0, allocations: 0, version: 1 })
    const messageCount = async () => (await pool.query(
      'SELECT count(*)::int AS n FROM tioman_document_mail WHERE activity_id=$1', [actor])).rows[0].n
    assert.equal(await messageCount(), 0, 'rolled-back payments leave no mail to send')
    const [saved, replayed] = await Promise.all([record(form()), record(form())])
    assert.equal(saved.status, 'saved')
    assert.deepEqual(saved, replayed)
    assert.equal(await messageCount(), 1, 'concurrent replays queue one document')
    assert.equal((await record(form({ reference: 'DIFFERENT' }))).field, 'mutationKey')
    const rows = await pool.query(
      'SELECT a.amount_minor, r.id FROM tioman_allocations a JOIN tioman_receipts r USING(transfer_id) WHERE transfer_id=$1 ORDER BY a.participant_id',
      [saved.transactionId]
    )
    assert.deepEqual(rows.rows, [
      { amount_minor: 85000, id: saved.receiptId },
      { amount_minor: 85000, id: saved.receiptId },
    ])
    assert.deepEqual(await counts(), { transfers: 1, allocations: 2, version: 2 })
    const snapshot = async () =>
      (await pool.query('SELECT snapshot FROM tioman_receipts WHERE id=$1', [saved.receiptId])).rows[0].snapshot
    const original = await snapshot()
    assert.deepEqual(
      original.lines.map((line) => [line.feeMinor, line.depositMinor, line.depositPortionMinor, line.outstandingMinor]),
      [
        [170000, 85000, 85000, 85000],
        [170000, 85000, 85000, 85000],
      ]
    )
    await assert.rejects(pool.query("UPDATE tioman_receipts SET snapshot='{}' WHERE id=$1", [saved.receiptId]), {
      code: '23514',
    })
    const { changeTiomanHold } = require('../../src/lib/tioman-booking-actions.ts')
    const hold = (action) =>
      changeTiomanHold(
        form({ action, partyId: divers[0], expectedVersion: 1, expectedActivityVersion: 2, mutationKey: randomUUID() })
      )
    assert.equal((await hold('release')).field, 'paidPlaces')
    assert.equal((await hold('extend')).field, 'paidPlaces')
    await pool.query("UPDATE tioman_parties SET hold_deadline='2020-01-01' WHERE activity_id=$1", [actor])
    const settle = () =>
      record(
        form({
          expectedVersion: 2,
          total: '850',
          mutationKey: randomUUID(),
          allocations: JSON.stringify([{ participantId: divers[0], amount: '850' }]),
        })
      )
    const racing = await Promise.all([settle(), settle()])
    assert.deepEqual(racing.map((row) => row.status).sort(), ['saved', 'stale'])
    assert.deepEqual(await counts(), { transfers: 2, allocations: 3, version: 3 })
    assert.deepEqual(await snapshot(), original)
    const { readTiomanAccount } = require('../../src/lib/tioman-finance.ts')
    const account = (id) => db.transaction((tx) => readTiomanAccount(tx, id))
    assert.equal((await account(divers[0])).outstandingMinor, 0)
    assert.equal((await account(divers[1])).outstandingMinor, 85000)
    const otherParty = divers[2]
    const unpaid = actor + '-unpaid'
    await pool.query(
      "INSERT INTO tioman_participants(id,party_id,activity_id,name,price_minor,deposit_minor) VALUES($1,$2,$3,'Unpaid',170000,85000)",
      [unpaid, otherParty, actor + 'other']
    )
    await pool.query(
      "UPDATE tioman_parties SET hold_status='released',shop_hold_granted=false,hold_deadline=null WHERE id=$1",
      [otherParty]
    )
    const other = {
      activityId: actor + 'other',
      total: '1',
      mutationKey: randomUUID(),
      allocations: JSON.stringify([{ participantId: otherParty, amount: '1' }]),
    }
    assert.equal((await record(form(other))).status, 'reconfirm')
    assert.equal((await record(form({ ...other, shopReconfirmed: 'on' }))).status, 'saved')
    assert.equal((await account(otherParty)).outstandingMinor, 169900)
    assert.equal((await account(otherParty)).placeSecuredAt, null)
    const final = {
      ...other,
      expectedVersion: 2,
      total: '1699',
      mutationKey: randomUUID(),
      allocations: JSON.stringify([{ participantId: otherParty, amount: '1699' }]),
    }
    assert.equal((await record(form(final))).status, 'reconfirm')
    const paid = await record(form({ ...final, shopReconfirmed: 'on' }))
    assert.equal(paid.status, 'saved')
    assert.ok((await account(otherParty)).placeSecuredAt)
    assert.equal((await account(unpaid)).placeSecuredAt, null)
    assert.equal((await account(unpaid)).netReceivedMinor, 0)
    // The shop changes after the diver paid in full. Reconfirm their new place without another transfer.
    const { saveTiomanBooking } = require('../../src/lib/tioman-booking-actions.ts')
    const instructorId = (await pool.query('SELECT id FROM tioman_instructors WHERE is_iris')).rows[0].id
    const moved = await saveTiomanBooking(
      form({
        mode: 'reschedule',
        activityId: actor + 'other',
        partyId: otherParty,
        expectedVersion: 3,
        mutationKey: randomUUID(),
        startDay: '2098-06-01',
        endDay: '2098-06-01',
        shop: 'New shop',
        instructorId,
        instructorConfirmed: 'on',
        shopConfirmed: 'on',
      })
    )
    assert.equal(moved.status, 'saved')
    assert.equal((await account(otherParty)).placeSecuredAt, null)
    const partyVersion = (await pool.query('SELECT version FROM tioman_parties WHERE id=$1', [otherParty])).rows[0]
      .version
    const reconfirmed = await changeTiomanHold(
      form({
        action: 'extend',
        partyId: otherParty,
        mutationKey: randomUUID(),
        expectedVersion: partyVersion,
        expectedActivityVersion: moved.version,
        deadline: '2098-05-01',
        shopHoldConfirmed: 'on',
      })
    )
    assert.equal(reconfirmed.status, 'saved')
    assert.ok((await account(otherParty)).placeSecuredAt)
    assert.equal((await account(unpaid)).placeSecuredAt, null)
    await pool.query('UPDATE tioman_activities SET course_tiers_minor=$2 WHERE id=$1', [
      actor,
      JSON.stringify({ 1: 180000, 2: 170000, 3: 140000, 4: 140000 }),
    ])
    const third = actor + '-third'
    await pool.query(
      "INSERT INTO tioman_participants(id,party_id,activity_id,name,price_minor,deposit_minor) VALUES($1,$2,$3,'Third',140000,70000)",
      [third, divers[1], actor]
    )
    const thirdPayment = (amount, expectedVersion) => ({
      expectedVersion,
      total: amount,
      shopReconfirmed: 'on',
      mutationKey: randomUUID(),
      allocations: JSON.stringify([{ participantId: third, amount }]),
    })
    assert.equal((await record(form(thirdPayment('100', 3)))).status, 'saved')
    assert.equal((await account(divers[0])).feeMinor, 170000)
    const joinIntent = thirdPayment('600', 4)
    const competingIntent = { ...joinIntent, mutationKey: randomUUID(), bankDate:'2026-01-21', total:'850',
      allocations:JSON.stringify([{participantId:divers[1],amount:'850'}]) }
    const [joining, competing] = await Promise.all([record(form(joinIntent)), record(form(competingIntent))])
    assert.deepEqual([joining.status, competing.status].sort(), ['saved', 'stale'])
    const committedIntent = joining.status === 'saved' ? joinIntent : competingIntent
    assert.deepEqual(await record(form(committedIntent)), joining.status === 'saved' ? joining : competing)
    const assertReceipts = async expected => assert.equal((await pool.query(
      'SELECT count(*)::int AS n FROM tioman_receipts r JOIN tioman_transfers t ON t.id=r.transfer_id WHERE t.activity_id=$1',[actor])).rows[0].n,expected)
    await assertReceipts(4)
    if (joining.status === 'saved') {
      // The original RM850 balance has become RM550. Retrying the old amount must write no receipt.
      assert.equal((await record(form({...competingIntent,expectedVersion:5}))).field,'allocations')
      await assertReceipts(4)
      assert.equal((await account(divers[1])).outstandingMinor,55000)
      assert.equal((await record(form({...competingIntent,expectedVersion:5,total:'550',
        allocations:JSON.stringify([{participantId:divers[1],amount:'550'}])}))).status,'saved')
    } else {
      // Payment at the original agreed price wins. The third deposit now creates a refund for that original payer too.
      assert.equal((await account(divers[1])).feeMinor,170000)
      assert.equal((await record(form({...joinIntent,expectedVersion:5}))).status,'saved')
    }
    await assertReceipts(5)
    const afterThird = await Promise.all([divers[0], divers[1], third].map(account))
    assert.deepEqual(
      afterThird.map((row) => [row.feeMinor, row.netReceivedMinor, row.outstandingMinor, row.refundDueMinor]),
      [
        [140000, 170000, 0, 30000],
        joining.status === 'saved' ? [140000,140000,0,0] : [140000,170000,0,30000],
        [140000, 70000, 70000, 0],
      ]
    )
    assert.equal((await account(otherParty)).feeMinor, 170000)
    assert.deepEqual(await snapshot(), original)
    assert.equal(
      (await pool.query('SELECT count(*)::int n FROM tioman_price_changes WHERE actor_id=$1', [actor])).rows[0].n,
      2
    )
    assert.equal(await awards(), before)
  } finally {
    if (previousOwner === undefined) delete process.env.OKIM_REGISTRATION_OWNER_USER_ID
    else process.env.OKIM_REGISTRATION_OWNER_USER_ID = previousOwner
    if (seeded) await clean(pool, actor)
    await pool.end()
  }
})

// The accepted target is the named disposable DB only. Disable its append-only
// triggers under exclusive DDL locks, delete this run's IDs and restore in one transaction.
async function clean(pool, actor) {
  const client = await pool.connect()
  const tables = ['tioman_receipts', 'tioman_allocations', 'tioman_transfers', 'tioman_price_changes']
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM tioman_document_mail WHERE activity_id=ANY($1)', [[actor, actor + 'other']])
    for (const table of tables) await client.query('ALTER TABLE ' + table + ' DISABLE TRIGGER tioman_cash_immutable')
    for (const table of tables.slice(0, 2))
      await client.query(
        'DELETE FROM ' + table + ' WHERE transfer_id IN (SELECT id FROM tioman_transfers WHERE actor_id=$1)',
        [actor]
      )
    await client.query('DELETE FROM tioman_price_changes WHERE actor_id=$1', [actor])
    await client.query('DELETE FROM tioman_transfers WHERE actor_id=$1', [actor])
    for (const table of tables) await client.query('ALTER TABLE ' + table + ' ENABLE TRIGGER tioman_cash_immutable')
    await client.query('DELETE FROM tioman_mutations WHERE activity_id=ANY($1)', [[actor, actor + 'other']])
    for (const table of ['tioman_participants', 'tioman_parties'])
      await client.query('DELETE FROM ' + table + ' WHERE activity_id=ANY($1)', [[actor, actor + 'other']])
    await client.query('DELETE FROM audit_log WHERE actor_user_id=$1', [actor])
    await client.query('DELETE FROM tioman_activities WHERE id=ANY($1)', [[actor, actor + 'other']])
    await client.query('DELETE FROM users WHERE id=$1', [actor])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}
