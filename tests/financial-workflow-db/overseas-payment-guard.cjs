// Run with TIOMAN_REHEARSAL=migrated and tsx --test. Never commit a fixture.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')

let database, actor
for (const [name, exports] of [
  ['@/db', { get transactionDb() { return database }, get db() { return database } }],
  ['@/auth', { auth: async () => ({ user: { id:actor, role:'instructor' } }) }],
  ['next/cache', { revalidatePath() {} }],
]) {
  const id = require.resolve(name)
  require.cache[id] = { id, filename:id, loaded:true, exports }
}
const { recordBookingPayment, recordCompletedCorrection, cancelBooking, recordBookingRefund } = require('../../src/lib/payment-actions.ts')
const { completeBooking, correctGuestEmail, redeemPoints } = require('../../src/lib/portal-actions.ts')
const { claimGuestPoints } = require('../../src/lib/overseas-guest-claims.ts')
const { readInvoice, readReceipt } = require('../../src/lib/payment-documents.ts')

function form(values) {
  const f = new FormData()
  for (const [k,v] of Object.entries(values)) f.set(k,String(v))
  return f
}

async function withGuest(t, locale, run) {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const id = 'cash-guard-'+randomUUID()
  actor = id+'-staff'
  t.diagnostic('Rolled back fixture root '+id)
  const previousOwner = process.env.OKIM_REGISTRATION_OWNER_USER_ID
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  const previous = process.env.IRIS_DOCUMENT_EMAIL
  process.env.IRIS_DOCUMENT_EMAIL = actor+'@example.com'
  const rollback = new Error('end rehearsal')
  try {
    await assert.rejects(drizzle(client).transaction(async tx => {
      database = tx
      await client.query('insert into users(id,email,"emailVerified") values ($1,$2,now())',[actor,actor+'@example.com'])
      await client.query(`insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,travel_start,travel_end)
        values ($1,$1,'Trip','行程','open',1000,500,current_date-5,current_date-2)`,[id])
      await client.query(`insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
        values ($1,$1,$2,'awaiting_deposit','MYR',1000,'Asia/Kuala_Lumpur',$3)`,[id,id+'@example.com',{name:'Guest',locale}])
      await client.query('insert into invoices(id,booking_id,number) values($1,$1,$1)',[id])
      await client.query(`insert into booking_stages(id,booking_id,position,kind,amount,due_date) values
        ($1,$1,1,'deposit',500,current_date-20),($2,$1,3,'final',500,current_date-10)`,[id,id+'-f'])
      const payment = {receivingAccount:"Main",bankId:randomUUID(),bookingId:id,amount:500,paidOn:'2025-05-01',expectedRevision:0,operationKey:randomUUID()}
      const messages = async () => (await client.query("select body,status from overseas_guest_mail where booking_id=$1 and kind='receipt'",[id])).rows
      await run({payment,id,client,messages})
      assert.ok((await messages()).every(m=>m.status==='suppressed'))
      throw rollback
    }), error=>error===rollback)
  } finally {
    if (previousOwner === undefined) delete process.env.OKIM_REGISTRATION_OWNER_USER_ID
    else process.env.OKIM_REGISTRATION_OWNER_USER_ID = previousOwner
    if (previous===undefined) delete process.env.IRIS_DOCUMENT_EMAIL
    else process.env.IRIS_DOCUMENT_EMAIL = previous
    client.release()
    await pool.end()
  }
}

function completion(id, address=id+'@example.com', expected=id+'@example.com') {
  return {bookingId:id,participated:'on',expectedGuestEmail:expected,guestEmail:address,confirmedGuestEmail:address}
}

async function verifyMember(client,id,email) {
  await client.query('insert into users(id,email,"emailVerified") values($1,$2,now() at time zone \'UTC\')',[id,email])
  await client.query("insert into customers(id,user_id,name,email) values($1,$1,$1,$2)",[id,email])
  return {id,customerId:id}
}

