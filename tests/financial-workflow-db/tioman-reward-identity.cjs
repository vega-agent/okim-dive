const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { classFixture, form, actor } = require('../support/tioman-class-fixture.cjs')

test('Iris can correct a pending diver email once, with an audit and the original deadline', async () => {
  await classFixture(async ({ client, activityId, students, pay, version }) => {
    const { correctTiomanRewardEmail } = require('../../src/lib/tioman-reward-actions.ts')
    const { recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
    const diver = students[0]
    const verified = randomUUID()
    const email = verified + '@example.com'
    await client.query("INSERT INTO settings(key,value) VALUES ('tioman_rewards',$1)", [
      JSON.stringify({ version: 'identity-fixture', expiryMonths: 12, open_water: 800 }),
    ])
    await client.query('INSERT INTO users(id,email,"emailVerified") VALUES ($1,$2,$3)', [
      verified,
      email,
      new Date().toISOString(),
    ])
    await client.query("INSERT INTO customers(id,user_id,email,name) VALUES ($1,$1,$2,'Identity fixture')", [
      verified,
      email,
    ])
    await pay([[0, 170000]])
    assert.equal(
      (
        await recordTiomanOutcome(
          form({
            activityId,
            participantId: diver,
            expectedVersion: await version(),
            mutationKey: randomUUID(),
            outcome: 'complete',
            attendanceConfirmed: 'on',
          }),
        )
      ).status,
      'saved',
    )
    const read = async () =>
      (
        await client.query(
          'SELECT completed_at,claim_deadline,issued_customer_id,award_points FROM tioman_entitlements WHERE participant_id=$1',
          [diver],
        )
      ).rows[0]
    const pending = await read()
    assert.equal(pending.issued_customer_id, null)
    const request = { activityId, participantId: diver, expectedVersion: await version(), participantEmail: email, confirmedParticipantEmail: email }
    assert.equal((await correctTiomanRewardEmail(form({...request, confirmedParticipantEmail:''}))).status,'invalid')
    assert.equal((await correctTiomanRewardEmail(form(request))).status, 'saved')
    assert.deepEqual(await read(), { ...pending, issued_customer_id: verified })
    assert.equal(
      (
        await correctTiomanRewardEmail(
          form({ ...request, expectedVersion: await version(), participantEmail: 'other@example.com', confirmedParticipantEmail:'other@example.com' }),
        )
      ).status,
      'issued',
    )
    assert.deepEqual(
      (
        await client.query(
          "SELECT actor_user_id,meta FROM audit_log WHERE entity_id=$1 AND action='tioman_reward_email_corrected'",
          [diver],
        )
      ).rows,
      [{ actor_user_id: actor, meta: { before: null, after: email } }],
    )
    assert.equal(
      (await client.query('SELECT count(*)::int AS n FROM points_ledger WHERE customer_id=$1', [verified])).rows[0]
        .n,
      1,
    )
  })
})

test('Iris can flag an incorrect course completion for reconciliation without altering the award or attendance', async () => {
  await classFixture(async ({ client, activityId, students, pay, version }) => {
    const { flagTiomanCertification } = require('../../src/lib/tioman-reward-actions.ts')
    const { recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
    await pay([[0, 170000]])
    const diver = students[0]
    const result = await recordTiomanOutcome(
      form({
        activityId,
        participantId: diver,
        expectedVersion: await version(),
        mutationKey: randomUUID(),
        outcome: 'complete',
        attendanceConfirmed: 'on',
      }),
    )
    assert.equal(result.status, 'saved')
    const request = form({
      activityId,
      participantId: diver,
      reason: 'Instructor reported certification issued in error',
    })
    assert.equal((await flagTiomanCertification(request)).status, 'flagged')
    assert.equal((await flagTiomanCertification(request)).status, 'flagged')
    const audit = await client.query(
      "SELECT actor_user_id,meta FROM audit_log WHERE action='tioman_certification_review' AND entity_id=$1",
      [diver],
    )
    assert.deepEqual(audit.rows, [{ actor_user_id: actor, meta: { reason: request.get('reason') } }])
    const after = await client.query(
      'SELECT completed_at,issued_ledger_id,claim_deadline FROM tioman_entitlements WHERE participant_id=$1',
      [diver],
    )
    assert.equal(after.rows[0].completed_at.toISOString(), result.completedAt)
    assert.equal(after.rows[0].claim_deadline, null)
  })
})

test('correcting a duplicate address reconciles both verified divers against their original deadlines', async () => {
  await classFixture(async ({ tx, client, students, activityId, pay, version }) => {
    const { correctTiomanRewardEmail } = require('../../src/lib/tioman-reward-actions.ts')
    const { recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
    const schema = require('../../src/db/schema.ts')
    const emails = students.slice(0, 2).map((id) => id + '@example.com')
    await tx
      .insert(schema.settings)
      .values({ key: 'tioman_rewards', value: { version: 'identity-fixture', expiryMonths: 12, open_water: 800 } })
    await client.query('UPDATE tioman_participants SET email=$1 WHERE id=ANY($2)', [
      emails[0],
      students.slice(0, 2),
    ])
    for (const [i, email] of emails.entries()) {
      await tx.insert(schema.users).values({ id: students[i], email, emailVerified: new Date() })
      await tx.insert(schema.customers).values({ id: students[i], userId: students[i], email, name: students[i] })
    }
    await pay([
      [0, 170000],
      [1, 170000],
    ])
    for (const participantId of students.slice(0, 2)) {
      const result = await recordTiomanOutcome(
        form({
          activityId,
          participantId,
          expectedVersion: await version(),
          outcome: 'complete',
          confirmedParticipantEmail: emails[0],
          attendanceConfirmed: 'on',
          mutationKey: randomUUID(),
        }),
      )
      assert.equal(result.status, 'saved')
    }
    const read = async () =>
      (
        await client.query(
          'SELECT participant_id,claim_deadline,issued_customer_id FROM tioman_entitlements ORDER BY participant_id',
        )
      ).rows
    const before = await read()
    assert.deepEqual(
      before.map((r) => r.issued_customer_id),
      [null, null],
    )
    assert.equal(
      (
        await correctTiomanRewardEmail(
          form({
            activityId,
            participantId: students[1],
            expectedVersion: await version(),
            participantEmail: emails[1],
            confirmedParticipantEmail: emails[1],
          }),
        )
      ).status,
      'saved',
    )
    assert.deepEqual(
      await read(),
      before.map((r) => ({ ...r, issued_customer_id: r.participant_id })),
    )
  })
})
