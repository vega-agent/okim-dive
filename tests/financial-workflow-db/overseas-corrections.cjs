// Run with TIOMAN_REHEARSAL=migrated only. Rollback fixtures except the explicitly cleaned concurrent test.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal, profile } = require('../support/tioman-local.cjs')
assert.equal(profile, 'migrated')
process.env.AUTH_SECRET = randomUUID()
let database, actor
for (const [name, exports] of [
  [
    '@/db',
    {
      get transactionDb() {
        return database
      },
      get db() {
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
const { recordBookingPayment, cancelBooking, recordBookingRefund } = require('../../src/lib/payment-actions.ts')
const { completeBooking, redeemPoints } = require('../../src/lib/portal-actions.ts')
const { readReceipt } = require('../../src/lib/payment-documents.ts')
const { readPaymentBooks } = require('../../src/lib/payment-queries.ts')
const { messageAudienceStatuses, slotsConsumed } = require('../../src/lib/trip-display.ts')
const { previewCorrection, saveCorrection } = require('../../src/lib/payment-correction-actions.ts')

function form(values) {
  const f = new FormData()
  for (const [k, v] of Object.entries(values)) f.set(k, String(v))
  return f
}

const day = '2025-01-01'
const edit = (receiptId, bookingId, amount = 450, paidOn = day) => ({
  flow: 'overseas',
  receiptId,
  bookingId,
  amount,
  paidOn,
  reason: 'Checked the statement',
  operationKey: randomUUID(),
})
const duplicate = (receiptId, survivorId) => ({
  flow: 'overseas',
  receiptId,
  survivorId,
  reason: 'Same credit',
  operationKey: randomUUID(),
})
async function review(input) {
  const result = await previewCorrection(form(input))
  assert.equal(result.status, 'preview', JSON.stringify(result))
  return { ...input, previewToken: result.previewToken }
}
async function save(input) {
  const saved = await saveCorrection(form(input))
  assert.equal(saved.status, 'saved', JSON.stringify(saved))
  return saved
}

function scenario(title, run) {
  test(title, async (t) => {
    const pool = await openTiomanLocal()
    const client = await pool.connect()
    const root = 'correct-' + randomUUID(),
      amy = root + '-a',
      ben = root + '-b',
      guest = root + '-g'
    const owner = process.env.OKIM_REGISTRATION_OWNER_USER_ID,
      mailbox = process.env.IRIS_DOCUMENT_EMAIL
    actor = root + '-iris'
    process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
    process.env.IRIS_DOCUMENT_EMAIL = actor + '@example.com'
    const rollback = Error('rollback')
    const query = async (sql, ...args) => (await client.query(sql, args)).rows
    t.diagnostic('Fixture ' + root)
    try {
      await assert.rejects(
        drizzle(client).transaction(async (tx) => {
          database = tx
          for (const id of [actor, amy, ben])
            await query('insert into users(id,email,"emailVerified") values($1,$2,now())', id, id + '@example.com')
          await query(
            `insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,capacity,travel_start,travel_end)
          values($1,$1,'Trip','Trip','open',1200,500,3,current_date+60,current_date+65)`,
            root,
          )
          for (const id of [amy, ben, guest]) {
            if (id !== guest)
              await query(
                'insert into customers(id,user_id,name,email) values($1,$1,$2,$3)',
                id,
                id === amy ? 'Amy' : 'Ben',
                id + '@example.com',
              )
            await query(
              `insert into bookings(id,product_id,customer_id,guest_email,original_price_amount,departure_timezone,currency,declarations)
            values($1,$2,$3,$4,1200,'Asia/Kuala_Lumpur','MYR','{"name":"Guest"}')`,
              id,
              root,
              id === guest ? null : id,
              id === guest ? id + '@example.com' : null,
            )
            await query('insert into invoices(id,booking_id,number) values($1,$1,$1)', id)
            await query(
              `insert into booking_stages(id,booking_id,position,kind,amount,due_date) values
            ($1,$1,1,'deposit',500,current_date+5),($1||'-2',$1,2,'deposit',200,current_date+10),($1||'-f',$1,3,'final',500,current_date+20)`,
              id,
            )
          }
          const pay = async (
            bookingId = amy,
            amount = 500,
            expectedRevision = 0,
            paidOn = day,
            distinctFrom = '',
          ) => {
            const paid = await recordBookingPayment(
              form({
                bookingId,
                amount,
                expectedRevision,
                paidOn,
                distinctFrom,
                operationKey: randomUUID(),
                receivingAccount: 'Test',
                bankId: randomUUID(),
              }),
            )
            assert.equal(paid.status, 'saved', JSON.stringify(paid))
            return paid.paymentId
          }
          const redeem = async (id, expectedRevision) => {
            await query(
              "insert into points_ledger(id,customer_id,type,points,expires_at) values($1,$1,'manual',100,now()+interval '1 year')",
              id,
            )
            assert.deepEqual(
              await redeemPoints(
                form({
                  bookingId: id,
                  points: 20,
                  expectedRevision,
                  operationKey: randomUUID(),
                  expectedDiscountMinor: 100,
                }),
              ),
              { status: 'saved' },
            )
          }
          const book = () => readPaymentBooks({ bookingIds: [amy, ben, guest] })
          const unlink = (id) => query("delete from audit_log where entity_id=$1 and entity='bank_evidence'", id)
          await run({ query, root, amy, ben, guest, pay, book, redeem, unlink, tx })
          throw rollback
        }),
        (error) => error === rollback,
      )
    } finally {
      client.release()
      await pool.end()
      for (const [key, value] of [
        ['OKIM_REGISTRATION_OWNER_USER_ID', owner],
        ['IRIS_DOCUMENT_EMAIL', mailbox],
      ]) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
}

scenario(
  'moving RM500 changes confirmed briefing access, preserves both seats and restores redemption eligibility',
  async ({ amy, ben, pay, book, redeem, query, tx }) => {
    const id = await pay()
    const request = await review(edit(id, ben, 500))
    const saved = await save(request)
    assert.deepEqual(await save(request), saved)
    assert.equal((await saveCorrection(form({ ...request, reason: 'Other' }))).messageKey, 'key_reused')
    const { summaries, bookings, payments } = await book()
    const a = summaries.get(amy),
      b = summaries.get(ben)
    const amyReceived = a.netReceivedMinor,
      benReceived = b.netReceivedMinor,
      refunded = a.refundedMinor + b.refundedMinor
    assert.deepEqual([amyReceived, benReceived, refunded], [0, 50000, 0])
    assert.deepEqual([a.revision, b.revision], [2, 1])
    assert.deepEqual(
      bookings.filter((b) => messageAudienceStatuses('confirmed').includes(b.status)).map((b) => b.id),
      [ben],
    )
    assert.equal(slotsConsumed(bookings.map((b) => b.status)), 3)
    assert.deepEqual(
      payments.map((p) => p.id),
      saved.receiptIds,
    )
    const viewer = (id) => ({ id, customerId: id })
    assert.deepEqual(await readReceipt(tx, viewer(amy), id), { withdrawn: true })
    assert.equal(await readReceipt(tx, viewer(amy), saved.receiptIds[0]), null)
    assert.equal((await readReceipt(tx, viewer(ben), saved.receiptIds[0])).customerName, 'Ben')
    const [audit] = await query('select actor_user_id,meta from audit_log where id=$1', saved.correctionId)
    assert.equal(audit.actor_user_id, actor)
    assert.equal(audit.meta.reason, request.reason)
    assert.equal(audit.meta.impact.receipts[0].before.bookingId, amy)
    assert.equal(audit.meta.impact.receipts[0].after.bookingId, ben)
    await redeem(amy, 2)
  },
)

scenario(
  'RM500 to RM450 replays a later credit across stages, forwards running totals and refunds only the final portion',
  async ({ guest, pay, book, query, root }) => {
    const first = await pay(guest),
      later = await pay(guest, 400, 1)
    const originals = () => query('select * from payments where id in ($1,$2) order by id', first, later)
    const before = await originals()
    const input = edit(first, guest)
    await query("update overseas_guest_mail set status='accepted' where id=$1", 'receipt:' + first)
    const preview = await previewCorrection(form(input))
    assert.deepEqual(
      preview.impact.receipts.map((r) => [r.receiptId, r.mailStatus]),
      [
        [first, 'accepted'],
        [later, 'suppressed'],
      ],
    )
    await query('update trips set rm_rate=2 where id=$1', root)
    const { receiptIds } = await save({ ...input, previewToken: preview.previewToken })
    assert.deepEqual(await originals(), before)
    const { summaries, payments } = await book()
    assert.equal(summaries.get(guest).refundedMinor, 0)
    assert.deepEqual(
      payments.map((p) => p.id),
      receiptIds,
    )
    assert.deepEqual(
      payments.map((p) => p.rmAmount),
      ['450.00', '400.00'],
    )
    for (const [i, p] of payments.entries())
      assert.deepEqual(
        await query(
          'select p.verified_at=o.verified_at as preserved from payments p, payments o where p.id=$1 and o.id=$2',
          p.id,
          [first, later][i],
        ),
        [{ preserved: true }],
      )
    assert.deepEqual(
      payments[1].receiptSnapshot.allocations.map((a) => a.amountMinor),
      [5000, 20000, 15000],
    )
    for (const [i, id] of receiptIds.entries()) {
      const [mail] = await query('select * from overseas_guest_mail where id=$1', 'receipt:' + id)
      assert.equal(mail.status, 'suppressed')
      assert.equal(mail.recipient, actor + '@example.com')
      assert.ok(mail.body.includes('Net received MYR ' + [450, 850][i] + '.00'))
      assert.ok(mail.body.includes('Outstanding MYR ' + [750, 350][i] + '.00'))
      assert.ok(!mail.body.includes(input.reason))
    }
    const cancelled = await cancelBooking(
      form({ bookingId: guest, expectedRevision: 3, cancellationKind: 'diver_withdrawal', reason: 'Withdrew' }),
    )
    assert.equal(cancelled.summary.refundOutstandingMinor, 15000)
    const refund = await recordBookingRefund(
      form({ bookingId: guest, amount: 150, paidOn: day, operationKey: randomUUID(), expectedRevision: 4 }),
    )
    assert.equal(refund.status, 'saved')
    assert.equal((await book()).payments.find((p) => p.kind === 'refund').sourcePaymentId, receiptIds[1])
    assert.equal((await previewCorrection(form(edit(receiptIds[0], guest, 400)))).status, 'error')
  },
)

scenario(
  'date only leaves the next receipt alone and eligible completion earns once from corrected cash',
  async ({ amy, root, pay, book, query }) => {
    const first = await pay(),
      second = await pay(amy, 700, 1)
    const original = (await book()).payments[0]
    const saved = await save(await review(edit(first, amy, 500, '2025-01-02')))
    assert.equal(saved.receiptIds.length, 1)
    const { payments } = await book()
    assert.equal(payments[0].receiptSnapshot.recordedAt, original.receiptSnapshot.recordedAt)
    assert.equal(payments[0].receiptSnapshot.paidOn, '2025-01-02')
    assert.equal(payments[1].id, second)
    assert.deepEqual(await query('select id from points_ledger where booking_id=$1', amy), [])
    await query('update trips set travel_start=current_date-10,travel_end=current_date-5 where id=$1', root)
    for (let i = 0; i < 2; i++) await completeBooking(form({ bookingId: amy, participated: 'on' }))
    const awards = await query('select points,rule_snapshot from points_ledger where booking_id=$1', amy)
    assert.deepEqual(
      awards.map((row) => row.points),
      [1200],
    )
    assert.deepEqual(
      awards[0].rule_snapshot.allocations.map((a) => a.paymentId),
      [saved.receiptIds[0], second],
    )
  },
)

scenario(
  'only an unlinked duplicate can retire against the linked survivor, including when that survivor needs replay',
  async ({ amy, pay, book, unlink }) => {
    const first = await pay(),
      later = await pay(amy, 500, 1, day, first)
    const input = duplicate(first, later)
    assert.equal((await previewCorrection(form(input))).messageKey, 'evidence_conflict')
    await unlink(first)
    assert.equal((await previewCorrection(form(duplicate(first, first)))).status, 'error')
    const result = await save(await review(input))
    const { payments } = await book()
    assert.deepEqual(
      payments.map((p) => p.id),
      [result.survivorId],
    )
    assert.notEqual(result.survivorId, later)
    assert.equal(payments[0].receiptSnapshot.grossReceivedMinor, 50000)
  },
)

scenario(
  'a migrated redemption even one microsecond after the payment blocks a move',
  async ({ ben, pay, redeem, query }) => {
    const first = await pay()
    await redeem(ben, 0)
    await query(`update points_ledger set created_at=(select verified_at from payments where id=$1)
      + interval '1 microsecond' where booking_id=$2 and type='redeemed'`, first, ben)
    assert.equal((await previewCorrection(form(edit(first, ben, 500)))).messageKey, 'redemption')
    await query(`update points_ledger set created_at=created_at-interval '2 microseconds'
      where booking_id=$1 and type='redeemed'`, ben)
    await review(edit(first, ben, 500))
  },
)

scenario(
  'a moved credit cannot predate a redemption, a later credit keeps the target discount',
  async ({ amy, ben, pay, book, redeem }) => {
    const first = await pay()
    await redeem(ben, 0)
    assert.equal((await previewCorrection(form(edit(first, ben, 500)))).messageKey, 'redemption')
    const later = await pay(amy, 400, 1)
    await save(await review(edit(later, ben, 400)))
    const { summaries } = await book()
    assert.deepEqual([summaries.get(ben).discountMinor, summaries.get(ben).outstandingMinor], [100, 79900])
  },
)

scenario(
  'saving needs Iris and confirmation bound to versions, reason, credit and guest identity',
  async ({ guest, pay, query, book }) => {
    const id = await pay(guest)
    const input = edit(id, guest)
    const v = await review(input)
    const owner = actor
    actor = guest
    assert.equal((await previewCorrection(form(input))).messageKey, 'forbidden')
    assert.equal((await saveCorrection(form(v))).messageKey, 'forbidden')
    actor = owner
    assert.equal((await saveCorrection(form(input))).status, 'error')
    for (const patch of [{ amount: 300 }, { reason: 'other' }, { operationKey: randomUUID() }])
      assert.equal((await saveCorrection(form({ ...v, ...patch }))).messageKey, 'stale')
    await query('update bookings set guest_email=$2 where id=$1', guest, guest + '-other@example.com')
    assert.equal((await saveCorrection(form(v))).messageKey, 'stale')
    const refreshed = await review(input)
    await query('update bookings set payment_revision=payment_revision+1 where id=$1', guest)
    assert.equal((await saveCorrection(form(refreshed))).messageKey, 'stale')
    assert.deepEqual(
      (await book()).payments.map((p) => p.id),
      [id],
    )
  },
)

scenario(
  'missing later evidence or an old sending claim stops the whole replay',
  async ({ guest, pay, query, book, unlink }) => {
    const first = await pay(guest),
      later = await pay(guest, 300, 1)
    const request = await review(edit(first, guest))
    await query(
      "update overseas_guest_mail set status='sending',attempted_at=now()-interval '2 days' where id=$1",
      'receipt:' + later,
    )
    assert.equal((await saveCorrection(form(request))).messageKey, 'sending')
    await query("update overseas_guest_mail set status='suppressed' where id=$1", 'receipt:' + later)
    await unlink(later)
    const rejected = await saveCorrection(form(request))
    assert.equal(rejected.messageKey, 'evidence_required')
    assert.equal(rejected.receiptId, later)
    assert.deepEqual(
      (await book()).payments.map((p) => p.id),
      [first, later],
    )
  },
)

scenario(
  'closed, excess, malformed, ineligible, foreign and unverified credits fail before posting',
  async ({ root, amy, ben, pay, query, book }) => {
    const id = await pay()
    const input = edit(id, amy)
    for (const patch of [
      { amount: 0 },
      { amount: 500 },
      { amount: 1201 },
      { paidOn: '2999-01-01' },
      { reason: '' },
      { operationKey: 'x' },
    ])
      assert.equal((await previewCorrection(form({ ...input, ...patch }))).status, 'error')
    for (const sql of [
      "currency='USD'",
      "currency='MYR',eligibility_status='declined'",
      "eligibility_status='approved',product_id='other'",
      "product_id=$2,status='cancelled'",
    ]) {
      await query('update bookings set ' + sql + ' where id=$1', ben, ...(sql.includes('$2') ? [root] : []))
      assert.equal((await previewCorrection(form(edit(id, ben)))).status, 'error')
    }
    await query("update payment_claims set status='rejected' where booking_id=$1", amy)
    assert.equal((await previewCorrection(form(input))).status, 'error')
    await query("update payment_claims set status='verified' where booking_id=$1", amy)
    await query('update trips set travel_start=current_date-1 where id=$1', root)
    assert.equal((await previewCorrection(form(input))).status, 'error')
    await query('update trips set travel_start=current_date+1 where id=$1', root)
    await query(
      "insert into points_ledger(id,customer_id,booking_id,type,points) values($1,$1,$1,'earned',100)",
      amy,
    )
    assert.equal((await previewCorrection(form(input))).status, 'error')
    assert.deepEqual(
      (await book()).payments.map((p) => p.id),
      [id],
    )
  },
)

scenario(
  'failure after writing rolls back the receipts, audit, mail and revision together',
  async ({ guest, pay, tx, query }) => {
    const request = await review(edit(await pay(guest), guest))
    database = {
      transaction: (run) =>
        tx.transaction(async (inner) => {
          const result = await run(inner)
          assert.equal(result.status, 'saved')
          throw Error('commit failed')
        }),
    }
    assert.equal((await saveCorrection(form(request))).status, 'error')
    database = tx
    assert.equal((await query('select * from payments where booking_id=$1', guest)).length, 1)
    assert.equal((await query('select * from overseas_guest_mail where booking_id=$1', guest)).length, 1)
    assert.equal((await query('select payment_revision from bookings where id=$1', guest))[0].payment_revision, 1)
    await save(request)
  },
)

scenario(
  'a post-commit delivery failure leaves a saved result and retryable forwarding copy',
  async ({ guest, pay, tx, query }) => {
    const request = await review(edit(await pay(guest), guest))
    let committed = false
    database = {
      transaction: async (run) => {
        if (committed) throw Error('mail offline')
        const result = await tx.transaction(run)
        committed = true
        return result
      },
    }
    const saved = await save(request)
    assert.equal(saved.mailUnconfirmed, true)
    database = tx
    const mail = async () =>
      query('select status from overseas_guest_mail where id=$1', 'receipt:' + saved.receiptIds[0])
    assert.deepEqual(await mail(), [{ status: 'pending' }])
    assert.deepEqual((await save(request)).receiptIds, saved.receiptIds)
    assert.deepEqual(await mail(), [{ status: 'suppressed' }])
  },
)

scenario(
  'moving the earliest credit replays both histories and returns its own replacement first',
  async ({ amy, ben, guest, pay, book, query }) => {
    const first = await pay(amy),
      a2 = await pay(amy, 350, 1),
      b2 = await pay(ben, 400)
    const input = edit(first, ben, 500)
    const preview = await previewCorrection(form(input))
    assert.equal(preview.status, 'preview')
    assert.deepEqual(preview.impact.receipts.map((r) => r.receiptId).sort(), [first, a2, b2].sort())
    const saved = await save({ ...input, previewToken: preview.previewToken })
    const { payments, summaries } = await book()
    assert.deepEqual(
      payments.map((p) => [p.bookingId, p.receiptSnapshot.grossReceivedMinor]),
      [
        [ben, 50000],
        [amy, 35000],
        [ben, 90000],
      ],
    )
    assert.equal(saved.receiptIds[0], payments[0].id)
    assert.deepEqual(
      [amy, ben, guest].map((id) => summaries.get(id).revision),
      [3, 2, 0],
    )
    assert.deepEqual(
      payments[2].receiptSnapshot.allocations.map((a) => a.amountMinor),
      [20000, 20000],
    )
    assert.equal(
      (await query('select count(*)::int n from payment_allocations where payment_id=$1', payments[1].id))[0].n,
      1,
    )
  },
)

scenario(
  'retiring the last duplicate keeps one survivor without issuing any new receipt',
  async ({ amy, pay, book, unlink }) => {
    const first = await pay(),
      later = await pay(amy, 500, 1, day, first)
    await unlink(later)
    const saved = await save(await review(duplicate(later, first)))
    assert.deepEqual([saved.receiptIds, saved.forwardIds, saved.survivorId], [[], [], first])
    assert.deepEqual(
      (await book()).payments.map((p) => p.id),
      [first],
    )
  },
)

scenario(
  'a failed forwarding attempt reports saved cash separately from unsuccessful mail',
  async ({ guest, pay, query }) => {
    const first = await pay(guest)
    delete process.env.IRIS_DOCUMENT_EMAIL
    const saved = await save(await review(edit(first, guest)))
    assert.deepEqual(
      await query('select status from overseas_guest_mail where id=$1', 'receipt:' + saved.receiptIds[0]),
      [{ status: 'not_sent' }],
    )
    assert.equal(saved.mailUnconfirmed, true)
  },
)

scenario(
  'pending claims, changed delivery state and revoked owner access cannot reuse a preview',
  async ({ guest, pay, query }) => {
    const first = await pay(guest),
      request = await review(edit(first, guest))
    await query('update users set "emailVerified"=null where id=$1', actor)
    assert.equal((await saveCorrection(form(request))).messageKey, 'forbidden')
    await query('update users set "emailVerified"=now() where id=$1', actor)
    await query("update overseas_guest_mail set status='accepted' where id=$1", 'receipt:' + first)
    assert.equal((await saveCorrection(form(request))).messageKey, 'stale')
    await query("update overseas_guest_mail set status='suppressed' where id=$1", 'receipt:' + first)
    await query(
      "insert into payment_claims(id,booking_id,amount,currency,paid_on,reference) values($1,$1,100,'MYR',now(),$1)",
      guest,
    )
    assert.equal((await saveCorrection(form(request))).messageKey, 'claim')
    assert.equal((await query('select id from payments where booking_id=$1', guest)).length, 1)
  },
)

test('concurrent identical saves commit once and the competing signed correction becomes stale', async (t) => {
  const { sql } = require('drizzle-orm')
  const pool = await openTiomanLocal()
  const root = 'correct-race-' + randomUUID()
  const owner = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  actor = root
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = root
  t.diagnostic('Committed fixture ' + root)
  const db = drizzle(pool)
  database = db
  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`insert into users(id,email,"emailVerified") values(${root},${root + '@example.com'},now())`,
      )
      await tx.execute(
        sql`insert into customers(id,user_id,name,email) values(${root},${root},'Member',${root + '@example.com'})`,
      )
      await tx.execute(sql`insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,travel_start,travel_end)
        values(${root},${root},'Trip','Trip','open',1000,500,current_date+20,current_date+25)`)
      await tx.execute(sql`insert into bookings(id,product_id,customer_id,currency,original_price_amount,departure_timezone,declarations)
        values(${root},${root},${root},'MYR',1000,'Asia/Kuala_Lumpur','{}')`)
      await tx.execute(sql`insert into booking_stages(id,booking_id,position,kind,amount,due_date) values
        (${root},${root},1,'deposit',500,current_date+5),(${root + '-f'},${root},3,'final',500,current_date+10)`)
    })
    try {
      const payment = await recordBookingPayment(
        form({
          bookingId: root,
          amount: 500,
          paidOn: day,
          expectedRevision: 0,
          operationKey: randomUUID(),
          receivingAccount: 'Test',
          bankId: root,
        }),
      )
      assert.equal(payment.status, 'saved')
      const a = await review(edit(payment.paymentId, root, 450))
      const b = await review(edit(payment.paymentId, root, 400))
      // Synchronize after BEGIN, before any application locks. Both candidate
      // previews are double-submitted so the winner need not be predetermined.
      const backends = new Set()
      const gate = Promise.withResolvers()
      const timer = setTimeout(() => gate.reject(Error('Missing concurrent participant')), 5000)
      database = {
        transaction: (run) =>
          db.transaction(async (tx) => {
            const {
              rows: [{ pid }],
            } = await tx.execute(sql`select pg_backend_pid() as pid`)
            backends.add(pid)
            if (backends.size === 4) gate.resolve()
            await gate.promise
            return run(tx)
          }),
      }
      let results
      try {
        results = await Promise.all([a, a, b, b].map((request) => saveCorrection(form(request))))
      } finally {
        clearTimeout(timer)
        database = db
      }
      assert.equal(backends.size, 4)
      const saved = results.filter((r) => r.status === 'saved')
      assert.equal(saved.length, 2, JSON.stringify(results))
      assert.deepEqual(saved[0], saved[1])
      assert.deepEqual(
        results.filter((r) => r.status === 'error').map((r) => r.messageKey),
        ['stale', 'stale'],
      )
      const winner = results[0].status === 'saved' ? a : b
      assert.equal(saved[0].correctionId, 'payment-correction:' + winner.operationKey)
      assert.equal(saved[0].receiptIds.length, 1)
      const effective = await readPaymentBooks({ bookingIds: [root] })
      assert.deepEqual(
        effective.payments.map((p) => p.id),
        saved[0].receiptIds,
      )
      assert.equal(effective.summaries.get(root).revision, 2)
      assert.equal(effective.summaries.get(root).netReceivedMinor, winner.amount * 100)
      const counts = await pool.query(
        `select
        (select count(*)::int from audit_log where actor_user_id=$1 and action='payment_corrected') as corrections,
        (select count(*)::int from audit_log where actor_user_id=$1 and action='cash_retired') as retired,
        (select count(*)::int from payments where booking_id=$1) as payments`,
        [root],
      )
      assert.deepEqual(counts.rows, [{ corrections: 1, retired: 1, payments: 2 }])
      t.diagnostic(
        'Original ' +
          payment.paymentId +
          ' winner ' +
          saved[0].correctionId +
          ' replacement ' +
          saved[0].receiptIds[0],
      )
    } finally {
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`delete from payment_allocations where payment_id in (select id from payments where booking_id=${root})`,
        )
        await tx.execute(sql`delete from payments where booking_id=${root}`)
        await tx.execute(sql`delete from payment_claims where booking_id=${root}`)
        await tx.execute(sql`delete from booking_stages where booking_id=${root}`)
        await tx.execute(sql`delete from bookings where id=${root}`)
        await tx.execute(sql`delete from trips where id=${root}`)
        await tx.execute(sql`delete from audit_log where actor_user_id=${root}`)
        await tx.execute(sql`delete from customers where id=${root}`)
        await tx.execute(sql`delete from users where id=${root}`)
      })
    }
  } finally {
    if (owner === undefined) delete process.env.OKIM_REGISTRATION_OWNER_USER_ID
    else process.env.OKIM_REGISTRATION_OWNER_USER_ID = owner
    await pool.end()
  }
})

scenario(
  'an equal credit introduced between preview and save requires a new review and explicit confirmation',
  async ({ pay, amy, ben, query, book }) => {
    const source = await pay(),
      input = edit(source, amy)
    const old = await review(input)
    const other = await pay(ben, 450)
    assert.equal((await saveCorrection(form(old))).messageKey, 'stale')
    assert.equal((await saveCorrection(form({ ...old, confirmDistinct: 'on' }))).messageKey, 'stale')
    const preview = await previewCorrection(form(input))
    assert.equal(preview.status, 'preview')
    assert.deepEqual(
      preview.impact.matches.map(({ flow, receiptId }) => [flow, receiptId]),
      [['overseas', other]],
    )
    const reviewed = { ...input, previewToken: preview.previewToken }
    assert.equal((await saveCorrection(form(reviewed))).messageKey, 'possible_duplicate')
    assert.equal((await book()).summaries.get(amy).netReceivedMinor, 50000)
    const confirmed = { ...reviewed, confirmDistinct: 'on' }
    const result = await save(confirmed)
    assert.deepEqual(await save(confirmed), result)
    assert.equal((await saveCorrection(form(reviewed))).messageKey, 'key_reused')
    const { summaries } = await book()
    assert.deepEqual(
      [amy, ben].map((id) => summaries.get(id).netReceivedMinor),
      [45000, 45000],
    )
    const [{ meta }] = await query('select meta from audit_log where id=$1', result.correctionId)
    assert.equal(meta.confirmDistinct, true)
    assert.equal(meta.impact.matches[0].receiptId, other)
    assert.notEqual(meta.impact.matches[0].evidenceKey, meta.impact.receipts[0].evidence)
  },
)

scenario(
  'correcting to the same amount as a legacy overseas receipt requires linking that receipt first',
  async ({ pay, amy, ben, unlink, book }) => {
    const source = await pay(),
      other = await pay(ben, 450)
    await unlink(other)
    const blocked = await previewCorrection(form({ ...edit(source, amy), confirmDistinct: 'on' }))
    assert.deepEqual(blocked, { status: 'error', messageKey: 'legacy_match', flow: 'overseas', receiptId: other })
    assert.equal((await book()).summaries.get(amy).netReceivedMinor, 50000)
  },
)

scenario(
  'changing only the bank day detects a legacy Tioman match, then signs the linked receipt',
  async ({ pay, amy, root, query, unlink, book }) => {
    const { recordTiomanPayment } = require('../../src/lib/tioman-payment-actions.ts')
    const { linkPaymentEvidence } = require('../../src/lib/payment-actions.ts')
    const source = await pay(),
      paidOn = '2025-01-02',
      input = edit(source, amy, 500, paidOn)
    const old = await review(input)
    await query(
      `insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,
      instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at)
      select $1,'fun_dive',id,'Shop',current_date+40,current_date+41,2,$2,now(),$2,now() from tioman_instructors where is_iris`,
      root,
      actor,
    )
    await query(
      `insert into tioman_parties(id,activity_id,intake_channel,organiser_name,organiser_phone,hold_status,shop_hold_granted,hold_deadline)
      values ($1,$1,'walk_in','Test','Phone','held',true,current_date+30)`,
      root,
    )
    await query(
      `insert into tioman_participants(id,activity_id,party_id,name,price_minor,deposit_minor)
      values ($1,$1,$1,'Diver',100000,50000)`,
      root,
    )
    const island = await recordTiomanPayment(
      form({
        activityId: root,
        total: 500,
        bankDate: paidOn,
        mutationKey: randomUUID(),
        expectedVersion: 1,
        payerName: 'Sponsor',
        payerPhone: '555',
        reference: 'Public',
        receivingAccount: 'Test',
        bankId: randomUUID(),
        allocations: JSON.stringify([{ participantId: root, amount: '500' }]),
      }),
    )
    assert.equal(island.status, 'saved')
    await unlink(island.transactionId)
    const target = { flow: 'tioman', receiptId: island.receiptId }
    assert.deepEqual(await saveCorrection(form(old)), { status: 'error', messageKey: 'legacy_match', ...target })
    assert.equal(
      (await linkPaymentEvidence(form({ ...target, receivingAccount: 'Test', bankId: randomUUID() }))).status,
      'linked',
    )
    const preview = await previewCorrection(form(input))
    assert.equal(preview.status, 'preview')
    assert.deepEqual(
      preview.impact.matches.map(({ flow, receiptId }) => ({ flow, receiptId })),
      [target],
    )
    const request = { ...input, previewToken: preview.previewToken }
    assert.equal((await saveCorrection(form(request))).messageKey, 'possible_duplicate')
    await save({ ...request, confirmDistinct: 'on' })
    assert.equal((await book()).payments[0].receiptSnapshot.paidOn, paidOn)
  },
)
