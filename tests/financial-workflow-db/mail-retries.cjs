const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { profile, openTiomanLocal } = require('../support/tioman-local.cjs')
const { classFixture, form } = require('../support/tioman-class-fixture.cjs')
const { retryTiomanDocument, recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
const { readTiomanPortal } = require('../../src/lib/tioman-portal-data.ts')
const { resendTiomanClaimInvitation } = require('../../src/lib/tioman-reward-actions.ts')
const { resendGuestMessage } = require('../../src/lib/portal-actions.ts')
const { deliverGuestMail, guestMailRevision } = require('../../src/lib/overseas-guest-mail.ts')
const { deliverTiomanDocument } = require('../../src/lib/tioman-document-mail.ts')
assert.equal(profile, 'migrated')

function transport(t, reply) {
  const env = process.env
  const requests = []
  t.mock.method(global, 'fetch', async (url, init) => {
    requests.push(JSON.parse(init.body))
    return reply(requests.length)
  })
  process.env = {
    ...env,
    BREVO_API_KEY: 'mock',
    BREVO_FROM_EMAIL: 'sender@example.com',
    IRIS_DOCUMENT_EMAIL: 'iris@example.com',
    OKIM_DISABLE_EMAILS: '0',
  }
  t.after(() => {
    process.env = env
  })
  return requests
}
const accepted = () => Response.json({ messageId: 'mock' }, { status: 201 })

test('withdrawn receipts and closed invitations explain send limits without suggesting another send', () => {
  const { mailGuidance } = require('../../src/components/mail-guidance.ts')
  const en = (english) => english
  const zh = (_, chinese) => chinese
  for (const status of ['rate_limited', 'throttled']) {
    assert.match(mailGuidance(status, en, false), /send limit/i)
    assert.match(mailGuidance(status, zh, false), /发送上限/)
    assert.doesNotMatch(mailGuidance(status, en, false), /try again|retry|[㐀-鿿]/i)
    assert.doesNotMatch(mailGuidance(status, zh, false), /再试|重试/)
  }
  assert.match(mailGuidance('failed', en, false), /unconfirmed/i)
  assert.match(mailGuidance('failed', zh, false), /待确认/)
})

for (const [response, expected] of [[429, 'rate_limited'], [422, 'not_sent'], [null, 'review']]) {
  test('Tioman correction preview and history preserve ' + expected + ' for the withdrawn receipt', (t) =>
    classFixture(async ({ client, students, activityId, pay, version }) => {
      const { previewCorrection, saveCorrection } = require('../../src/lib/payment-correction-actions.ts')
      transport(t, () => new Response(null, { status: response ?? 429 }))
      process.env.AUTH_SECRET = randomUUID()
      await client.query("update tioman_activities set start_day='2099-05-01',end_day='2099-05-02' where id=$1", [activityId])
      const { receiptId } = await pay([[0, 6000]])
      t.diagnostic('Rollback correction ' + activityId + ' receipt ' + receiptId)
      if (!response) {
        // The earlier refusal is no evidence for a later, undocumented failure.
        await client.query("update tioman_document_mail set attempted_at=attempted_at+interval '1 minute' where id=$1", [receiptId])
      }
      const input = form({
        activityId, receiptId, flow: 'tioman', operationKey: randomUUID(), expectedVersion: await version(),
        reason: 'Correct bank date', bankDate: '2025-03-02', total: '60.00',
        allocations: JSON.stringify([{ participantId: students[0], amount: '60.00' }]),
      })
      const preview = await previewCorrection(input)
      assert.equal(preview.status, 'preview', preview.messageKey)
      input.set('previewToken', preview.previewToken)
      const saved = await saveCorrection(input)
      assert.equal(saved.status, 'saved', saved.messageKey)
      t.diagnostic('Correction ' + saved.correctionId + ' replacement ' + saved.receiptIds[0])
      const history = await client.query(
        "select meta->'impact'->'receipts'->0->>'mailStatus' as status from audit_log where action='payment_corrected' and id=$1",
        [saved.correctionId],
      )
      assert.deepEqual([preview.impact.receipts[0].mailStatus, history.rows[0].status], [expected, expected])
    }, { kind: 'fun_dive' }))
}

test('a legacy Tioman failure with either attempt timestamp cannot be restarted', (t) =>
  classFixture(async ({ client, activityId, pay }) => {
    const { receiptId: id } = await pay([[0, 170000]])
    t.diagnostic('Rollback ' + activityId + ' receipt ' + id)
    const requests = transport(t, accepted)
    for (const [first, last] of [
      [true, true],
      [true, false],
      [false, true],
    ]) {
      await client.query(
        `update tioman_document_mail set status='failed', recipient='iris@example.com',
        first_attempt_at=case when $2 then now()-interval '25 hours' end,
        attempted_at=case when $3 then now()-interval '16 minutes' end where id=$1`,
        [id, first, last],
      )
      const current = (await readTiomanPortal()).documentMail.find((row) => row.id === id)
      assert.equal(current.status, 'review')
      await retryTiomanDocument(form({ documentId: id, mailRevision: current.revision }))
      await deliverTiomanDocument(id)
      assert.equal(requests.length, 0)
      assert.equal(
        (await client.query('select status from tioman_document_mail where id=$1', [id])).rows[0].status,
        'failed',
      )
    }
  }))

test('a definite rejection permits an explicit retry, never a stale click or second payment', (t) =>
  classFixture(async ({ client, activityId, pay }) => {
    t.diagnostic('Rollback ' + activityId)
    const requests = transport(t, (n) => (n <= 2 ? new Response(null, { status: 422 }) : accepted()))
    const saved = await pay([[0, 170000]])
    t.diagnostic('Receipt ' + saved.receiptId)
    const read = async () => (await readTiomanPortal()).documentMail.find((row) => row.id === saved.receiptId)
    const retry = (row) => retryTiomanDocument(form({ documentId: row.id, mailRevision: row.revision }))
    const first = await read()
    await retry({ ...first, revision: first.revision.replace(first.id, 'another-document') })
    assert.equal(requests.length, 1)
    assert.equal(saved.status, 'saved')
    assert.equal(first.status, 'not_sent')
    await retry(first)
    await retry(first)
    assert.equal(requests.length, 2)
    const latest = await read()
    assert.equal(latest.status, 'not_sent')
    assert.notEqual(latest.revision, first.revision)
    await retry(latest)
    assert.equal((await read()).status, 'accepted')
    assert.equal(requests.length, 3)
    assert.equal(new Set(requests.map((r) => r.headers.idempotencyKey)).size, 3)
    assert.equal(
      (await client.query('select count(*)::int n from tioman_transfers where activity_id=$1', [activityId]))
        .rows[0].n,
      1,
    )
  }))

test('a lost payment acknowledgement leaves one saved receipt and its delivery for review', (t) =>
  classFixture(async ({ client, activityId, pay }) => {
    t.diagnostic('Rollback ' + activityId)
    const requests = transport(t, () => {
      throw Error('Simulated timeout')
    })
    const saved = await pay([[0, 170000]])
    t.diagnostic('Receipt ' + saved.receiptId)
    assert.equal(saved.status, 'saved')
    assert.equal(saved.mailUnconfirmed, true)
    const mail = (await readTiomanPortal()).documentMail[0]
    assert.equal(mail.status, 'uncertain')
    await retryTiomanDocument(form({ documentId: mail.id, mailRevision: mail.revision }))
    assert.equal(requests.length, 1)
    assert.equal(
      (await client.query('select count(*)::int n from tioman_receipts where id=$1', [saved.receiptId]))
        .rows[0].n,
      1,
    )
  }))

test('legacy claim attempts cannot be retried after an ambiguous response was relabelled', (t) =>
  classFixture(async ({ client, students, activityId, pay, version }) => {
    const id = students[0],
      email = id + '@example.com'
    t.diagnostic('Rollback ' + activityId + ' participant ' + id)
    const requests = transport(t, (n) => (n === 3 ? Response.json({}, { status: 201 }) : accepted()))
    await client.query("insert into settings(key,value) values ('tioman_rewards',$1)", [
      { version: 'fixture', expiryMonths: 12, open_water: 800 },
    ])
    await pay([[0, 170000]])
    const intent = form({
      activityId,
      participantId: id,
      participantEmail: email,
      confirmedParticipantEmail: email,
      expectedVersion: await version(),
      mutationKey: randomUUID(),
      outcome: 'complete',
      attendanceConfirmed: 'on',
    })
    assert.equal((await recordTiomanOutcome(intent)).status, 'saved')
    const read = async () =>
      (await client.query('select claim_invitation from tioman_entitlements where participant_id=$1', [id]))
        .rows[0].claim_invitation
    const original = await read()
    assert.equal(original.status, 'uncertain')
    await client.query("update audit_log set at=at-interval '2 hours' where meta->>'invitationId'=$1", [id])
    for (const status of ['uncertain', 'sending', 'check_email', 'failed', 'rate_limited']) {
      const prior = {
        key: original.key,
        locale: 'en',
        payload: original.payload,
        status,
        attemptedAt: Date.now() - 960000,
      }
      await client.query('update tioman_entitlements set claim_invitation=$2 where participant_id=$1', [
        id,
        prior,
      ])
      assert.equal(await resendTiomanClaimInvitation(id, prior.key), 'unavailable')
      assert.deepEqual(await read(), prior)
      assert.equal(requests.length, 3)
    }
  }))

// This case needs separate sessions to contend on the same committed row.
test('two overseas submissions from the same screen and a later replay authorize just one copy', async (t) => {
  const pool = await openTiomanLocal()
  const db = require('@/db')
  const previous = db.transactionDb
  db.transactionDb = drizzle(pool)
  const id = randomUUID(),
    messageId = 'invoice:' + id
  t.diagnostic('Concurrent guest fixture ' + id)
  const requests = transport(t, accepted)
  try {
    await pool.query(
      `insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
      values ($1,$1,$1||'@example.com','completed','MYR',1000,'Asia/Kuala_Lumpur','{}')`,
      [id],
    )
    await pool.query(
      `insert into overseas_guest_mail(id,booking_id,kind,recipient,subject,body,status,attempt,attempted_at)
      values($1,$2,'invoice','iris@example.com','Invoice','Document','accepted',1,now()-interval '25 hours')`,
      [messageId, id],
    )
    const readRevision = async () =>
      (
        await db.transactionDb
          .select({ revision: guestMailRevision })
          .from(require('../../src/db/schema.ts').overseasGuestMail)
      )[0].revision
    const mailRevision = await readRevision()
    const resend = () => resendGuestMessage(form({ messageId, mailRevision }))
    const results = await Promise.allSettled([resend(), resend()])
    for (const result of results) if (result.status === 'rejected') throw result.reason
    assert.equal(requests.length, 1)
    await pool.query("update overseas_guest_mail set attempted_at=now()-interval '25 hours' where id=$1", [
      messageId,
    ])
    await resend()
    assert.equal(requests.length, 1)
    await pool.query("update overseas_guest_mail set status='pending' where id=$1", [messageId])
    await resendGuestMessage(form({ messageId }))
    assert.equal(requests.length, 1)
    for (const status of ['sending', 'uncertain', 'failed']) {
      await pool.query('update overseas_guest_mail set status=$2 where id=$1', [messageId, status])
      await deliverGuestMail(messageId)
      await resendGuestMessage(form({ messageId, mailRevision: await readRevision() }))
      assert.equal(requests.length, 1)
    }
  } finally {
    db.transactionDb = previous
    try {
      await drizzle(pool).transaction(async (tx) => {
        const { sql } = require('drizzle-orm')
        await tx.execute(
          sql`delete from audit_log where entity_id=${messageId} and action='transactional_mail_attempt'`,
        )
        await tx.execute(sql`delete from overseas_guest_mail where id=${messageId}`)
        await tx.execute(sql`delete from bookings where id=${id}`)
      })
    } finally {
      await pool.end()
    }
  }
})

test('a late provider acknowledgement cannot overwrite a newer review or clear the receipt warning', (t) =>
  classFixture(async ({ client, activityId, pay }) => {
    t.diagnostic('Rollback ' + activityId)
    const requests = transport(t, async () => {
      await client.query("update tioman_document_mail set status='review' where activity_id=$1", [activityId])
      return accepted()
    })
    const saved = await pay([[0, 170000]])
    assert.equal(saved.mailUnconfirmed, true)
    assert.equal((await readTiomanPortal()).documentMail[0].status, 'review')
    assert.equal(requests.length, 1)
  }))

test('a daily limit refusal can be retried after capacity returns and does not debit a submission', (t) =>
  classFixture(async ({ client, activityId, pay }) => {
    t.diagnostic('Rollback ' + activityId)
    const requests = transport(t, accepted)
    await client.query(
      `insert into audit_log(id,entity,entity_id,action,at)
      select $1::text||i,'email',$1,'transactional_mail_attempt',now() at time zone 'UTC' from generate_series(1,295) i`,
      [activityId],
    )
    const saved = await pay([[0, 170000]])
    const mail = (await readTiomanPortal()).documentMail[0]
    assert.equal(mail.status, 'rate_limited')
    assert.equal(requests.length, 0)
    await client.query("update audit_log set at=at-interval '25 hours' where entity_id=$1", [activityId])
    await retryTiomanDocument(form({ documentId: saved.receiptId, mailRevision: mail.revision }))
    assert.equal((await readTiomanPortal()).documentMail[0].status, 'accepted')
    assert.equal(requests.length, 1)
  }))

test('guest invitations stop on unconfirmed, wrong, expired and claimed addresses, even after a provider switch', (t) =>
  classFixture(async ({ client, tx, activityId }) => {
    const { actor } = require('../support/tioman-class-fixture.cjs')
    const { overseasGuestMail } = require('../../src/db/schema.ts')
    const id = activityId,
      messageId = 'invitation:' + id,
      email = id + '@example.com'
    t.diagnostic('Rollback guest invitation ' + id)
    const requests = transport(t, accepted)
    await client.query(
      `insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
      values ($1,$1,$2,'completed','MYR',1000,'Asia/Kuala_Lumpur','{}')`,
      [id, email],
    )
    await client.query(
      `insert into overseas_guest_claims(booking_id,deadline,expires_at,points,rm_amount,rule_snapshot)
      values ($1,now()+interval '1 month',now()+interval '1 year',10,10,'{}')`,
      [id],
    )
    await client.query(
      `insert into overseas_guest_mail(id,booking_id,kind,recipient,subject,body,status,attempt,attempted_at)
      values($1,$2,'invitation',$3,'Invitation','Claim','accepted',1,now()-interval '25 hours')`,
      [messageId, id, email],
    )
    const current = async () =>
      form({
        messageId,
        mailRevision: (await tx.select({ revision: guestMailRevision }).from(overseasGuestMail))[0].revision,
      })
    const original = await current()
    await resendGuestMessage(original)
    await client.query(
      `insert into audit_log(id,actor_user_id,action,entity,entity_id,meta)
      values ($1,$2,'guest_email_confirmed','booking',$1,$3)`,
      [id, actor, { after: email, stage: 'completion' }],
    )
    await client.query("update overseas_guest_mail set recipient='other@example.com' where id=$1", [
      messageId,
    ])
    await resendGuestMessage(await current())
    await client.query("update overseas_guest_mail set recipient=$2,status='rate_limited' where id=$1", [
      messageId,
      email,
    ])
    await resendGuestMessage(await current())
    await client.query("update overseas_guest_mail set status='accepted' where id=$1", [messageId])
    await client.query(
      "update overseas_guest_claims set deadline=now()-interval '1 hour' where booking_id=$1",
      [id],
    )
    await resendGuestMessage(original)
    await client.query(
      "update overseas_guest_claims set deadline=now()+interval '1 month' where booking_id=$1",
      [id],
    )
    await client.query("insert into customers(id,user_id,email,name) values ($1,$2,$3,'Guest')", [
      id,
      actor,
      email,
    ])
    await client.query('update bookings set customer_id=$1 where id=$1', [id])
    await resendGuestMessage(original)
    assert.equal(requests.length, 0)
    assert.equal(
      (await client.query('select attempt from overseas_guest_mail where id=$1', [messageId])).rows[0]
        .attempt,
      1,
    )
  }))

async function seedClaim(client, id) {
  const key = randomUUID()
  await client.query('update tioman_participants set email=$2 where id=$1', [id, id + '@example.com'])
  await client.query(
    `insert into tioman_entitlements(id,participant_id,completed_at,normalized_email,
    claim_deadline,rule_snapshot,basis,award_points,expires_at,claim_invitation)
    values ($1,$1,now(),$2,now()+interval '1 month','{}','[]',800,now()+interval '1 year',$3)`,
    [id, id + '@example.com', { key, locale: 'en', status: 'pending' }],
  )
  return key
}

test('a paused claim worker keeps its reservation and address until it finishes', (t) =>
  classFixture(async ({ client, students, activityId, version }) => {
    const { correctTiomanRewardEmail } = require('../../src/lib/tioman-reward-actions.ts')
    const id = students[0],
      key = await seedClaim(client, id)
    t.diagnostic('Rollback paused claim ' + activityId + ' ' + id)
    const requests = transport(t, accepted)
    const before = await version()
    const correct = (address) =>
      correctTiomanRewardEmail(
        form({
          participantId: id,
          activityId,
          expectedVersion: before,
          participantEmail: address,
          confirmedParticipantEmail: address,
        }),
      )
    const next = 'new-' + id + '@example.com'
    const db = require('@/db').transactionDb
    const transaction = db.transaction
    // Stop the worker after its reservation commits, before it can call fetch.
    const paused = t.mock.method(db, 'transaction', async (run) => {
      const result = await transaction(run)
      paused.mock.restore()
      assert.equal(result.sending.status, 'sending')
      assert.equal((await correct(next)).status, 'sending')
      assert.equal(await version(), before)
      assert.equal((await correct(id + '@example.com')).status, 'saved')
      const {
        rows: [row],
      } = await client.query(
        `select d.email,e.normalized_email,e.claim_invitation from
        tioman_participants d join tioman_entitlements e on d.id=e.participant_id where d.id=$1`,
        [id],
      )
      assert.equal(row.email, id + '@example.com')
      assert.equal(row.normalized_email, row.email)
      assert.deepEqual(row.claim_invitation, result.sending)
      assert.equal(requests.length, 0)
      return result
    })
    await resendTiomanClaimInvitation(id, key)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].to[0].email, id + '@example.com')
    assert.equal((await correct(next)).status, 'saved')
    assert.equal(requests.length, 2)
    assert.equal(requests[1].to[0].email, next)
  }))

