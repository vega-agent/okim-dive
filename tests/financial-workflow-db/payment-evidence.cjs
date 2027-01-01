// Only the migrated loopback rehearsal. No mail, hosted credentials or permanent fixtures.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal, profile } = require('../support/tioman-local.cjs')
assert.equal(profile, 'migrated')
let database, actor
for (const [name, exports] of [
  [
    '@/db',
    {
      get db() {
        return database
      },
      get transactionDb() {
        return database
      },
    },
  ],
  ['@/auth', { auth: async () => ({ user: { id: actor, role: 'instructor' } }) }],
  ['next/cache', { revalidatePath() {} }],
]) {
  const id = require.resolve(name)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
const { recordBookingPayment, linkPaymentEvidence } = require('../../src/lib/payment-actions.ts')
const { recordTiomanPayment } = require('../../src/lib/tioman-payment-actions.ts')
const form = (values) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(values)) f.set(k, String(v))
  return f
}
const book = (values) => recordBookingPayment(form(values))
const pay = (values) => recordTiomanPayment(form(values))

async function fixture(t, exercise, concurrent = false) {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const root = 'evidence-' + randomUUID()
  actor = root
  t.diagnostic('Fixture root ' + root)
  const iris = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  const mailbox = process.env.IRIS_DOCUMENT_EMAIL
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = root
  process.env.IRIS_DOCUMENT_EMAIL = root + '@example.com'
  const rollback = Error('rollback')
  try {
    const run = drizzle(client).transaction(async (tx) => {
      database = tx
      await client.query('insert into users(id,email,"emailVerified") values($1,$1||\'@example.com\',now())', [
        root,
      ])
      await client.query(
        `insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,travel_start,travel_end)
        values ($1,$1,'Trip','行程','open',1000,500,current_date+20,current_date+25)`,
        [root],
      )
      for (const id of [root, root + '-b']) {
        await client.query(
          `insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
          values ($1,$2,$1||'@example.com','awaiting_deposit','MYR',1000,'Asia/Kuala_Lumpur',$3)`,
          [id, root, { name: 'Guest', locale: 'en' }],
        )
        await client.query('insert into invoices(id,booking_id,number) values($1,$1,$1)', [id])
        await client.query(
          `insert into booking_stages(id,booking_id,position,kind,amount,due_date) values
          ($1,$1,1,'deposit',500,current_date+5),($1||'-f',$1,3,'final',500,current_date+10)`,
          [id],
        )
      }
      await client.query(
        `insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,
        instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at)
        select $1,'fun_dive',id,'Shop',current_date+60,current_date+61,2,$1,now(),$1,now() from tioman_instructors where is_iris`,
        [root],
      )
      await client.query(
        `insert into tioman_parties(id,activity_id,intake_channel,organiser_name,organiser_phone,hold_status,shop_hold_granted,hold_deadline)
        values ($1,$1,'walk_in','Test','Phone','held',true,current_date+30)`,
        [root],
      )
      await client.query(
        `insert into tioman_participants(id,activity_id,party_id,name,price_minor,deposit_minor)
        values ($1,$1,$1,'Diver',100000,50000)`,
        [root],
      )
      const evidence = { receivingAccount: 'Main', bankId: 'Private-ABC' }
      const a = {
        ...evidence,
        bookingId: root,
        amount: '100',
        paidOn: '2025-01-02',
        expectedRevision: 0,
        operationKey: randomUUID(),
      }
      const b = { ...a, bookingId: root + '-b', operationKey: randomUUID() }
      const island = {
        ...evidence,
        activityId: root,
        expectedVersion: 1,
        mutationKey: randomUUID(),
        bankDate: '2025-01-02',
        payerName: 'Sponsor',
        payerPhone: '555',
        reference: 'Public',
        total: '100',
        allocations: JSON.stringify([{ participantId: root, amount: '100' }]),
      }
      if (concurrent) return { root, a, b, island }
      await exercise({ client, tx, root, a, b, island })
      throw rollback
    })
    if (!concurrent) return await assert.rejects(run, (e) => e === rollback)
    const inputs = await run
    database = drizzle(pool)
    try {
      await exercise(inputs)
    } finally {
      // As in tioman-money, isolate deletion of this test's immutable rows under exclusive locks.
      await client.query('begin')
      try {
        await client.query('delete from tioman_document_mail where activity_id=$1', [root])
        const tables = ['tioman_receipts', 'tioman_allocations', 'tioman_transfers']
        for (const table of tables)
          await client.query('alter table ' + table + ' disable trigger tioman_cash_immutable')
        await client.query(
          'delete from tioman_receipts where transfer_id in (select id from tioman_transfers where activity_id=$1)',
          [root],
        )
        for (const table of ['tioman_allocations', 'tioman_transfers', 'tioman_participants', 'tioman_parties'])
          await client.query('delete from ' + table + ' where activity_id=$1', [root])
        for (const table of tables)
          await client.query('alter table ' + table + ' enable trigger tioman_cash_immutable')
        await client.query('delete from tioman_activities where id=$1', [root])
        const ids = [root, root + '-b']
        await client.query(
          'delete from payment_allocations where payment_id in (select id from payments where booking_id=any($1))',
          [ids],
        )
        for (const table of ['overseas_guest_mail', 'payments', 'payment_claims', 'invoices', 'booking_stages'])
          await client.query('delete from ' + table + ' where booking_id=any($1)', [ids])
        await client.query('delete from bookings where product_id=$1', [root])
        await client.query('delete from trips where id=$1', [root])
        await client.query('delete from audit_log where actor_user_id=$1', [root])
        await client.query('delete from users where id=$1', [root])
        await client.query('commit')
      } catch (e) {
        await client.query('rollback')
        throw e
      }
    }
  } finally {
    client.release()
    await pool.end()
    for (const [name, value] of [
      ['OKIM_REGISTRATION_OWNER_USER_ID', iris],
      ['IRIS_DOCUMENT_EMAIL', mailbox],
    ]) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test('a new form cannot record the same bank ID on another booking or activity', (t) =>
  fixture(t, async ({ a, b, island, client }) => {
    const first = await book(a)
    assert.equal(first.status, 'saved')
    assert.deepEqual(await book(a), first)
    assert.equal(
      (await book({ ...b, amount: 200, paidOn: '2025-02-01', bankId: ' private-abc ', receivingAccount: 'MAIN' }))
        .status,
      'already_recorded',
    )
    assert.equal((await pay({ ...island, distinctFrom: first.paymentId })).status, 'already_recorded')
    assert.equal((await book({ ...a, bankId: 'Other' })).messageKey, 'key_reused')
    assert.equal((await book({ ...a, expectedRevision: 1 })).messageKey, 'key_reused')
    assert.equal((await book({ ...b, amount: 200, receivingAccount: 'Other' })).status, 'saved')
    assert.doesNotMatch(
      JSON.stringify(
        (await client.query('select receipt_snapshot from payments where booking_id=$1', [a.bookingId])).rows,
      ),
      /Private-ABC/i,
    )
  }))

test('an equal credit requires separate statement lines and confirmation', (t) =>
  fixture(t, async ({ a, b, island }) => {
    const line = { bankId: '', statementPeriod: '2025-01', statementLine: '12' }
    for (const bad of [
      { bankId: '' },
      { ...line, statementLine: '0' },
      { ...line, statementPeriod: '2025-13' },
      { ...line, bankId: 'both' },
      { receivingAccount: ' ' },
    ])
      assert.equal((await book({ ...a, ...bad })).messageKey, 'invalid')
    const first = await book({ ...a, ...line })
    assert.equal(first.status, 'saved')
    assert.equal(
      (await book({ ...b, ...line, statementLine: '012', distinctFrom: first.paymentId })).status,
      'already_recorded',
    )
    const separate = { ...island, ...line, statementLine: '13' }
    assert.equal((await pay(separate)).status, 'possible_duplicate')
    assert.equal((await pay({ ...separate, distinctFrom: first.paymentId })).status, 'saved')
  }))

test('legacy matches block fresh entry until verified Iris links the actual receipt without changing cash', (t) =>
  fixture(t, async ({ a, b, island, client, root }) => {
    const first = await book(a)
    assert.equal(first.status, 'saved')
    await client.query("delete from audit_log where actor_user_id=$1 and entity='bank_evidence'", [root])
    const next = { ...b, bankId: 'Private-DEF', distinctFrom: first.paymentId }
    assert.equal((await book(next)).status, 'legacy_match')
    assert.equal((await pay({ ...island, bankId: 'Private-DEF' })).status, 'legacy_match')
    const link = (values = {}) =>
      linkPaymentEvidence(form({ ...a, flow: 'overseas', receiptId: first.paymentId, ...values }))
    actor = root + '-other'
    await assert.rejects(link(), /Forbidden/)
    actor = root
    await client.query('update users set "emailVerified"=null where id=$1', [root])
    await assert.rejects(link(), /Forbidden/)
    await client.query('update users set "emailVerified"=now() where id=$1', [root])
    assert.equal((await link({ receiptId: 'missing' })).status, 'invalid')
    assert.equal((await link()).status, 'linked')
    assert.equal((await link()).status, 'linked')
    assert.equal((await link({ bankId: 'changed' })).status, 'already_recorded')
    assert.equal(
      (await client.query('select payment_revision from bookings where id=$1', [root])).rows[0].payment_revision,
      1,
    )
    assert.equal((await pay(island)).status, 'already_recorded')
    assert.equal((await book(next)).status, 'saved')
  }))

test('a rollback frees both keys and a failed dispatch preserves the Tioman receipt for retry', (t) =>
  fixture(t, async ({ tx, client, island, root, a }) => {
    database = {
      transaction: (run) =>
        tx.transaction(async (inner) => {
          await run(inner)
          throw Error('before commit')
        }),
    }
    await assert.rejects(pay(island), /before commit/)
    assert.equal((await book(a)).messageKey, 'unavailable')
    assert.equal(
      (
        await client.query(
          `select 1 from audit_log where actor_user_id=$1
      union all select 1 from payments where booking_id=$1
      union all select 1 from tioman_transfers where activity_id=$1`,
          [root],
        )
      ).rowCount,
      0,
    )
    let saved = false
    database = {
      transaction: async (run) => {
        if (saved) throw Error('after commit')
        const result = await tx.transaction(run)
        saved = true
        return result
      },
    }
    const first = await pay(island)
    assert.equal(first.status, 'saved')
    assert.equal(first.mailUnconfirmed, true)
    database = tx
    assert.equal((await pay(island)).receiptId, first.receiptId)
    assert.equal((await pay({ ...island, bankId: 'changed' })).field, 'mutationKey')
    assert.equal((await book(a)).status, 'already_recorded')
    const docs = await client.query(
      'select r.snapshot,m.body,m.status from tioman_receipts r join tioman_document_mail m using(id) where m.activity_id=$1',
      [root],
    )
    assert.equal(docs.rowCount, 1)
    assert.equal(docs.rows[0].status, 'suppressed')
    assert.match(docs.rows[0].body, /Public/)
    assert.doesNotMatch(JSON.stringify(docs.rows), /Private-ABC/i)
  }))

test('concurrent requests for one bank ID on two bookings and Tioman save exactly once', (t) =>
  fixture(
    t,
    async ({ a, b, island, root }) => {
      const attempts = await Promise.allSettled([
        book(a),
        book({ ...b, amount: 200 }),
        pay({ ...island, bankDate: '2025-01-03' }),
      ])
      const results = attempts.map((attempt) => {
        if (attempt.status === 'rejected') throw attempt.reason
        return attempt.value
      })
      const savedCount = results.filter((r) => r.status === 'saved').length
      assert.equal(savedCount, 1, JSON.stringify(results.map((r) => r.status)))
      assert.equal(results.filter((r) => r.status === 'already_recorded').length, 2)
      const { sql } = require('drizzle-orm')
      const rows = await database.execute(sql`select 1 from payments where verified_by=${root}
        union all select 1 from tioman_transfers where actor_id=${root}`)
      assert.equal(rows.rowCount, 1)
    },
    true,
  ))

test('a linked Tioman receipt follows replacements and the old request cannot retry its mail', (t) =>
  fixture(t, async ({ client, tx, root, island, a }) => {
    const first = await pay(island)
    assert.equal(first.status, 'saved')
    await client.query("delete from audit_log where actor_user_id=$1 and entity='bank_evidence'", [root])
    const link = () => linkPaymentEvidence(form({ ...island, flow: 'tioman', receiptId: first.receiptId }))
    assert.equal((await link()).status, 'linked')
    assert.equal((await book(a)).status, 'already_recorded')
    const { findCredit, parseEvidence } = require('../../src/lib/payment-evidence.ts')
    const evidence = parseEvidence(form(island))
    const next = root + '-new',
      current = root + '-current'
    for (const [id, replacementId] of [
      [first.transactionId, next],
      [next, current],
    ]) {
      await client.query(
        `insert into audit_log(id,entity,entity_id,action,meta)
      values ('cash-retired:tioman:'||$1,'transfer',$1,'retired',$2)`,
        [id, { replacementId }],
      )
    }
    assert.deepEqual(await findCredit(tx, evidence), { flow: 'tioman', id: current })
    await client.query("update tioman_document_mail set status='pending' where id=$1", [first.receiptId])
    assert.equal((await pay(island)).status, 'already_recorded')
    assert.equal((await link()).status, 'invalid')
    assert.equal(
      (await client.query('select status from tioman_document_mail where id=$1', [first.receiptId])).rows[0]
        .status,
      'pending',
    )
  }))

for (const flow of ['overseas', 'tioman']) {
  test(flow + ' requires review of the full set when a lower-ranked credit appears', (t) =>
    fixture(t, async ({ a, b, island }) => {
      const first = await book(a)
      const submit = flow === 'overseas' ? book : pay
      const third = {
        ...(flow === 'overseas' ? { ...a, expectedRevision: 1, operationKey: randomUUID() }
          : { ...island, reference: a.bookingId }),
        bankId: '', statementPeriod: '2025-01', statementLine: '37',
      }
      const review = await submit(third)
      assert.equal(review.status, 'possible_duplicate')
      assert.equal(review.paymentId, first.paymentId)
      const second = await book({ ...b, bankId: 'Private-DEF', distinctFrom: first.paymentId })
      assert.equal(second.status, 'saved')
      const refreshed = await submit({ ...third, distinctFrom: review.paymentId })
      assert.equal(refreshed.status, 'possible_duplicate')
      assert.deepEqual(refreshed.matches.map((row) => row.receiptId), [first.paymentId, second.paymentId])
      assert.doesNotMatch(JSON.stringify(refreshed), /private-|bank-evidence:|receivingAccount/i)
      assert.notEqual(refreshed.distinctFrom, first.paymentId)
      const confirmed = { ...third, distinctFrom: refreshed.distinctFrom }
      const saved = await submit(confirmed)
      assert.equal(saved.status, 'saved')
      assert.deepEqual(await submit(confirmed), saved)
    }))

  for (const access of ['other instructor', 'unverified Iris']) {
    test(flow + ' equal credit requires verified Iris even with the receipt ID · ' + access, (t) =>
      fixture(t, async ({ client, root, a, island }) => {
        const other = root + '-instructor'
        await client.query(`insert into users(id,email,"emailVerified") values($1,$1||'@example.com',now())`, [
          other,
        ])
        actor = other
        // Either workflow accepts ordinary first entries from an instructor.
        const first = flow === 'overseas' ? await pay(island) : await book(a)
        assert.equal(first.status, 'saved')
        const confirmed = {
          ...(flow === 'overseas' ? a : island),
          bankId: 'DIFFERENT-CREDIT',
          distinctFrom: first.receiptId ?? first.paymentId,
        }
        const submit = flow === 'overseas' ? book : pay
        if (access === 'unverified Iris') {
          actor = root
          await client.query('update users set "emailVerified"=null where id=$1', [root])
        }
        assert.deepEqual(await submit(confirmed), { status: 'owner_required' })
        const cash = await client.query(
          `select 1 from payments where booking_id=$1
          union all select 1 from tioman_transfers where activity_id=$1`,
          [root],
        )
        assert.equal(cash.rowCount, 1)
        actor = root
        await client.query('update users set "emailVerified"=now() where id=$1', [root])
        const saved = await submit(confirmed)
        assert.equal(saved.status, 'saved')
        assert.deepEqual(await submit(confirmed), saved)
      }),
    )
  }
}
