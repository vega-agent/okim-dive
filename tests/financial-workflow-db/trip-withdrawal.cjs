const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { getURLFromRedirectError } = require('next/dist/client/components/redirect')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')

function form(fields) {
  const result = new FormData()
  for (const [key, value] of Object.entries(fields)) result.set(key, value)
  return result
}

test('whole-trip withdrawal keeps history and rejects stale public requests', async t => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const id = 'withdraw-' + randomUUID()
  const email = id + '@example.com'
  const actor = { id, role: 'instructor' }
  const query = (sql, ...args) => client.query(sql, [id, ...args])
  const rollback = Error('Rollback trip fixture')
  t.diagnostic('Trip, instructor, member, booking and payment fixture ' + id)
  try {
    await assert.rejects(drizzle(client, { schema }).transaction(async tx => {
      for (const [name, exports] of [
        ['@/db', { db: tx, transactionDb: tx }],
        ['@/auth', { auth: async () => ({ user: actor }) }],
        ['next/cache', { revalidatePath() {} }],
      ]) {
        const path = require.resolve(name)
        assert.equal(require.cache[path], undefined)
        require.cache[path] = { id: path, filename: path, loaded: true, exports }
      }
      process.env.AUTH_SECRET = randomUUID()
      const { completeTrip, registerInterest } = require('../../src/lib/seamless-actions.ts')
      const { cancelTrip } = require('../../src/lib/trip-actions.ts')
      const { cancelBooking } = require('../../src/lib/payment-actions.ts')
      const { completeBooking } = require('../../src/lib/portal-actions.ts')
      const { reserveTripBooking } = require('../../src/lib/booking-reservation.ts')
      const { submitInquiry } = require('../../src/lib/contact-action.ts')
      const { enterCheckoutInvitation } = require('../../src/lib/registration-actions.ts')
      const { invitationPath, issueInvitation } = require('../../src/lib/registration-invitations.ts')
      const { prepareVerification, redeemVerification } = require('../../src/lib/registration-verification.ts')
      const { readPublishedTripOffers } = require('../../src/lib/trip-offer.ts')
      const complete = () => completeTrip(form({ tripId: id }))
      const cancel = (expectedBookings = JSON.stringify([[id, 0]])) => cancelTrip(form({
        tripId: id, expectedBookings, confirm: 'on', reason: 'Weather',
      }))
      const state = async () => (await query('select status,published from trips where id=$1')).rows[0]
      const visible = async () => (await readPublishedTripOffers(id, tx)).length === 1
      const scenario = (title, fn) => t.test(title, async () => {
        await client.query('savepoint scenario')
        try { await fn() } finally { await client.query('rollback to savepoint scenario') }
      })

      await query(`insert into users(id,email,"emailVerified",role) values ($1,$2,now(),'instructor')`, email)
      await query('insert into customers(id,user_id,email,name) values ($1,$1,$2,$1)', email)
      await query(`insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,travel_start,travel_end)
        values ($1,$1,'Sunlit Reef','阳光礁',true,'departed',100,100,current_date-4,current_date-1)`)
      await query(`insert into bookings(id,customer_id,product_id,currency,original_price_amount,departure_timezone,status,declarations)
        values ($1,$1,$1,'MYR',100,'Asia/Kuala_Lumpur','confirmed','{}')`)
      await query(`insert into booking_stages(id,booking_id,position,kind,amount,due_date)
        values ($1,$1,1,'deposit',100,current_date-10),($2,$1,3,'final',0,null)`, id+'-final')
      await scenario('unpaid balance, stale cancellation or missing authority leave the departure public', async () => {
        await assert.rejects(complete(), /fully paid/)
        assert.equal((await cancel('[]')).status, 'stale')
        actor.role = 'customer'
        try {
          await assert.rejects(complete(), /Forbidden/)
          await assert.rejects(cancel(), /Forbidden/)
        } finally { actor.role = 'instructor' }
        assert.equal(await visible(), true)
      })

      await query(`insert into payments(id,booking_id,kind,currency,amount,rm_rate,verified_at)
        values ($1,$1,'deposit','MYR',100,1,now())`)
      await query('insert into payment_allocations(payment_id,stage_id,amount) values ($1,$1,100)')
      await scenario('unresolved date changes block closure even after settlement', async () => {
        await query(`insert into audit_log(id,action,entity,entity_id,meta)
          values ($1,'trip_dates_changed','trip',$1,$2)`, { bookingIds: [id] })
        await assert.rejects(complete(), /date decisions/)
        assert.equal(await visible(), true)
      })
      await scenario('one diver leaving keeps the departure visible', async () => {
        const result = await cancelBooking(form({ bookingId: id, reason: 'Plans', cancellationKind: 'diver_withdrawal' }))
        assert.equal(result.status, 'saved')
        assert.equal(await visible(), true)
      })
      await scenario('one diver completing keeps the departure visible and their points survive closure', async () => {
        await client.query(`insert into settings(key,value) values ('points_rules',$1)
          on conflict (key) do update set value=excluded.value`, [{ earnRmPerPoint: 2.5, expiryMonths: 12 }])
        await completeBooking(form({ bookingId: id, participated: 'on' }))
        assert.equal(await visible(), true)
        const ledger = async () => (await query('select id, points from points_ledger where booking_id=$1')).rows
        const award = await ledger()
        assert.equal(award.length, 1)
        assert.ok(award[0].points > 0)
        await complete()
        assert.deepEqual(await ledger(), award)
        assert.equal(await visible(), false)
      })
      await scenario('cancellation cannot overwrite completed attendance or trigger refunds', async () => {
        await complete()
        assert.equal((await cancel()).status, 'stale')
        assert.equal((await state()).status, 'completed')
        assert.deepEqual((await query('select status,cancellation_kind from bookings where id=$1')).rows,
          [{ status: 'confirmed', cancellation_kind: null }])
      })
      for (const status of ['completed','cancelled']) {
        await scenario(status + ' clears publication atomically and replays once', async () => {
          const close = status === 'completed' ? complete : cancel
          await close()
          await close()
          assert.deepEqual(await state(), { status, published: false })
          assert.equal((await query("select id from audit_log where entity='trip' and entity_id=$1 and action=$2", 'trip_'+status)).rowCount, 1)
          if (status === 'cancelled') {
            await assert.rejects(complete(), /cannot be closed/)
            const booking = await query('select status,refund_entitlement_amount from bookings where id=$1')
            assert.deepEqual(booking.rows, [{ status:'cancelled', refund_entitlement_amount:'100.00' }])
          }
        })
        const legacy = () => query('update trips set status=$2 where id=$1', status)
        await scenario(status + ' legacy row rejects new enquiries, waitlist and reservations', async () => {
          await legacy()
          const data = form({ name: 'May Lee', email, message: 'Dates', consent: 'on', tripId: id, interest: 'trip:'+id })
          assert.deepEqual(await submitInquiry(data), { status: 'withdrawn' })
          await assert.rejects(registerInterest(data), error => getURLFromRedirectError(error) === '/trips?interest=error')
          const result = await reserveTripBooking(tx, {
            guestEmail: email, userId: null, customerId: null, slug: id, operationKey: randomUUID(),
            refundVersionId: id, termsVersionId: id, privacyVersionId: id, privacyAccepted: true,
            declarations: { locale:'en', dob:'1991-01-01', emergencyPhone:'+60121234567' },
          })
          assert.equal(result.status, 'trip_unavailable')
          assert.equal((await query('select id from inquiries where trip_id=$1')).rowCount, 0)
          assert.equal((await query('select id from bookings where product_id=$1')).rowCount, 1)
        })
        await scenario(status + ' removes checkout from new invitation links', async () => {
          const path = invitationPath(randomUUID())
          const enter = () => enterCheckoutInvitation('', form({ link: process.env.AUTH_URL + path, slug: id }))
          await assert.rejects(enter(), error => getURLFromRedirectError(error) === path + '?trip=' + id)
          await legacy()
          await assert.rejects(enter(), error => getURLFromRedirectError(error) === path)
        })
        await scenario(status + ' while a verification is pending returns the new member to My Okim', async () => {
          const invitation = await issueInvitation(tx, id, randomUUID(), null, 1)
          t.diagnostic('Rollback invitation ' + invitation)
          const pending = await prepareVerification(tx, invitation, 'guest-'+email, 'May Lee', 'en', '/book/'+id)
          assert.equal(pending.status, 'ready')
          await legacy()
          const result = await redeemVerification(tx, pending.proof, null)
          assert.equal(result.status, 'verified')
          assert.equal(result.destination, '/myokim?registration=trip-unavailable')
        })
      }
      throw rollback
    }), error => error === rollback)
  } finally {
    client.release()
    await pool.end()
  }
})
