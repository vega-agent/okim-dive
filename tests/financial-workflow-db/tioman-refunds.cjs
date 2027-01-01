const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const { auditTiomanCash } = require('../support/tioman-financial-audit.cjs')
const schema = require('../../src/db/schema.ts')

test('two payers fund one diver: partial refunds reconcile by source and serialize retries and competing intents', async () => {
  const actor = randomUUID()
  let db
  let role = 'instructor'
  for (const [name, exports] of [
    [
      '@/db',
      {
        get transactionDb() {
          return db
        },
      },
    ],
    ['@/auth', { auth: async () => ({ user: { id: actor, role } }) }],
    ['next/cache', { revalidatePath() {} }],
  ]) {
    const id = require.resolve(name)
    assert.equal(require.cache[id], undefined)
    require.cache[id] = { id, filename: id, loaded: true, exports }
  }
  const { recordTiomanRefund: refund, recordTiomanPayment: pay } = require('../../src/lib/tioman-payment-actions.ts')
  assert.equal(typeof refund, 'function', 'The instructor can record a source-linked cash refund')
  const pool = await openTiomanLocal()
  db = drizzle(pool, { schema })
  const activityId = randomUUID(),
    participantId = randomUUID(),
    other = randomUUID()
  console.log('Fixture actor and activity', actor, activityId)
  const bankDate = '2025-01-01'
  const form = (values) => {
    const form = new FormData()
    for (const [key, value] of Object.entries(values)) form.set(key, String(value))
    return form
  }
  try {
    await pool.query("INSERT INTO users(id,email) VALUES($1,$1||'@example.com')", [actor])
    await pool.query(
      `INSERT INTO tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,
      instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at)
      SELECT $1,'fun_dive',id,'Test shop','2096-08-01','2096-08-01',2,$2,now(),$2,now() FROM tioman_instructors WHERE is_iris`,
      [activityId, actor],
    )
    for (const id of [participantId, other]) {
      await pool.query(
        `INSERT INTO tioman_parties(id,activity_id,intake_channel,organiser_name,organiser_phone,hold_status,shop_hold_granted,hold_deadline)
        VALUES ($1,$2,'walk_in','Test','Phone','held',true,'2096-07-01')`,
        [id, activityId],
      )
      await pool.query(
        `INSERT INTO tioman_participants(id,activity_id,party_id,name,price_minor,deposit_minor)
        VALUES ($1,$2,$1,'Diver',20000,6000)`,
        [id, activityId],
      )
    }
    const sources = []
    for (const [i, amount] of ['60', '140'].entries()) {
      const saved = await pay(
        form({
          activityId,
          bankDate,
          expectedVersion: 1 + i,
          mutationKey: randomUUID(),
          payerName: 'Sponsor ' + i,
          payerPhone: 'Test',
          reference: randomUUID(),
          receivingAccount: 'Main', bankId: randomUUID(),
          total: amount,
          allocations: JSON.stringify([{ participantId, amount }]),
        }),
      )
      assert.equal(saved.status, 'saved')
      sources.push(
        (await pool.query('SELECT id FROM tioman_allocations WHERE transfer_id=$1', [saved.transactionId])).rows[0].id,
      )
    }
    const first = {
      activityId,
      participantId,
      allocationId: sources[0],
      expectedVersion: 3,
      mutationKey: randomUUID(),
      amount: '40',
      bankDate,
      reason: 'Agreed return',
    }
    const submit = (overrides = {}) => refund(form({ ...first, ...overrides }))
    role = 'customer'
    await assert.rejects(submit(), /Forbidden/)
    const {retryTiomanDocument} = require('../../src/lib/tioman-payment-actions.ts')
    await assert.rejects(retryTiomanDocument(form({documentId: 'unrelated'})), /Forbidden/)
    const {resendTiomanClaimInvitation} = require('../../src/lib/tioman-reward-actions.ts')
    await assert.rejects(resendTiomanClaimInvitation(participantId, 'stale-key'), /Forbidden/)
    role = 'instructor'
    assert.equal((await submit()).status, 'invalid', 'No entitlement before a revised charge')
    const { recordTiomanCancellation } = require('../../src/lib/tioman-payment-actions.ts')
    const cancel = () =>
      recordTiomanCancellation(
        form({
          activityId,
          participantId,
          expectedVersion: 3,
          mutationKey: randomUUID(),
          cause: 'diver_withdrawal',
          resolution: 'refund',
          reason: 'Agreed with diver',
          rate: 'keep',
        }),
      )
    const [decision, earlyRefund] = await Promise.all([cancel(), submit()])
    assert.equal(decision.status, 'saved')
    assert.ok(['invalid', 'stale'].includes(earlyRefund.status), 'No cash posts on the pre-cancellation revision')
    first.expectedVersion = decision.version
    assert.equal(
      (await submit({ bankDate: '2024-12-31' })).field,
      'bankDate',
      'Cash cannot be returned before its source transfer',
    )
    assert.equal((await submit({ participantId: other })).field, 'allocationId')
    assert.equal((await submit({ activityId: randomUUID() })).status, 'invalid')
    assert.equal((await submit({ amount: '60.01' })).field, 'amount')
    const [a, b] = await Promise.all([submit(), submit()])
    assert.equal(a.status, 'saved')
    assert.deepEqual(a, b)
    assert.equal((await submit({ amount: '39' })).field, 'mutationKey')
    const next = {
      expectedVersion: a.version,
      mutationKey: randomUUID(),
      amount: '20',
    }
    const race = await Promise.all([submit(next), submit({ ...next, mutationKey: randomUUID() })])
    assert.deepEqual(race.map((r) => r.status).sort(), ['saved', 'stale'])
    const version = race.find((r) => r.status === 'saved').version
    const balances = async () => {
      const { readTiomanAccount } = require('../../src/lib/tioman-finance.ts')
      const account = await db.transaction((tx) => readTiomanAccount(tx, participantId))
      return [account.grossReceivedMinor, account.actualRefundsMinor, account.netReceivedMinor, account.refundDueMinor]
    }
    assert.deepEqual(await balances(), [20000, 6000, 14000, 8000])

    assert.equal(
      (
        await submit({
          expectedVersion: version,
          mutationKey: randomUUID(),
          amount: '0.01',
        })
      ).field,
      'amount',
    )
    assert.equal(
      (
        await submit({
          allocationId: sources[1],
          expectedVersion: version,
          mutationKey: randomUUID(),
          amount: '80.01',
        })
      ).field,
      'amount',
    )
    const last = await submit({
      allocationId: sources[1],
      expectedVersion: version,
      mutationKey: randomUUID(),
      amount: '80',
    })
    assert.equal(last.status, 'saved')
    const issued = await pool.query(`SELECT document_snapshot->>'name' AS payer, amount_minor AS amount
      FROM tioman_refunds WHERE actor_id=$1 ORDER BY version`, [actor])
    assert.deepEqual(issued.rows, [
      {payer:'Sponsor 0', amount:4000}, {payer:'Sponsor 0', amount:2000}, {payer:'Sponsor 1', amount:8000},
    ])
    assert.deepEqual(await balances(), [20000, 14000, 6000, 0])
    const evidence = await auditTiomanCash(pool, activityId, new Map([[participantId, 'A']]))
    assert.deepEqual(
      evidence.map((row) => [row.totalMinor, row.allocations[0].returnedMinor]),
      [
        [6000, 6000],
        [14000, 8000],
      ],
    )
    console.log('Two-payer refund reconciliation', JSON.stringify(evidence))
  } finally {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      for (const table of [
        'tioman_decisions',
        'tioman_refunds',
        'tioman_receipts',
        'tioman_allocations',
        'tioman_transfers',
      ])
        await client.query('ALTER TABLE ' + table + ' DISABLE TRIGGER tioman_cash_immutable')
      await client.query('DELETE FROM tioman_document_mail WHERE activity_id=$1', [activityId])
      await client.query('DELETE FROM tioman_decisions WHERE actor_id=$1', [actor])
      await client.query('DELETE FROM tioman_refunds WHERE actor_id=$1', [actor])
      await client.query(
        'DELETE FROM tioman_receipts WHERE transfer_id IN (SELECT id FROM tioman_transfers WHERE activity_id=$1)',
        [activityId],
      )
      await client.query('DELETE FROM tioman_allocations WHERE activity_id=$1', [activityId])
      await client.query('DELETE FROM tioman_transfers WHERE activity_id=$1', [activityId])
      for (const table of [
        'tioman_decisions',
        'tioman_refunds',
        'tioman_receipts',
        'tioman_allocations',
        'tioman_transfers',
      ])
        await client.query('ALTER TABLE ' + table + ' ENABLE TRIGGER tioman_cash_immutable')
      await client.query('DELETE FROM tioman_participants WHERE activity_id=$1', [activityId])
      await client.query('DELETE FROM tioman_parties WHERE activity_id=$1', [activityId])
      await client.query('DELETE FROM tioman_activities WHERE id=$1', [activityId])
      await client.query('DELETE FROM audit_log WHERE actor_user_id=$1', [actor])
      await client.query('DELETE FROM users WHERE id=$1', [actor])
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    } finally {
      client.release()
      await pool.end()
    }
  }
})
