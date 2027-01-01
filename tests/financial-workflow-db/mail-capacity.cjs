const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { profile, openTiomanLocal } = require('../support/tioman-local.cjs')
const { reserveInvitationSend, reserveTransactionalSend } = require('../../src/lib/invitation-send-budget.ts')
assert.equal(profile, 'migrated')

async function settleTransactions(attempts) {
  // Cleanup runs in finally. A peer must never commit after that deletion.
  const settled = await Promise.allSettled(attempts)
  const failure = settled.find(result => result.status === 'rejected')
  if (failure) throw failure.reason
  return settled.map(result => result.value)
}

test('cleanup waits for a late commit even when another transaction rejects', async () => {
  const failure = Error('synthetic transaction error')
  let committed = false
  const late = new Promise(resolve => setImmediate(() => { committed = true; resolve() }))
  await assert.rejects(settleTransactions([Promise.reject(failure), late]), error => error === failure)
  assert.equal(committed, true)
})

test('the team has five extra sign-ins after 15 invitations and 15 verifications', async t => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const id = randomUUID()
  t.diagnostic('Rollback mail fixture ' + id)
  const address = i => id + i + '@example.com'
  process.env.AUTH_INSTRUCTOR_EMAILS = [1,2,3,4,5].map(address).join(',')
  try {
    await client.query('BEGIN')
    const tx = drizzle(client)
    await client.query("insert into settings(key,value) values('instructor_emails',$1)", [{emails:[address(0).toUpperCase()]}])
    for (let i=10; i<25; i++) {
      assert.equal(await reserveInvitationSend(tx,address(i),'invite'),'reserved')
      assert.equal(await reserveInvitationSend(tx,address(i),'verify'),'reserved')
    }
    assert.equal(await reserveInvitationSend(tx,address(6),'sign_in'),'rate_limited')
    assert.equal(await reserveInvitationSend(tx,address(1),'verify',id),'rate_limited')
    assert.equal(await reserveInvitationSend(tx,address(1),'invite'),'rate_limited')
    for(let i=0;i<5;i++) {
      assert.equal(await reserveInvitationSend(tx,address(i),'sign_in'),'reserved')
      assert.equal(await reserveInvitationSend(tx,address(i),'verify'),'cooldown')
    }
    assert.equal(await reserveInvitationSend(tx,address(5),'sign_in'),'rate_limited')
    // Expiring an ordinary attempt frees an ordinary slot even if all five
    // additional instructor sends remain in the window.
    const recipient = createHash('sha256').update(address(10)).digest('hex')
    await client.query("update audit_log set at=at-interval '61 minutes' where entity_id=$1 and meta->>'kind'='invite'", [recipient])
    assert.equal(await reserveInvitationSend(tx,address(6),'sign_in'),'reserved')
    assert.equal(await reserveInvitationSend(tx,address(5),'sign_in'),'rate_limited')
  } finally {
    await client.query('ROLLBACK')
    client.release()
    await pool.end()
  }
})

test('one ordinary slot under contention, then five reserved sign-ins across all mail', async t => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool)
  const id = randomUUID()
  t.diagnostic('Daily limit fixture ' + id)
  const team = Array.from({length:6},(_,i)=>id+i+'@example.com')
  process.env.AUTH_INSTRUCTOR_EMAILS = team.join(',')
  const keys = [id,...team.map(email=>createHash('sha256').update(email).digest('hex'))]
  try {
    await pool.query(`INSERT INTO audit_log (id,entity,entity_id,action,at)
      SELECT $1::text||i,'email',$1,case when i%2=0 then 'invitation_mail_attempt' else 'transactional_mail_attempt' end,
      now() at time zone 'UTC' - case when i=295 then interval '25 hours' else interval '2 hours' end
      FROM generate_series(1,295) i`, [id])
    const results = await settleTransactions(['booking','overseas_document','tioman_document'].map(kind=>
      db.transaction(tx=>reserveTransactionalSend(tx,kind,id))))
    assert.deepEqual(results.sort(),['rate_limited','rate_limited','reserved'])
    assert.equal(await db.transaction(tx=>reserveInvitationSend(tx,team[0],'verify',id)),'rate_limited')
    assert.equal(await db.transaction(tx=>reserveInvitationSend(tx,team[0],'invite')),'rate_limited')
    const signIns = await settleTransactions(team.map(email=>db.transaction(tx=>reserveInvitationSend(tx,email,'sign_in'))))
    assert.equal(signIns.filter(result=>result==='reserved').length,5)
    assert.equal(signIns.filter(result=>result==='rate_limited').length,1)
  } finally {
    await pool.query("DELETE FROM audit_log WHERE entity_id=any($1) AND action in ('invitation_mail_attempt','transactional_mail_attempt')",[keys])
    await pool.end()
  }
})

