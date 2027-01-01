// Run with tsx --test. Every fixture rolls back on the attested local connection.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq } = require('drizzle-orm')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')
const { awardExpiry } = require('../../src/lib/points-validity.ts')
const { claimGuestPoints } = require('../../src/lib/overseas-guest-claims.ts')
const { reserveInvitationSend } = require('../../src/lib/invitation-send-budget.ts')

for (const [label, offset, expected] of [
  ['already verified member', -86400_000 * 60, true],
  ['verified at the inclusive deadline, reconciled later', 0, true],
  ['verified one millisecond too late', 1, false],
]) test(label, async () => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const db = drizzle(client, {schema})
    const id = randomUUID()
    const email = id+'@example.com'
    const completed = new Date('2024-01-30T16:05:00.000Z') // Jan 31, 00:05 in Malaysia.
    const deadline = awardExpiry(completed,1)
    assert.equal(deadline.toISOString(), '2024-02-28T16:05:00.000Z')
    const verified = new Date(deadline.getTime()+offset)
    await client.query('insert into users(id,email,"emailVerified") values($1,$2,$3)',[id,email,verified.toISOString()])
    await client.query("insert into customers(id,user_id,email,name) values($1,$1,$2,'')",[id,email])
    await client.query(`insert into bookings(id,guest_email,product_id,currency,original_price_amount,departure_timezone,status,completed_at,declarations)
      values($1,$2,$1,'MYR',100,'Asia/Kuala_Lumpur','completed',$3,'{}')`,[id,email,completed.toISOString()])
    await client.query(`insert into overseas_guest_claims(booking_id,deadline,expires_at,points,rm_amount,rule_snapshot)
      values($1,$2,$3,100,100,$4)`,[id,deadline.toISOString(),awardExpiry(completed,12).toISOString(),
        {awardVersion:'completion-v1',allocations:[{paymentId:id,points:100,cashCents:10000,refundedCents:0}]}])
    await client.query(`insert into payments(id,booking_id,kind,currency,amount,verified_at,receipt_no) values
      ($1,$1,'full','MYR',100,$2,$1)`,[id,completed.toISOString()])
    await client.query(`insert into payments(id,booking_id,source_payment_id,kind,currency,amount,verified_at,receipt_no) values
      ($2,$1,$1,'refund','MYR',30,$3,$2)`,[id,'ref-'+id,deadline.toISOString()])
    // Old pending claims need an instructor confirmation before any sign-in can link them.
    assert.equal(await claimGuestPoints(db,email,id),false)
    await client.query("insert into audit_log(id,actor_user_id,action,entity,entity_id,meta) values($1,$1,'guest_email_confirmed','booking',$1,$2)",[id,{after:email,stage:'completion'}])
    assert.equal(await claimGuestPoints(db,email,randomUUID()),false)
    assert.equal(await claimGuestPoints(db,email,id),expected)
    assert.equal(await claimGuestPoints(db,email,id),false)
    assert.deepEqual((await db.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.bookingId,id))).map(r=>r.points).sort((a,b)=>a-b),
      expected ? [-30,100] : [])
    assert.equal((await client.query('select customer_id from bookings where id=$1',[id])).rows[0].customer_id,expected ? id : null)
    assert.equal((await client.query('select 1 from payments where booking_id=$1',[id])).rowCount,2)
  } finally {
    await client.query('ROLLBACK')
    client.release()
    await pool.end()
  }
})

test('invitation reminder and verification share limits while allowing immediate first verification', async () => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const db = drizzle(client,{schema})
    const email = randomUUID()+'@example.com'
    assert.equal(await reserveInvitationSend(db,email,'invite'),'reserved')
    assert.equal(await reserveInvitationSend(db,email,'verify'),'reserved')
    assert.equal(await reserveInvitationSend(db,email,'verify'),'cooldown')
    for(let i=0;i<28;i++) assert.equal(await reserveInvitationSend(db,randomUUID()+'@example.com','verify'),'reserved')
    assert.equal(await reserveInvitationSend(db,randomUUID()+'@example.com','verify'),'rate_limited')
  } finally {
    await client.query('ROLLBACK')
    client.release()
    await pool.end()
  }
})

