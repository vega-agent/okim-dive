const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { eq, sql } = require('drizzle-orm')
const { classFixture, form } = require('../support/tioman-class-fixture.cjs')
const {
  tiomanEntitlements: ent,
  tiomanParticipants: divers,
  settings,
  auditLog,
  users,
  customers,
} = require('../../src/db/schema.ts')
const { recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
const { correctTiomanRewardEmail, resendTiomanClaimInvitation } = require('../../src/lib/tioman-reward-actions.ts')
const { deliverTiomanClaimInvitation } = require('../../src/lib/tioman-claim-mail.ts')

async function completion(f, email) {
  const id = f.students[0]
  await f.tx
    .insert(settings)
    .values({ key: 'tioman_rewards', value: { version: 'fixture', expiryMonths: 12, open_water: 800 } })
  await f.pay([[0, 170000]])
  const intent = form({
    activityId: f.activityId,
    participantId: id,
    participantEmail: email,
    confirmedParticipantEmail: email,
    expectedVersion: await f.version(),
    mutationKey: randomUUID(),
    outcome: 'complete',
    attendanceConfirmed: 'on',
  })
  const replay = () => recordTiomanOutcome(intent)
  const saved = await replay()
  assert.equal(saved.status, 'saved')
  const read = async () => (await f.tx.select().from(ent).where(eq(ent.participantId, id)))[0]
  const attempts = () =>
    f.tx
      .select()
      .from(auditLog)
      .where(sql`${auditLog.meta}->>'invitationId' = ${id}`)
  return { id, read, replay, attempts }
}

test('completion replay, stale resend, expired claims, zero points and pre-rollout records cannot send another invitation', async () => {
  await classFixture(async (f) => {
    const email = f.students[0] + '@example.com'
    const { id, read, replay, attempts } = await completion(f, email)
    const original = await read()
    const invitation = original.claimInvitation
    assert.equal(invitation.status, 'suppressed')
    assert.equal(invitation.payload.to, email)
    assert.equal(invitation.payload.text.split('\n').at(-1), 'http://127.0.0.1/myokim')
    await replay()
    assert.equal(await resendTiomanClaimInvitation(id, 'stale-key'), 'unavailable')
    assert.equal(await resendTiomanClaimInvitation(id, invitation.key), 'wait')
    assert.deepEqual((await read()).claimInvitation, invitation)
    assert.equal((await attempts()).length, 1)
    const update = (values) => f.tx.update(ent).set(values).where(eq(ent.participantId, id))
    await update({ claimDeadline: new Date(Date.now() - 1) })
    assert.equal(await resendTiomanClaimInvitation(id, invitation.key), 'unavailable')
    await update({ claimDeadline: original.claimDeadline, awardPoints: 0 })
    assert.equal(await resendTiomanClaimInvitation(id, invitation.key), 'unavailable')
    await update({ awardPoints: 800, claimInvitation: null })
    await replay()
    assert.equal(await resendTiomanClaimInvitation(id, invitation.key), 'unavailable')
    assert.equal((await read()).claimInvitation, null)
    assert.equal((await attempts()).length, 1)
  })
})

test('ambiguous roster email is held until corrected, and the old invitation cannot target the previous address', async () => {
  await classFixture(async (f) => {
    const shared = 'shared@example.com',
      corrected = 'individual@example.com'
    await f.tx.update(divers).set({ email: shared }).where(eq(divers.id, f.students[1]))
    const { id, read, attempts } = await completion(f, shared)
    const before = await read()
    assert.equal(before.claimInvitation.status, 'check_email')
    assert.equal((await attempts()).length, 0)
    const correct = async (email) =>
      correctTiomanRewardEmail(
        form({
          participantId: id,
          activityId: f.activityId,
          expectedVersion: await f.version(),
          participantEmail: email,
          confirmedParticipantEmail: email,
        }),
      )
    assert.equal((await correct(corrected)).status, 'saved')
    const after = await read()
    assert.equal(after.claimInvitation.status, 'suppressed')
    assert.equal(after.claimInvitation.payload.to, corrected)
    assert.equal(+before.claimDeadline, +after.claimDeadline)
    assert.equal(await resendTiomanClaimInvitation(id, before.claimInvitation.key), 'unavailable')
    await correct(corrected.toUpperCase())
    assert.deepEqual((await read()).claimInvitation, after.claimInvitation)
    const verifiedId = randomUUID(),
      verifiedEmail = verifiedId + '@example.com'
    await f.tx.insert(users).values({ id: verifiedId, email: verifiedEmail, emailVerified: new Date() })
    await f.tx
      .insert(customers)
      .values({ id: verifiedId, userId: verifiedId, email: verifiedEmail, name: verifiedId })
    assert.equal((await correct(verifiedEmail)).status, 'saved')
    assert.equal((await read()).issuedCustomerId, verifiedId)
    assert.equal(await resendTiomanClaimInvitation(id, after.claimInvitation.key), 'unavailable')
    assert.equal((await attempts()).length, 1)
  })
})

test('interrupted delivery never replays even within the provider key lifetime', async () => {
  await classFixture(async (f) => {
    const { id, read, attempts } = await completion(f, 'guest@example.com')
    const original = (await read()).claimInvitation
    const set = (invitation) =>
      f.tx.update(ent).set({ claimInvitation: invitation }).where(eq(ent.participantId, id))
    await set({ ...original, status: 'sending' })
    assert.equal(await deliverTiomanClaimInvitation(id), 'wait')
    await f.tx
      .update(auditLog)
      .set({ at: new Date(Date.now() - 120000) })
      .where(sql`${auditLog.meta}->>'invitationId' = ${id}`)
    const previousAttempt = Date.now() - 120000
    await set({ ...original, status: 'sending', attemptedAt: previousAttempt, firstAttemptAt: previousAttempt })
    assert.equal(await deliverTiomanClaimInvitation(id), 'unavailable')
    const recovered = (await read()).claimInvitation
    assert.equal(recovered.status, 'sending')
    assert.equal(recovered.key, original.key)
    assert.equal(recovered.firstAttemptAt, previousAttempt)
    assert.deepEqual(recovered.payload, original.payload)
    await set({
      ...recovered,
      status: 'sending',
      attemptedAt: previousAttempt,
      firstAttemptAt: Date.now() - 86400001,
    })
    assert.equal(await deliverTiomanClaimInvitation(id), 'unavailable')
    assert.equal((await read()).claimInvitation.status, 'sending')
    assert.equal(await resendTiomanClaimInvitation(id, original.key), 'unavailable')
    assert.equal((await attempts()).length, 1)
  })
})

test('mocked Tioman receipt, invoice and claim use one budget entry per submission', async t => {
  await classFixture(async f => {
    t.diagnostic('Rollback activity ' + f.activityId)
    const env = process.env
    const requests = []
    t.mock.method(global,'fetch',async (url,init) => {
      requests.push({url,body:JSON.parse(init.body)})
      return Response.json({messageId:'mock'},{status:201})
    })
    try {
      process.env = {...env,OKIM_DISABLE_EMAILS:'0',IRIS_DOCUMENT_EMAIL:'iris@example.com',
        BREVO_API_KEY:'mock',BREVO_FROM_EMAIL:'sender@example.com'}
      const email = f.students[0] + '@example.com'
      const {read,replay} = await completion(f,email)
      assert.equal((await read()).claimInvitation.status,'accepted')
      await replay()
      assert.equal(requests.length,3)
      assert.ok(requests.every(r=>r.url==='https://api.brevo.com/v3/smtp/email'))
      assert.deepEqual(requests.map(r=>r.body.to[0].email).sort(),[email,'iris@example.com','iris@example.com'].sort())
      assert.deepEqual((await f.client.query("select meta->>'kind' as kind from audit_log where action in ('invitation_mail_attempt','transactional_mail_attempt') order by kind")).rows.map(r=>r.kind),
        ['invite','tioman_document','tioman_document'])
    } finally { process.env=env }
  })
})