test('Iris must confirm the current guest address before linking, including when both addresses are verified', async t=>{
  await withGuest(t,'en',async ({client,payment,id})=>{
    await client.query("insert into settings(key,value) values ('overseas_guest_rewards',$1)",[{activeFrom:'2020-01-01'}])
    const old=id+'@example.com', corrected=id+'-right@example.com'
    const wrong=await verifyMember(client,id+'-wrong',old)
    const right=await verifyMember(client,id+'-right',corrected)
    const paid=await recordBookingPayment(form({...payment,amount:1000}))
    assert.equal(paid.status,'saved')
    const edit=completion(id,corrected)
    for(const input of [{bookingId:id,participated:'on'}, {...edit,confirmedGuestEmail:old},
      {...edit,expectedGuestEmail:corrected},completion(id,'bad'),completion(id,'x@y.com,z@y.com')]) {
      await assert.rejects(completeBooking(form(input)),/guest email/i)
    }
    assert.equal((await client.query('select status from bookings where id=$1',[id])).rows[0].status,'confirmed')
    assert.equal((await client.query('select 1 from overseas_guest_claims where booking_id=$1',[id])).rowCount,0)
    await completeBooking(form(edit))
    await completeBooking(form(edit))
    await assert.rejects(correctGuestEmail(form(completion(id,old,corrected))))
    assert.deepEqual((await client.query('select customer_id from points_ledger where booking_id=$1',[id])).rows,[{customer_id:right.id}])
    assert.equal(await readInvoice(database,wrong,id),null)
    assert.equal(await readReceipt(database,wrong,paid.paymentId),null)
    assert.equal((await readInvoice(database,right,id)).customerEmail,corrected)
    assert.equal((await readReceipt(database,right,paid.paymentId)).bookingId,id)
    const audit=await client.query("select actor_user_id,meta from audit_log where entity_id=$1 and action='guest_email_corrected'",[id])
    assert.equal(audit.rowCount,1)
    assert.equal(audit.rows[0].actor_user_id,actor)
    assert.equal(audit.rows[0].meta.before,old)
    assert.equal(audit.rows[0].meta.after,corrected)
    const docs=await client.query('select body,recipient from overseas_guest_mail where booking_id=$1',[id])
    assert.equal(docs.rowCount,2)
    for (const doc of docs.rows) {
      assert.equal(doc.recipient,actor+'@example.com')
      assert.ok(doc.body.includes(corrected) && !doc.body.includes(old))
    }
  })
})

test('changing an unclaimed address protects the original deadline, documents and award', async t=>{
  await withGuest(t,'zh',async ({client,payment,id})=>{
    await client.query("insert into settings(key,value) values ('overseas_guest_rewards',$1)",[{activeFrom:'2020-01-01'}])
    const old=id+'@example.com', corrected=id+'-right@example.com'
    await recordBookingPayment(form({...payment,amount:1000}))
    await completeBooking(form(completion(id)))
    const claim=async ()=>(await client.query('select * from overseas_guest_claims where booking_id=$1',[id])).rows[0]
    const original=await claim()
    const edit=form(completion(id,corrected))
    await correctGuestEmail(edit)
    await assert.rejects(correctGuestEmail(edit))
    assert.deepEqual(await claim(),original)
    const invite=await client.query("select recipient,status,attempt from overseas_guest_mail where booking_id=$1 and kind='invitation'",[id])
    assert.deepEqual(invite.rows,[{recipient:corrected,status:'suppressed',attempt:2}])
    await verifyMember(client,id+'-wrong',old)
    await verifyMember(client,id+'-right',corrected)
    assert.equal(await claimGuestPoints(database,old),false)
    assert.equal(await claimGuestPoints(database,corrected),true)
    assert.equal(await claimGuestPoints(database,corrected),false)
    assert.deepEqual((await client.query('select customer_id,points from points_ledger where booking_id=$1',[id])).rows,
      [{customer_id:id+'-right',points:original.points}])
  })
})

test('early contact corrections reject conflicting bookings, busy mail and stale completion without changing cash', async t=>{
  await withGuest(t,'en',async ({client,payment,id})=>{
    const old=id+'@example.com', corrected=id+'-right@example.com', occupied=id+'-other@example.com'
    const paid=await recordBookingPayment(form({...payment,amount:1000}))
    assert.equal(paid.status,'saved')
    await client.query(`insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
      values ($1,$2,$3,'confirmed','MYR',1000,'Asia/Kuala_Lumpur','{}')`,[id+'-other',id,occupied])
    await assert.rejects(correctGuestEmail(form(completion(id,occupied))),/already booked/)
    await client.query("update overseas_guest_mail set status='sending' where booking_id=$1",[id])
    await assert.rejects(correctGuestEmail(form(completion(id,corrected))),/delivery in progress/)
    await client.query("update overseas_guest_mail set status='suppressed' where booking_id=$1",[id])
    await correctGuestEmail(form(completion(id,corrected)))
    await assert.rejects(completeBooking(form(completion(id,old))),/current guest email/)
    await assert.rejects(completeBooking(form({bookingId:id,participated:'on'})),/current guest email/)
    const snapshot=await client.query('select guest_email,status,payment_revision,customer_id from bookings where id=$1',[id])
    assert.deepEqual(snapshot.rows,[{guest_email:corrected,status:'confirmed',payment_revision:1,customer_id:null}])
    assert.equal((await client.query('select id from payments where booking_id=$1',[id])).rows[0].id,paid.paymentId)
    assert.equal((await client.query('select 1 from overseas_guest_claims where booking_id=$1',[id])).rowCount,0)
    const finish = form(completion(id,corrected,corrected))
    await completeBooking(finish)
    await completeBooking(finish)
    const invitations = await client.query(`select points, deadline > now() as open, recipient, status, attempt
      from overseas_guest_claims join overseas_guest_mail using (booking_id)
      where booking_id=$1 and kind='invitation'`,[id])
    assert.deepEqual(invitations.rows,[{points:1000,open:true,recipient:corrected,status:'suppressed',attempt:1}])
    assert.equal((await client.query('select 1 from points_ledger where booking_id=$1',[id])).rowCount,0)
  })
})