test('individual overseas completion uses one earning rule', async t => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const db = drizzle(client,{schema})
  const id = randomUUID()
  t.diagnostic('Fixture root '+id)
  const email = id+'@example.com'
  const oldAddress = process.env.IRIS_DOCUMENT_EMAIL
  process.env.IRIS_DOCUMENT_EMAIL = 'iris-fixture@example.com'
  try {
    const rollback = Error('Rollback completed guest fixture')
    await assert.rejects(db.transaction(async tx => {
      for (const [name, exports] of [
        ['@/db',{db:tx,transactionDb:tx}],
        ['@/auth',{auth:async()=>({user:{id,role:'instructor'}})}],
        ['next/cache',{revalidatePath(){}}],
      ]) {
        const path = require.resolve(name)
        require.cache[path] = {id:path,filename:path,loaded:true,exports}
      }
      const {completeBooking} = require('../../src/lib/portal-actions.ts')
      async function account(customerId) {
        const email = customerId+'@example.com'
        await client.query(`insert into users(id,email,"emailVerified") values($1,$2,now() at time zone 'UTC')`,[customerId,email])
        await client.query("insert into customers(id,user_id,email,name) values($1,$1,$2,$1)",[customerId,email])
      }
      await account(id)
      await client.query(`insert into trips(id,slug,title_en,title_zh,status,currency,price_amount,deposit_value,travel_start,travel_end)
        values($1,$1,'Penang departure','槟城行程','open','SGD',5,5,current_date-5,current_date-1)`,[id])
      async function paidBooking(bookingId,guestEmail,customerId=null) {
        await client.query(`insert into bookings(id,guest_email,customer_id,product_id,currency,original_price_amount,departure_timezone,status,declarations)
          values($1,$2,$3,$4,'SGD',5,'Asia/Kuala_Lumpur','confirmed','{"name":"Fixture diver"}')`,[bookingId,guestEmail,customerId,id])
        await client.query("insert into invoices(id,booking_id,number) values($1,$1,$1)",[bookingId])
        await client.query(`insert into booking_stages(id,booking_id,position,kind,amount,due_date)
          values($1,$1,1,'deposit',5,current_date-10),($2,$1,3,'final',0,null)`,[bookingId,bookingId+'-f'])
        // SGD 4.05 less a SGD 1 refund, plus SGD 1.95 at RM 3.20 = RM 9.76 + RM 6.24.
        await client.query(`insert into payments(id,booking_id,kind,currency,amount,rm_rate,verified_at,source_payment_id) values
          ($1,$1,'deposit','SGD',4.05,3.2,now()-interval '2 days',null),
          ($2,$1,'refund','SGD',1,3.2,now()-interval '1 day',$1),
          ($3,$1,'deposit','SGD',1.95,3.2,now(),null)`,[bookingId,bookingId+'-refund',bookingId+'-balance'])
        await client.query(`insert into payment_allocations(payment_id,stage_id,amount)
          select id,booking_id,amount from payments where booking_id=$1`,[bookingId])
      }
      async function complete(bookingId,address,confirmed=true) {
        const form = new FormData()
        form.set('bookingId',bookingId)
        form.set('participated','on')
        if (address) {
          form.set('expectedGuestEmail',address)
          form.set('guestEmail',address)
          if (confirmed) form.set('confirmedGuestEmail',address)
        }
        await completeBooking(form)
      }
      const rows = async (query,bookingId) => (await client.query(query,[bookingId])).rows
      const claims = bookingId => rows('select * from overseas_guest_claims where booking_id=$1',bookingId)
      const ledger = bookingId => rows(`select customer_id, points, rm_amount, rule_snapshot, expires_at at time zone 'UTC' as expiry
        from points_ledger where booking_id=$1`,bookingId)
      const completed = async bookingId => (await rows(`select completed_at at time zone 'UTC' as at from bookings where id=$1`,bookingId))[0].at
      const mail = bookingId => rows('select kind,status,attempt from overseas_guest_mail where booking_id=$1 order by kind',bookingId)
      const invoice = {kind:'invoice',status:'suppressed',attempt:1}
      assert.deepEqual((await client.query("select key from settings where key in ('overseas_guest_rewards','points_rules')")).rows,[])

      async function scenario(title,run) {
        await t.test(title,async () => {
          await client.query('SAVEPOINT scenario')
          try { await run() }
          finally { await client.query('ROLLBACK TO SAVEPOINT scenario') }
        })
      }
      for (const {title,key,rate,months,first,last,verified} of [
        {title:'defaults without a guest switch',key:'defaults',rate:1,months:12,first:9,last:6,verified:true},
        {title:'custom rules despite a future guest switch',key:'custom',rate:2.5,months:7,first:3,last:2,verified:false},
      ]) await scenario(title,async () => {
        if (key === 'custom') await client.query(`insert into settings(key,value) values
          ('overseas_guest_rewards','{"activeFrom":"2099-01-01T00:00:00Z"}'),('points_rules',$1)`,[{earnRmPerPoint:rate,expiryMonths:months}])
        const guest = id+'-'+key
        const member = guest+'-member'
        const address = guest+'@example.com'
        await account(member)
        if (verified) await account(guest)
        await paidBooking(member,null,member)
        await paidBooking(guest,address)
        await complete(member)
        await complete(member)
        await assert.rejects(complete(guest,address,false),/Confirm the current guest email/)
        assert.deepEqual(await mail(guest),[])
        await complete(guest,address)
        const original = await claims(guest)
        await complete(guest,address)
        assert.deepEqual(await claims(guest),original)
        const expected = bookingId => ({
          awardVersion:'completion-v1',earnRmPerPoint:rate,expiryMonths:months,rounding:'floor_per_payment',
          allocations:[
            {paymentId:bookingId,cashCents:305,refundedCents:100,rateSnapshot:'3.2000',rmAmount:'9.76',points:first},
            {paymentId:bookingId+'-balance',cashCents:195,refundedCents:0,rateSnapshot:'3.2000',rmAmount:'6.24',points:last},
          ],
        })
        function checkAward(bookingId,awards) {
          assert.equal(awards.length,1,bookingId+' earns once')
          assert.equal(awards[0].points,first+last)
          assert.equal(Number(awards[0].rm_amount),16)
          assert.deepEqual(awards[0].rule_snapshot,expected(bookingId))
        }
        const memberAward = await ledger(member)
        checkAward(member,memberAward)
        assert.deepEqual(memberAward[0].expiry,awardExpiry(await completed(member),months))
        checkAward(guest,original)
        const completedAt = await completed(guest)
        assert.deepEqual(original[0].deadline,awardExpiry(completedAt,1))
        assert.deepEqual(original[0].expires_at,awardExpiry(completedAt,months))
        if (verified) {
          assert.deepEqual(await mail(guest),[invoice])
        } else {
          assert.deepEqual(await ledger(guest),[])
          assert.deepEqual(await mail(guest),[{kind:'invitation',status:'suppressed',attempt:1},invoice])
          await client.query(`update settings set value='{"earnRmPerPoint":20,"expiryMonths":2}' where key='points_rules'`)
          await account(guest)
          assert.equal(await claimGuestPoints(tx,address,guest),true)
        }
        assert.equal(await claimGuestPoints(tx,address,guest),false)
        const issued = await ledger(guest)
        checkAward(guest,issued)
        assert.equal(issued[0].customer_id,guest)
        assert.deepEqual(issued[0].expiry,original[0].expires_at)
        assert.deepEqual(await claims(guest),original)
      })

      await scenario('zero points still queue the invoice without a claim or an invitation',async () => {
        await client.query(`insert into settings(key,value) values('points_rules','{"earnRmPerPoint":20}')`)
        const zero = id+'-zero'
        await paidBooking(zero,email)
        await complete(zero,email)
        assert.deepEqual(await claims(zero),[])
        assert.deepEqual(await ledger(zero),[])
        assert.deepEqual(await mail(zero),[invoice])
      })
      await scenario('replaying a historical guest completion cannot backfill a claim',async () => {
        const past = id+'-past'
        await paidBooking(past,email)
        await client.query(`update bookings set status='completed',completed_at='2025-01-01' where id=$1`,[past])
        await complete(past,email)
        assert.deepEqual(await claims(past),[])
        assert.deepEqual(await ledger(past),[])
        assert.deepEqual(await mail(past),[])
      })
      throw rollback
    }), error => error === rollback)
    assert.equal((await client.query('select 1 from trips where id=$1',[id])).rowCount,0)
  } finally {
    if (oldAddress === undefined) delete process.env.IRIS_DOCUMENT_EMAIL
    else process.env.IRIS_DOCUMENT_EMAIL = oldAddress
    client.release()
    await pool.end()
  }
})
