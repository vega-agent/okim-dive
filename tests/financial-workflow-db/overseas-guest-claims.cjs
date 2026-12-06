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

test('individual completion credits an existing verified guest once and skips pre-activation completions', async () => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const db = drizzle(client,{schema})
  const id = randomUUID()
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
      await client.query('insert into users(id,email,"emailVerified") values($1,$2,now() at time zone \'UTC\')',[id,email])
      await client.query("insert into customers(id,user_id,email,name) values($1,$1,$2,'')",[id,email])
      await client.query(`insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,travel_start,travel_end)
        values($1,$1,'Penang departure','槟城行程','open',100,100,current_date-5,current_date-1)`,[id])
      async function complete(bookingId) {
        const form = new FormData()
        form.set('bookingId',bookingId)
        form.set('participated','on')
        await completeBooking(form)
      }
      for (const active of [false,true]) {
        const bookingId = id + active
        if (active) await client.query("insert into settings(key,value) values ('overseas_guest_rewards',$1)",[{activeFrom:'2020-01-01T00:00:00Z'}])
        await client.query(`insert into bookings(id,guest_email,product_id,currency,original_price_amount,departure_timezone,status,declarations)
          values($1,$2,$3,'MYR',100,'Asia/Kuala_Lumpur','confirmed','{"name":"Fixture diver"}')`,[bookingId,email,id])
        await client.query("insert into invoices(id,booking_id,number) values($1,$1,$1)",[bookingId])
        await client.query(`insert into booking_stages(id,booking_id,position,kind,amount,due_date) values($1,$1,1,'deposit',100,current_date-10),($2,$1,3,'final',0,null)`,[bookingId,bookingId+'-f'])
        await client.query("insert into payments(id,booking_id,kind,currency,amount,rm_rate,verified_at) values($1,$1,'deposit','MYR',100,1,now())",[bookingId])
        await client.query('insert into payment_allocations(payment_id,stage_id,amount) values($1,$1,100)',[bookingId])
        await complete(bookingId)
        await complete(bookingId)
        assert.deepEqual((await client.query('select kind,status,attempt from overseas_guest_mail where booking_id=$1',[bookingId])).rows,
          [{kind:'invoice',status:'suppressed',attempt:1}])
        assert.equal((await client.query('select * from points_ledger where booking_id=$1',[bookingId])).rowCount,active ? 1 : 0)
      }
      await complete(id+'false')
      assert.equal((await client.query('select * from overseas_guest_claims where booking_id=$1',[id+'false'])).rowCount,0)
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