test('an expired guest claim cannot move to a previously verified address', async t=>{
  await withGuest(t,'en',async ({client,payment,id})=>{
    await client.query("insert into settings(key,value) values ('overseas_guest_rewards',$1)",[{activeFrom:'2020-01-01'}])
    const original=id+'@example.com', other=id+'-other@example.com'
    await verifyMember(client,id+'-other',other)
    await recordBookingPayment(form({...payment,amount:1000}))
    await completeBooking(form(completion(id)))
    await client.query("update overseas_guest_claims set deadline=now()-interval '1 day' where booking_id=$1",[id])
    await assert.rejects(correctGuestEmail(form(completion(id,other))),/window closed/)
    const row=await client.query(`select guest_email,customer_id,recipient,attempt from bookings b join overseas_guest_mail m
      on b.id=m.booking_id where b.id=$1 and kind='invitation'`,[id])
    assert.deepEqual(row.rows,[{guest_email:original,customer_id:null,recipient:original,attempt:1}])
    assert.equal((await client.query("select 1 from audit_log where entity_id=$1 and action='guest_email_corrected'",[id])).rowCount,0)
  })
})

test('a mail queue outage after saving cannot make a committed payment look unsaved', async t => {
  await withGuest(t,'en',async ({payment,messages})=>{
    const tx = database
    let saved = false
    database = {
      async transaction(run) {
        if (saved) throw Error('Mail queue unavailable')
        const result = await tx.transaction(run)
        saved = true
        return result
      }
    }
    const first = await recordBookingPayment(form(payment))
    assert.equal(first.status,'saved')
    assert.equal(first.mailUnconfirmed,true)
    assert.equal((await messages())[0].status,'pending')
    database = tx
    const retry = await recordBookingPayment(form(payment))
    assert.equal(retry.paymentId,first.paymentId)
    assert.equal((await messages()).length,1)
  })
})

test('a fresh matching payment needs explicit confirmation against the previous transfer', async t => {
  await withGuest(t,'en',async ({payment,id,client,messages})=>{
    const first = await recordBookingPayment(form(payment))
    assert.equal(first.status,'saved')
    assert.equal((await recordBookingPayment(form(payment))).paymentId,first.paymentId)
    const next = {...payment,bankId:randomUUID(),expectedRevision:1,operationKey:randomUUID()}
    const duplicate = await recordBookingPayment(form(next))
    assert.equal(duplicate.status,'possible_duplicate')
    assert.equal(duplicate.paymentId,first.paymentId)
    assert.equal((await recordBookingPayment(form({...next,distinctFrom:'unrelated'}))).status,'possible_duplicate')
    assert.equal((await messages()).length,1)
    assert.equal((await client.query('select payment_revision from bookings where id=$1',[id])).rows[0].payment_revision,1)
    const confirmed = {...next,distinctFrom:first.paymentId}
    const second = await recordBookingPayment(form(confirmed))
    assert.equal(second.status,'saved')
    assert.equal(second.summary.outstandingMinor,0)
    assert.equal((await recordBookingPayment(form(confirmed))).paymentId,second.paymentId)
    assert.equal((await messages()).length,2)
    assert.equal((await client.query("select meta->>'distinctFrom' as prior from audit_log where id=$1",['record-payment-'+next.operationKey])).rows[0].prior,first.paymentId)
  })
})