test('registration, acknowledgment and overseas invoice reserve once each and stop at 295', async t => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const id = randomUUID()
  t.diagnostic('Rollback transport fixture ' + id)
  const env = process.env
  const requests = []
  let timeout = false
  t.mock.method(global,'fetch',async (url,init) => {
    requests.push({url,body:JSON.parse(init.body)})
    if (timeout) throw new DOMException('Timed out','TimeoutError')
    return Response.json({messageId:'mock'},{status:201})
  })
  const rollback = Error('rollback')
  try {
    process.env = {...env, AUTH_SECRET:randomUUID(), OKIM_DISABLE_EMAILS:'0',
      BREVO_API_KEY:'mock', BREVO_FROM_EMAIL:'sender@example.com'}
    await assert.rejects(drizzle(client).transaction(async tx=>{
      const dbPath = require.resolve('@/db')
      assert.equal(require.cache[dbPath],undefined)
      require.cache[dbPath] = {id:dbPath,filename:dbPath,loaded:true,exports:{db:tx,transactionDb:tx}}
      const { issueInvitation } = require('../../src/lib/registration-invitations.ts')
      const { prepareVerification } = require('../../src/lib/registration-verification.ts')
      const { deliverRegistrationMail } = require('../../src/lib/registration-mail.ts')
      const { deliverGuestMail, guestMailRevision } = require('../../src/lib/overseas-guest-mail.ts')
      const { sendDepositPromptEmail } = require('../../src/lib/emails.ts')
      const email = id+'@example.com'
      await client.query('insert into users(id,email,"emailVerified") values ($1,$2,now())',[id,id+'-owner@example.com'])
      const invitation = await issueInvitation(tx,id,randomUUID(),null,2)
      const pending = await prepareVerification(tx,invitation,email,id,'en','/myokim')
      assert.equal(pending.status,'ready')
      assert.equal(await deliverRegistrationMail(tx,pending,'en',process.env.AUTH_URL),'sent')
      assert.ok(requests[0].body.textContent.includes('/myokim/join/verify?proof='))
      const booking = {to:email,guest:true,locale:'en',bookingId:id}
      assert.equal(await sendDepositPromptEmail(booking,tx),true)
      assert.ok(requests[1].body.htmlContent.includes(id))
      await client.query(`insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
        values ($1,$1,$2,'completed','MYR',1000,'Asia/Kuala_Lumpur','{}')`,[id,email])
      const invoice = 'invoice:'+id
      await client.query(`insert into overseas_guest_mail(id,booking_id,kind,recipient,subject,body)
        values($1,$2,'invoice','iris@example.com','Invoice','Message')`,[invoice,id])
      const revision = async () => (await tx.select({revision:guestMailRevision})
        .from(require('../../src/db/schema.ts').overseasGuestMail))[0].revision
      await deliverGuestMail(invoice)
      assert.deepEqual(requests[2].body.to,[{email:'iris@example.com'}])
      const status = async () => (await client.query('select status from overseas_guest_mail where id=$1',[invoice])).rows[0].status
      assert.equal(await status(),'accepted')
      assert.deepEqual((await client.query("select meta->>'kind' as kind from audit_log where action in ('invitation_mail_attempt','transactional_mail_attempt') order by kind")).rows.map(r=>r.kind),
        ['booking','overseas_document','verify'])
      await client.query(`insert into audit_log(id,entity,entity_id,action,at)
        select $1::text||i,'email',$1,'transactional_mail_attempt',now() at time zone 'UTC' from generate_series(1,292) i`,[id])
      assert.equal(await sendDepositPromptEmail(booking,tx),false)
      await client.query("update overseas_guest_mail set attempted_at=null where id=$1",[invoice])
      await deliverGuestMail(invoice,await revision())
      assert.equal(await status(),'rate_limited')
      assert.equal((await prepareVerification(tx,invitation,id+'-next@example.com',id,'en','/myokim')).status,'wait')
      assert.equal(requests.length,3)
      await client.query("update audit_log set at=at-interval '25 hours' where entity_id=$1",[id])
      timeout = true
      const { attemptBookingAcknowledgment } = require('../../src/lib/booking-notifications.ts')
      let claimed = false, recorded = false
      const acknowledge = () => attemptBookingAcknowledgment(id, booking, {
        async claimAttempt() { if (claimed) return false; claimed = true; return true },
        send: payload => sendDepositPromptEmail(payload,tx),
        async previousOutcome() { return 'unconfirmed' },
        async recordOutcome() { recorded = true },
      })
      assert.equal(await acknowledge(),'unconfirmed')
      assert.equal(await acknowledge(),'unconfirmed')
      assert.equal(recorded,false)
      assert.equal(requests.length,4)
      await deliverGuestMail(invoice,await revision())
      assert.equal(await status(),'uncertain')
      await client.query("update overseas_guest_mail set attempted_at=now()-interval '25 hours' where id=$1",[invoice])
      await deliverGuestMail(invoice,await revision())
      assert.equal(requests.length,5)
      assert.ok(requests.every(r=>r.url==='https://api.brevo.com/v3/smtp/email'))
      throw rollback
    }), error=>error===rollback)
  } finally {
    process.env=env
    client.release()
    await pool.end()
  }
})
