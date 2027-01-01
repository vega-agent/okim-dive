// Run with TIOMAN_REHEARSAL=migrated only. Each history lives inside a rollback.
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
const { retireCash, currentCash } = require('../../src/lib/payment-history.ts')
const { recordBookingPayment } = require('../../src/lib/payment-actions.ts')
const { recordTiomanPayment } = require('../../src/lib/tioman-payment-actions.ts')
const { correctGuestEmail, redeemPoints } = require('../../src/lib/portal-actions.ts')
const { readReceipt } = require('../../src/lib/payment-documents.ts')
const { readPaymentBooks } = require('../../src/lib/payment-queries.ts')
const { readTiomanReceipt, listTiomanDocuments } = require('../../src/lib/tioman-documents.ts')
const { readTiomanPortal } = require('../../src/lib/tioman-portal-data.ts')
const { readTiomanAccount } = require('../../src/lib/tioman-finance.ts')
const { verifyTiomanStartPayment } = require('../../src/lib/tioman-visits.ts')
const { postTiomanRefund } = require('../../src/lib/tioman-refunds.ts')
const { readTiomanCompletion } = require('../../src/lib/tioman-completion-facts.ts')
const { deliverTiomanDocument } = require('../../src/lib/tioman-document-mail.ts')
const { deliverGuestMail, guestMailRevision } = require('../../src/lib/overseas-guest-mail.ts')
const { retiredKey, findCredit, evidenceForCash } = require('../../src/lib/payment-evidence.ts')
function form(values) {
  const f = new FormData()
  for (const [k, v] of Object.entries(values)) f.set(k, String(v))
  return f
}
async function fixture(t, flow, exercise, { move = false, payer = false, marker = true } = {}) {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const root = 'history-' + randomUUID()
  actor = root + '-iris'
  const iris = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  const mailbox = process.env.IRIS_DOCUMENT_EMAIL
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  process.env.IRIS_DOCUMENT_EMAIL = actor + '@example.com'
  const rollback = Error('rollback')
  const query = async (sql, ...args) => (await client.query(sql, args)).rows
  t.diagnostic('Fixture ' + root)
  try {
    await assert.rejects(
      drizzle(client).transaction(async (tx) => {
        database = tx
        const amy = { id: root, customerId: root },
          ben = { id: root + '-b', customerId: root + '-b' }
        for (const id of [actor, amy.id, ben.id]) {
          await query(`insert into users(id,email,"emailVerified") values($1,$1||'@example.com',now())`, id)
          await query(`insert into customers(id,user_id,name,email) values($1,$1,$1,$1||'@example.com')`, id)
        }
        const overseas = flow === 'overseas'
        if (overseas) {
          await query(
            `insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,travel_start,travel_end)
          values ($1,$1,'Trip','行程','open',1000,500,current_date+20,current_date+25)`,
            root,
          )
          for (const id of [amy.id, ben.id]) {
            await query(
              `insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
            values ($1,$2,$1||'@example.com','awaiting_deposit','MYR',1000,'Asia/Kuala_Lumpur',$3)`,
              id,
              root,
              { name: 'Guest', locale: 'en' },
            )
            await query(
              `insert into booking_stages(id,booking_id,position,kind,amount,due_date) values
            ($1,$1,1,'deposit',500,current_date+5),($1||'-f',$1,3,'final',500,current_date+10)`,
              id,
            )
          }
        } else {
          await query(
            `insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,
          instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at)
          select $1,'fun_dive',id,'Shop',current_date+60,current_date+61,2,$2,now(),$2,now() from tioman_instructors where is_iris`,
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
        }
        const post = overseas ? recordBookingPayment : recordTiomanPayment
        const old = form(
          overseas
            ? {
                bookingId: root,
                amount: 100,
                paidOn: '2025-01-01',
                expectedRevision: 0,
                operationKey: randomUUID(),
              }
            : {
                activityId: root,
                total: 100,
                bankDate: '2025-01-01',
                expectedVersion: 1,
                mutationKey: randomUUID(),
                payerName: 'Amy',
                payerPhone: '555',
                payerEmail: payer ? root + '@example.com' : '',
                reference: 'Public',
                allocations: JSON.stringify([{ participantId: root, amount: '100' }]),
              },
        )
        old.set('bankId', 'BANK-1')
        old.set('receivingAccount', 'MAIN')
        const first = await post(old)
        assert.equal(first.status, 'saved')
        const cashId = first.paymentId ?? first.transactionId
        const receiptId = first.paymentId ?? first.receiptId
        const replacementId = 'replacement-' + root
        const replacementReceipt = overseas ? replacementId : 'tioman-' + randomUUID()
        if (overseas) {
          await query(
            `insert into payments(id,booking_id,kind,amount,currency,verified_at,receipt_no,rm_rate,rm_amount,receipt_snapshot)
          select $1,$2,'deposit',90,'MYR',verified_at,$1,1,90,$3 from payments where id=$4`,
            replacementId,
            move ? ben.id : root,
            {
              schemaVersion: 1,
              bookingId: move ? ben.id : root,
              kind: 'received',
              currency: 'MYR',
              amountMinor: 9000,
              grossReceivedMinor: 9000,
              refundedMinor: 0,
              netReceivedMinor: 9000,
              outstandingMinor: 91000,
              paidOn: '2025-01-02',
              recordedAt: '2025-01-03T12:00:00Z',
              allocations: [{ kind: 'deposit', position: 1, amountMinor: 9000 }],
            },
            cashId,
          )
          await query(
            'insert into payment_allocations(payment_id,stage_id,amount) values($1,$2,90)',
            replacementId,
            move ? ben.id : root,
          )
          if (move)
            await query('update bookings set customer_id=id,guest_email=null where product_id=$1', root)
        } else {
          await query(
            `insert into tioman_transfers(id,activity_id,mutation_key,fingerprint,actor_id,payer_name,payer_phone,payer_user_id,bank_date,reference,total_minor,version)
          values($1,$2,$1,'test',$3,'Amy','555',$4,'2025-01-02','Replacement',9000,3)`,
            replacementId,
            root,
            actor,
            payer ? root : null,
          )
          await query(
            'insert into tioman_allocations(id,transfer_id,participant_id,activity_id,amount_minor) values($1,$1,$2,$2,9000)',
            replacementId,
            root,
          )
          await query(
            'insert into tioman_receipts(id,transfer_id,snapshot) values($1,$2,$3)',
            replacementReceipt,
            replacementId,
            { currency: 'MYR', rateToMyr: '1', lines: [{ name: 'Diver', amountMinor: 9000 }] },
          )
          await query('set constraints all immediate')
        }
        const mailId = overseas ? 'receipt:' + cashId : receiptId
        const table = overseas ? 'overseas_guest_mail' : 'tioman_document_mail'
        const setStatus = (status) =>
          query('update ' + table + ' set status=$2,attempted_at=null' + (overseas ? '' : ',first_attempt_at=null') +
            ' where id=$1', mailId, status)
        const mail = async () =>
          (await query('select status,body,attempted_at from ' + table + ' where id=$1', mailId))[0]
        if (!payer) {
          assert.equal((await mail()).status, 'suppressed')
          await setStatus(overseas ? 'not_sent' : 'failed')
        }
        const retryVersion = overseas
          ? (await tx.select({revision:guestMailRevision}).from(require('../../src/db/schema.ts').overseasGuestMail))[0]?.revision
          : mailId + ':not_sent:0'
        const correctionId = 'fix-' + root
        t.diagnostic(JSON.stringify({ cashId, receiptId, replacementId, replacementReceipt }))
        if (marker)
          await query(
            `insert into audit_log(id,action,entity,entity_id,actor_user_id,meta)
        values ($1,'cash_retired','payment',$2,$3,$4)`,
            retiredKey(flow, cashId),
            cashId,
            actor,
            { replacementId, correctionId },
          )
        await exercise({
          retryVersion, root,
          tx,
          query,
          amy,
          ben,
          mailId,
          mail,
          setStatus,
          receiptId,
          replacementReceipt,
          replay: () => post(old),
          retirement: { cashId, replacementId, correctionId, actorUserId: actor, flow },
        })
        throw rollback
      }),
      (e) => {
        if (e !== rollback) throw e
        return true
      },
    )
  } finally {
    client.release()
    await pool.end()
    for (const [key, value] of [
      ['OKIM_REGISTRATION_OWNER_USER_ID', iris],
      ['IRIS_DOCUMENT_EMAIL', mailbox],
    ]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
test('overseas balances and refund sources count only the replacement', (t) =>
  fixture(t, 'overseas', async ({ root, replacementReceipt }) => {
    const book = await readPaymentBooks({ bookingIds: [root] })
    assert.equal(book.summaries.get(root).netReceivedMinor, 9000)
    assert.deepEqual(
      book.payments.map((p) => p.id),
      [replacementReceipt],
    )
    assert.deepEqual([...book.sourceBalances.get(root).keys()], [replacementReceipt])
  }))
test('only the original holder sees a neutral withdrawal and can redeem before a genuine first payment', (t) =>
  fixture(
    t,
    'overseas',
    async ({ tx, amy, ben, receiptId, replacementReceipt, query }) => {
      assert.equal(await readReceipt(tx, ben, receiptId), null)
      assert.equal(await readReceipt(tx, { id: 'stranger', customerId: amy.id }, receiptId), null)
      assert.deepEqual(await readReceipt(tx, amy, receiptId), { withdrawn: true })
      assert.equal(await readReceipt(tx, amy, replacementReceipt), null)
      assert.equal((await readReceipt(tx, ben, replacementReceipt)).amountMinor, 9000)
      await query(
        `insert into points_ledger(id,customer_id,type,points,expires_at) values($1,$1,'manual',100,now()+interval '1 year')`,
        amy.id,
      )
      assert.deepEqual(
        await redeemPoints(
          form({
            bookingId: amy.id,
            points: 20,
            expectedRevision: 1,
            operationKey: randomUUID(),
            expectedDiscountMinor: 100,
          }),
        ),
        { status: 'saved' },
      )
    },
    { move: true },
  ))
test('guest contact edits leave retired forwarding copies untouched', (t) =>
  fixture(t, 'overseas', async ({ root, mail }) => {
    const before = await mail()
    const guestEmail = root + '-new@example.com'
    await correctGuestEmail(
      form({
        bookingId: root,
        expectedGuestEmail: root + '@example.com',
        guestEmail,
        confirmedGuestEmail: guestEmail,
      }),
    )
    assert.deepEqual(await mail(), before)
  }))
test('Tioman panel, account, start-day settlement and direct refund reject retired cash', (t) =>
  fixture(t, 'tioman', async ({ tx, root, query, retirement, replacementReceipt, receiptId }) => {
    assert.equal((await readTiomanAccount(tx, root)).netReceivedMinor, 9000)
    assert.equal(await verifyTiomanStartPayment(tx, root, '2025-01-01', 1), false)
    assert.equal(await verifyTiomanStartPayment(tx, root, '2025-01-02', 9000), true)
    const portal = await readTiomanPortal()
    const diver = portal.activities.find((a) => a.id === root).parties[0].participants[0]
    assert.deepEqual(
      diver.sources.map((s) => s.receiptId),
      [replacementReceipt],
    )
    assert.deepEqual(
      portal.documents.filter((d) => d.id === replacementReceipt).map((d) => d.totalMinor),
      [9000],
    )
    assert.ok(!portal.documentMail.some((m) => m.id === receiptId))
    const [old] = await query('select id from tioman_allocations where transfer_id=$1', retirement.cashId)
    assert.deepEqual(
      await postTiomanRefund(
        tx,
        form({
          activityId: root,
          participantId: root,
          allocationId: old.id,
          expectedVersion: 2,
          bankDate: '2025-01-03',
          amount: 1,
          mutationKey: randomUUID(),
          reason: 'Test',
        }),
        actor,
      ),
      { status: 'invalid', field: 'allocationId' },
    )
  }))
test('the corrected Tioman allocation alone forms the completion award basis', (t) =>
  fixture(t, 'tioman', async ({ tx, root, query, retirement }) => {
    await query(
      `update tioman_participants set price_minor=9000,deposit_minor=4500,attendance_state='completed',completed_by=$2,completed_at=now() where id=$1`,
      root,
      actor,
    )
    await query(
      `insert into tioman_outcomes(id,activity_id,participant_id,actor_id,mutation_key,fingerprint,outcome,version,attendance_confirmed,report_confirmed,visit_delivered,recorded_at)
    values($1,$1,$1,$2,$1,'test','complete',4,true,true,false,now())`,
      root,
      actor,
    )
    const fact = await readTiomanCompletion(tx, root)
    assert.deepEqual(
      fact?.allocations.map((a) => [a.transferId, a.netMinor]),
      [[retirement.replacementId, 9000]],
    )
  }))
test('Tioman payer sees only the current receipt, others cannot resolve the old link', (t) =>
  fixture(
    t,
    'tioman',
    async ({ tx, amy, ben, receiptId, replacementReceipt }) => {
      assert.deepEqual(
        (await listTiomanDocuments(tx, { userId: amy.id })).map((d) => d.id),
        [replacementReceipt],
      )
      assert.equal(await readTiomanReceipt(tx, ben, receiptId), null)
      assert.equal(await readTiomanReceipt(tx, { id: 'stranger' }, receiptId), null)
      assert.equal(await readTiomanReceipt(tx, ben, replacementReceipt), null)
      assert.deepEqual(await readTiomanReceipt(tx, amy, receiptId), { withdrawn: true })
      assert.equal((await readTiomanReceipt(tx, amy, replacementReceipt)).totalMinor, 9000)
    },
    { payer: true },
  ))
for (const flow of ['overseas', 'tioman']) {
  test(flow + ' stale submission and explicit retry cannot claim obsolete mail', (t) =>
    fixture(t, flow, async ({ retryVersion, mailId, mail, replay }) => {
      const before = await mail()
      assert.deepEqual(await replay(), { status: 'already_recorded' })
      await (flow === 'overseas' ? deliverGuestMail : deliverTiomanDocument)(mailId, retryVersion)
      assert.deepEqual(await mail(), before)
    }),
  )
}
for (const flow of ['overseas', 'tioman']) {
  test(flow + ' retirement blocks delivery in flight and preserves prior status and evidence', (t) =>
    fixture(
      t,
      flow,
      async ({ retryVersion, tx, query, setStatus, retirement, mail, mailId }) => {
        const { cashId, replacementId, correctionId } = retirement
        await setStatus('sending')
        await assert.rejects(retireCash(tx, retirement), /delivery in progress/)
        assert.equal(await evidenceForCash(tx, flow, replacementId), null)
        await setStatus('accepted')
        await assert.rejects(retireCash(tx, { ...retirement, actorUserId: 'other' }), /Forbidden/)
        await retireCash(tx, retirement)
        const [event] = await query('select meta from audit_log where id=$1', retiredKey(flow, cashId))
        assert.equal(event.meta.correctionId, correctionId)
        assert.equal(event.meta.replacementId, replacementId)
        assert.equal(event.meta.mailStatus, 'accepted')
        assert.equal((await mail()).status, 'accepted')
        const evidence = await evidenceForCash(tx, flow, replacementId)
        assert.deepEqual(evidence, { receivingAccount: 'MAIN', bankId: 'BANK-1' })
        assert.deepEqual(await findCredit(tx, evidence), { flow, id: replacementId })
        assert.equal(
          (
            await query(
              "select id from audit_log where actor_user_id=$1 and action='bank_credit_identified'",
              actor,
            )
          ).length,
          1,
        )
        await (flow === 'overseas' ? deliverGuestMail : deliverTiomanDocument)(mailId, retryVersion)
        assert.equal((await mail()).status, 'accepted')
      },
      { marker: false },
    ),
  )
}
test('a duplicate keeps the survivor evidence and cannot be retired twice', (t) =>
  fixture(
    t,
    'overseas',
    async ({ tx, retirement }) => {
      const duplicate = {
        ...retirement,
        duplicate: true,
        cashId: retirement.replacementId,
        replacementId: retirement.cashId,
      }
      await assert.rejects(retireCash(tx, { ...retirement, duplicate: true }), /bank entry/)
      await retireCash(tx, duplicate)
      assert.deepEqual(await evidenceForCash(tx, 'overseas', duplicate.replacementId), {
        receivingAccount: 'MAIN',
        bankId: 'BANK-1',
      })
      await assert.rejects(retireCash(tx, duplicate), /current/)
    },
    { marker: false },
  ))
test('replacement generations keep their original position when verification times tie', (t) =>
  fixture(
    t,
    'overseas',
    async ({ root, tx, query, retirement }) => {
      const { cashId, replacementId } = retirement
      for (const id of ['Q-' + root, 'Z-' + root]) {
        await query(
          `insert into payments(id,booking_id,kind,amount,currency,verified_at,receipt_no,receipt_snapshot)
      select $1,booking_id,kind,amount,currency,verified_at,$1,receipt_snapshot from payments where id=$2`,
          id,
          replacementId,
        )
        await query('insert into payment_allocations(payment_id,stage_id,amount) values($1,$2,90)', id, root)
      }
      await retireCash(tx, retirement)
      await retireCash(tx, {
        ...retirement,
        cashId: replacementId,
        replacementId: 'Z-' + root,
        correctionId: 'next-' + root,
      })
      assert.deepEqual(
        (await readPaymentBooks({ bookingIds: [root] })).payments.map((p) => p.id),
        ['Z-' + root, 'Q-' + root],
      )
      assert.equal((await findCredit(tx, await evidenceForCash(tx, 'overseas', cashId))).id, 'Z-' + root)
    },
    { marker: false },
  ))
test('a dangling bank pointer cannot be carried forward as verified evidence', (t) =>
  fixture(
    t,
    'overseas',
    async ({ tx, query, retirement }) => {
      await query("delete from audit_log where actor_user_id=$1 and action='bank_credit_identified'", actor)
      await assert.rejects(retireCash(tx, retirement), /bank entry/)
    },
    { marker: false },
  ))
test('a single-table alias still correlates retirement with its own cash ID', (t) =>
  fixture(t, 'overseas', async ({ tx, root, receiptId, replacementReceipt }) => {
    const { alias } = require('drizzle-orm/pg-core')
    const { eq } = require('drizzle-orm')
    const { payments } = require('../../src/db/schema.ts')
    const p = alias(payments, 'candidate')
    const rows = await tx
      .select({ id: p.id, current: currentCash('overseas', p.id) })
      .from(p)
      .where(eq(p.bookingId, root))
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.current])), {
      [receiptId]: false,
      [replacementReceipt]: true,
    })
  }))