for (const order of ['refund first','expiry first']) test('overseas expiry and refund preserve all remaining credit · '+order, async t=>{
  await withGuest(t,'en',async ({payment,client,id})=>{
    await client.query('insert into users(id,email,"emailVerified") values($1,$2,now())',[id,id+'@example.com'])
    await client.query('insert into customers(id,user_id,name,email) values($1,$1,$1,$2)',[id,id+'@example.com'])
    await client.query('update bookings set customer_id=$1,guest_email=null where id=$1',[id])
    const paid = await recordBookingPayment(form({...payment,amount:1000}))
    assert.equal(paid.status,'saved')
    // Simulate a completed trip from two years ago. Never alter issued ledger entries.
    await client.query("update bookings set status='completed',completed_at=now()-interval '2 years' where id=$1",[id])
    await client.query(`insert into points_ledger(id,customer_id,booking_id,payment_id,type,points,expires_at)
      values ($1,$1,$1,$2,'earned',1000,now()-interval '1 year'),
        ($1||'-live',$1,null,null,'manual',100,now()+interval '1 year')`,[id,paid.paymentId])
    async function redeem(points) {
      const next = id+'-'+points
      await client.query(`insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,travel_start,travel_end)
        values ($1,$1,'Next trip','行程','open',1000,500,current_date+35,current_date+39)`,[next])
      await client.query(`insert into bookings(id,customer_id,product_id,currency,original_price_amount,departure_timezone,declarations,status)
        values ($1,$2,$1,'MYR',1000,'Asia/Kuala_Lumpur','{}','awaiting_deposit')`,[next,id])
      await client.query(`insert into booking_stages(id,booking_id,position,kind,amount,due_date) values
        ($1,$1,1,'deposit',500,current_date+10),($2,$1,3,'final',500,current_date+20)`,[next,next+'-f'])
      const request = form({bookingId:next,points,expectedRevision:0,operationKey:randomUUID(),expectedDiscountMinor:points*5})
      assert.deepEqual(await redeemPoints(request),{status:'saved'})
    }
    const refund = async () => {
      const correction = form({bookingId:id,amount:10,paymentId:paid.paymentId,paidOn:'2025-06-01',reason:'Correction',expectedRevision:1,operationKey:randomUUID()})
      assert.equal((await recordCompletedCorrection(correction)).status,'saved')
      assert.equal((await recordCompletedCorrection(correction)).status,'saved')
    }
    if (order==='refund first') await refund()
    await redeem(20)
    if (order==='expiry first') await refund()
    await redeem(80)
    const sums = await client.query(`select type,sum(points)::int as n from points_ledger
      where customer_id=$1 and type in ('expired','redeemed','reversed') group by type order by type`,[id])
    assert.deepEqual(sums.rows,[{type:'expired',n:order==='refund first'?-990:-1000},{type:'redeemed',n:-100},{type:'reversed',n:-10}])
  })
})

for (const locale of ['en','zh']) for (const kind of ['partial','full','cancelled']) {
  test('a '+kind+' refund reports returned cash without reopening a debt in '+locale, async t=>{
    await withGuest(t,locale,async ({id,payment,messages})=>{
      const first = await recordBookingPayment(form(payment))
      assert.equal(first.status,'saved')
      const balance = locale==='zh' ? '待付 ' : 'Outstanding '
      assert.ok((await messages())[0].body.includes(balance+'MYR 500.00'))
      const second = await recordBookingPayment(form({...payment,bankId:randomUUID(),paidOn:'2025-05-02',operationKey:randomUUID(),expectedRevision:1}))
      assert.equal(second.status,'saved')
      const amount = kind==='partial' ? 100 : 500
      const correction = {bookingId:id,amount,paidOn:'2025-06-01',expectedRevision:3,operationKey:randomUUID()}
      if (kind==='cancelled') {
        const cancelled = await cancelBooking(form({bookingId:id,expectedRevision:2,cancellationKind:'operator_cancelled',reason:'Weather'}))
        assert.equal(cancelled.status,'saved')
        assert.equal((await recordBookingRefund(form({...correction,amount:1000}))).status,'saved')
      } else {
        await completeBooking(form(completion(id)))
        assert.equal((await recordCompletedCorrection(form({...correction,paymentId:second.paymentId,reason:'Correction'}))).status,'saved')
        if (kind==='full') {
          assert.equal((await recordCompletedCorrection(form({...correction,operationKey:randomUUID(),expectedRevision:4,paymentId:first.paymentId,reason:'Correction'}))).status,'saved')
        }
      }
      const refunds = (await messages()).filter(m=>m.body.includes(locale==='zh'?'已退款 MYR':'Refunded MYR'))
      assert.equal(refunds.length,kind==='partial'?1:2)
      for (const r of refunds) assert.ok(!r.body.includes(balance),r.body.split('\n').at(-1))
      assert.ok(refunds.some(r=>r.body.includes((locale==='zh'?'实收净额 ':'Net received ')+'MYR '+(kind==='partial'?'900.00':'0.00'))))
    })
  })
}