test('a mocked 429 asks Iris to wait for Tioman documents and both points invitations', (t) =>
  classFixture(async ({ client, students, activityId, tx, pay }) => {
    const { actor } = require('../support/tioman-class-fixture.cjs')
    const { mailGuidance } = require('../../src/components/mail-guidance.ts')
    const { guestMailStatus } = require('../../src/lib/overseas-guest-mail.ts')
    const id = students[0],
      key = await seedClaim(client, id)
    t.diagnostic('Rollback provider throttle ' + activityId + ' ' + id)
    const requests = transport(t, () => new Response(null, { status: 429 }))
    const payment = await pay([[1, 170000]])
    await resendTiomanClaimInvitation(id, key)
    const email = activityId + '@example.com'
    await client.query(
      `insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
      values ($1,$1,$2,'completed','MYR',1000,'Asia/Kuala_Lumpur','{}')`,
      [activityId, email],
    )
    await client.query(
      `insert into overseas_guest_claims(booking_id,deadline,expires_at,points,rm_amount,rule_snapshot)
      values ($1,now()+interval '1 month',now()+interval '1 year',10,10,'{}')`,
      [activityId],
    )
    await client.query(
      `insert into audit_log(id,actor_user_id,action,entity,entity_id,meta)
      values ($1,$2,'guest_email_confirmed','booking',$1,$3)`,
      [activityId, actor, { after: email, stage: 'completion' }],
    )
    await client.query(
      `insert into overseas_guest_mail(id,booking_id,kind,recipient,subject,body)
      values('invitation:'||$1,$1,'invitation',$2,'Invitation','Claim')`,
      [activityId, email],
    )
    const db = require('@/db')
    const previous = db.transactionDb
    try {
      db.transactionDb = tx
      await deliverGuestMail('invitation:' + activityId)
    } finally {
      db.transactionDb = previous
    }
    const view = await readTiomanPortal()
    const document = view.documentMail.find((r) => r.id === payment.receiptId)
    const reward = view.activities
      .find((a) => a.id === activityId)
      .parties.flatMap((p) => p.participants)
      .find((d) => d.id === id).reward
    const overseas = guestMailStatus(
      (
        await client.query('select kind,status,attempt from overseas_guest_mail where booking_id=$1', [
          activityId,
        ])
      ).rows[0],
    )
    assert.equal(requests.length, 3)
    assert.deepEqual(
      [document.status, reward.invitationStatus, overseas],
      ['rate_limited', 'rate_limited', 'throttled'],
    )
    for (const status of [document.status, reward.invitationStatus, overseas]) {
      assert.match(
        mailGuidance(status, (en) => en),
        /try again later/i,
      )
      assert.match(
        mailGuidance(status, (_, zh) => zh),
        /稍后再试/,
      )
    }
  }))