for (const flow of ['overseas', 'tioman']) {
  test(flow + ' · a paused receipt sender retains its claim through retry, replay and provider expiry', (t) =>
    fixture(
      t,
      flow,
      async ({ retryVersion, tx, retirement, mail, mailId, replay }) => {
        const deliver = flow === 'overseas' ? deliverGuestMail : deliverTiomanDocument
        // Pause worker A just after its real claim transaction, before it can dispatch.
        // B sees the same row inside the rollback fixture. Only the clock advances.
        database = {
          transaction: async (run) => {
            const claim = await tx.transaction(run)
            database = tx
            const pending = await mail()
            assert.equal(pending.status, 'sending')
            const assertStillClaimed = async () => {
              const current = await mail()
              assert.equal(current.status, 'sending')
              assert.equal(current.attempted_at.getTime(), pending.attempted_at.getTime())
              assert.equal(current.body, pending.body)
            }
            const RealDate = Date
            try {
              for (const age of [120_000, 25 * 3600_000]) {
                const now = pending.attempted_at.getTime() + age
                globalThis.Date = class extends RealDate {
                  constructor(...args) {
                    super(...(args.length ? args : [now]))
                  }
                  static now() {
                    return now
                  }
                }
                await deliver(mailId, retryVersion)
                await assert.rejects(retireCash(tx, retirement), /delivery in progress/)
                await assertStillClaimed()
                assert.equal((await replay()).status, 'saved')
                await assertStillClaimed()
              }
            } finally {
              globalThis.Date = RealDate
            }
            return claim
          },
        }
        await deliver(mailId, retryVersion)
        assert.equal((await mail()).status, 'suppressed')
        assert.equal((await retireCash(tx, retirement)).mailStatus, 'suppressed')
      },
      { marker: false },
    ),
  )
}
