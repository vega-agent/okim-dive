const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { eq } = require('drizzle-orm')
const schema = require('../../src/db/schema.ts')
const { classFixture, form } = require('../support/tioman-class-fixture.cjs')
const policy = { version: 'fixture-v1', expiryMonths: 12, open_water: 800, advanced_open_water: 1200, fun_dive: true }

async function complete(f, index = 0, extra = {}) {
  const result = await require('../../src/lib/tioman-payment-actions.ts').recordTiomanOutcome(
    form({
      activityId: f.activityId,
      participantId: f.students[index],
      expectedVersion: await f.version(),
      outcome: 'complete',
      attendanceConfirmed: 'on',
      mutationKey: randomUUID(),
      confirmedParticipantEmail: extra.participantEmail ?? '',
      ...extra,
    }),
  )
  assert.equal(result.status, 'saved', JSON.stringify(result))
  return result
}

test('completion snapshots a course award once; earlier payment and later settings cannot earn another lot', async () => {
  await classFixture(async (f) => {
    await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
    const id = f.students[0],
      email = id + '@example.com'
    await f.tx.insert(schema.users).values({ id, email, emailVerified: new Date() })
    await f.tx.insert(schema.customers).values({ id, userId: id, email, name: id })
    await f.pay([[0, 170000]], { payerEmail: 'sponsor@example.com' })
    assert.equal((await f.tx.select().from(schema.pointsLedger)).length, 0)
    const outcome = await complete(f, 0, { participantEmail: email })
    const earned = await f.tx.select().from(schema.pointsLedger)
    assert.deepEqual(
      earned.map((row) => [row.customerId, row.points]),
      [[id, 800]],
    )
    await f.tx
      .update(schema.settings)
      .set({ value: { ...policy, open_water: 10 } })
      .where(eq(schema.settings.key, 'tioman_rewards'))
    await require('../../src/lib/tioman-rewards.ts').ensureTiomanEntitlement(f.tx, id)
    const [ent] = await f.tx.select().from(schema.tiomanEntitlements)
    assert.equal(ent.completedAt.toISOString(), outcome.completedAt)
    assert.equal(ent.awardPoints, 800)
    assert.equal(ent.issuedLedgerId, earned[0].id)
    assert.equal(earned[0].tiomanEntitlementId, ent.id)
    assert.equal((await f.tx.select().from(schema.pointsLedger)).length, 1)
  })
})

test('Welcome Points settings preserve policy activation and existing entitlement snapshots', async () => {
  await classFixture(async (f) => {
    const { updateSettings } = require('../../src/lib/trip-actions.ts')
    const save = (ow, aow) =>
      updateSettings(
        form({
          key: 'tioman_welcome_points',
          open_water: ow,
          advanced_open_water: aow,
        }),
      )
    const row = () => f.tx.select().from(schema.settings).where(eq(schema.settings.key, 'tioman_rewards'))
    await save('300', '')
    assert.deepEqual((await row())[0].value, { open_water: 300, advanced_open_water: null })
    for (const bad of ['0', '-2', '1.5', '1e2', '2147483648']) {
      await assert.rejects(save(bad, '450'), /Welcome Points/)
      assert.deepEqual((await row())[0].value, { open_water: 300, advanced_open_water: null })
    }
    await assert.rejects(
      updateSettings(form({ key: 'tioman_welcome_points', open_water: '300' })),
      /Welcome Points/,
    )
    await f.pay([[0, 170000]])
    await complete(f)
    const scope = eq(schema.settings.key, 'tioman_rewards')
    const activePolicy = { ...policy, extraPolicyData: 'preserve' }
    await f.tx.update(schema.settings).set({ value: activePolicy }).where(scope)
    await save('500', '700')
    assert.deepEqual((await row())[0].value, { ...activePolicy, open_water: 500, advanced_open_water: 700 })
    await f.pay([[1, 170000]])
    await complete(f, 1)
    await save('650', '')
    const { ensureTiomanEntitlement } = require('../../src/lib/tioman-rewards.ts')
    for (const id of f.students.slice(0, 2)) await ensureTiomanEntitlement(f.tx, id)
    const entitlements = await f.tx.select().from(schema.tiomanEntitlements)
    assert.deepEqual(
      entitlements.map((e) => e.awardPoints).sort((a, b) => a - b),
      [0, 500],
    )
    assert.equal(entitlements.find((e) => e.participantId === f.students[0]).claimDeadline, null)
    assert.equal(entitlements.find((e) => e.participantId === f.students[1]).ruleSnapshot.fixedPoints, 500)
    assert.deepEqual((await row())[0].value, { ...activePolicy, open_water: 650, advanced_open_water: null })
    assert.equal(
      (await f.tx.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, 'tioman_rewards'))).length,
      3,
    )
  })
})

async function enroll(f, i, email, verifiedAt, fields = {}) {
  const id = f.students[i]
  await f.tx.insert(schema.users).values({ id, email, emailVerified: verifiedAt })
  await f.tx.insert(schema.customers).values({ id, userId: id, email, name: id, ...fields })
  return id
}

for (const [name, lag, expected] of [
  ['second day', 48 * 3600000, true],
  ['exact one-month boundary', 0, true],
  ['one millisecond after deadline', 1, false],
])
  test('first verified evidence on ' + name + ' survives later login', async () => {
    await classFixture(async (f) => {
      await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
      const id = f.students[0],
        email = id + '@example.com'
      await f.pay([[0, 170000]], { payerEmail: 'sponsor@example.com' })
      const done = await complete(f, 0, { participantEmail: email.toUpperCase() })
      const at = new Date(done.completedAt),
        deadline = require('../../src/lib/points-validity.ts').awardExpiry(at, 1),
        verifiedAt = new Date((lag > 1 ? +at : +deadline) + lag),
        later = new Date(+deadline + 14 * 86400000)
      await enroll(f, 0, email, verifiedAt)
      await f.tx.update(schema.users).set({ emailVerified: later }).where(eq(schema.users.id, id))
      const { claimEligibleTiomanAwards: claim } = require('../../src/lib/tioman-rewards.ts')
      await claim(f.tx, id, id, later)
      await claim(f.tx, id, id, later)
      const [ent] = await f.tx.select().from(schema.tiomanEntitlements)
      assert.equal(+ent.completedAt, +at)
      assert.equal(+ent.claimDeadline, +deadline)
      assert.equal(ent.issuedCustomerId, expected ? id : null)
      assert.equal((await f.tx.select().from(schema.pointsLedger)).length, Number(expected))
    })
  })

for (const scenario of [
  'different email',
  'duplicate attendees',
  'duplicate verified emails',
  'unlinked',
  'merged',
  'missing email',
  'wrong user',
]) {
  test('claim stays pending for ' + scenario, async () => {
    await classFixture(async (f) => {
      await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
      const id = f.students[0],
        email = id + '@example.com'
      await f.pay([[0, 170000]], { payerEmail: email })
      await complete(
        f,
        0,
        scenario === 'missing email'
          ? {}
          : { participantEmail: scenario === 'different email' ? 'other@example.com' : email },
      )
      await enroll(
        f,
        0,
        email,
        new Date(),
        scenario === 'unlinked' ? { userId: null } : scenario === 'merged' ? { mergedInto: 'merged' } : {},
      )
      if (scenario === 'duplicate attendees')
        await f.tx
          .update(schema.tiomanParticipants)
          .set({ email: email.toUpperCase() })
          .where(eq(schema.tiomanParticipants.id, f.students[1]))
      if (scenario === 'duplicate verified emails')
        await f.tx
          .insert(schema.users)
          .values({ id: randomUUID(), email: email.toUpperCase(), emailVerified: new Date() })
      const { claimEligibleTiomanAwards: claim } = require('../../src/lib/tioman-rewards.ts')
      await claim(f.tx, id, scenario === 'wrong user' ? randomUUID() : id, new Date())
      const [ent] = await f.tx.select().from(schema.tiomanEntitlements)
      assert.equal(ent.issuedCustomerId, null)
      assert.ok(ent.claimDeadline)
      assert.equal((await f.tx.select().from(schema.pointsLedger)).length, 0)
    })
  })
}

test('unconfigured products complete without a claim deadline or retroactive award', async () => {
  await classFixture(async (f) => {
    await f.pay([[0, 170000]])
    await complete(f)
    await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
    await require('../../src/lib/tioman-rewards.ts').ensureTiomanEntitlement(f.tx, f.students[0])
    const [ent] = await f.tx.select().from(schema.tiomanEntitlements)
    assert.deepEqual([ent.awardPoints, ent.claimDeadline, ent.expiresAt, ent.ruleSnapshot], [0, null, null, null])
  })
})

test('the same participant earns a single AOW award after a sponsored paid return with delegated attendance', async () => {
  await classFixture(
    async (f) => {
      const id = f.students[0],
        email = id + '@example.com'
      await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
      await enroll(f, 0, email, new Date())
      await f.pay([[0, 170000]], { payerEmail: 'sponsor@example.com' })
      const record = require('../../src/lib/tioman-payment-actions.ts').recordTiomanOutcome
      const followup = await record(
        form({
          activityId: f.activityId,
          participantId: id,
          expectedVersion: await f.version(),
          mutationKey: randomUUID(),
          outcome: 'needs_return',
          attendanceConfirmed: 'on',
        }),
      )
      assert.equal(followup.status, 'saved')
      const delegate = randomUUID()
      await f.tx.insert(schema.tiomanInstructors).values({ id: delegate, name: 'Delegate' })
      const visit = await record(
        form({
          activityId: f.activityId,
          participantId: id,
          expectedVersion: await f.version(),
          mutationKey: randomUUID(),
          outcome: 'schedule_visit',
          charge: '100',
          instructorId: delegate,
          shop: 'Local',
          startDay: '2025-05-01',
          endDay: '2025-05-01',
          instructorConfirmed: 'on',
          shopConfirmed: 'on',
        }),
      )
      assert.equal(visit.status, 'saved')
      await f.pay([[0, 10000]], { bankDate: '2025-04-30', payerEmail: 'sponsor@example.com' })
      assert.equal((await f.tx.select().from(schema.tiomanEntitlements)).length, 0)
      await complete(f, 0, { participantEmail: email, reportConfirmed: 'on', visitDelivered: 'on' })
      const earned = await f.tx.select().from(schema.pointsLedger)
      assert.deepEqual(
        earned.map((l) => [l.customerId, l.points]),
        [[id, 1200]],
      )
    },
    { kind: 'advanced_open_water' },
  )
})

test('issuing a lot and linking the diver roll back together on a database write failure', async () => {
  await classFixture(async (f) => {
    const id = f.students[0],
      email = id + '@example.com'
    await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
    await f.pay([[0, 170000]])
    await complete(f, 0, { participantEmail: email })
    await enroll(f, 0, email, new Date())
    const { claimEligibleTiomanAwards: claim } = require('../../src/lib/tioman-rewards.ts')
    await f.client.query(`CREATE FUNCTION pg_temp.reject_issue() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic interruption after earned lot'; END $$`)
    await f.client.query(
      'CREATE TRIGGER synthetic_award_failure BEFORE UPDATE ON tioman_entitlements FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_issue()',
    )
    await assert.rejects(
      f.tx.transaction((tx) => claim(tx, id, id, new Date())),
      (e) => (e.cause?.message ?? e.message).includes('synthetic interruption'),
    )
    assert.equal((await f.tx.select().from(schema.pointsLedger)).length, 0)
    assert.equal((await f.tx.select().from(schema.tiomanEntitlements))[0].issuedCustomerId, null)
    await f.client.query('DROP TRIGGER synthetic_award_failure ON tioman_entitlements')
    assert.equal(await claim(f.tx, id, id, new Date()), 1)
  })
})

test('two real PostgreSQL connections claim the same pending award once', () => raceClaims(false))
test('verified signup overlapping completion issues the award before a My Okim visit', () => raceClaims(true))

async function raceClaims(overlapSignup) {
  const { openTiomanLocal } = require('../support/tioman-local.cjs')
  const { drizzle } = require('drizzle-orm/neon-serverless')
  const { claimEligibleTiomanAwards: claim, claimTiomanAtVerification, issueMatchedTiomanEntitlement } =
    require('../../src/lib/tioman-rewards.ts')
  const pool = await openTiomanLocal()
  const first = await pool.connect(),
    second = await pool.connect()
  const id = randomUUID(),
    email = id + '@example.com',
    now = new Date()
  try {
    const db = drizzle(first, { schema })
    const registering = drizzle(second, { schema })
    const signup = () => registering.transaction(async tx => {
      await tx.insert(schema.users).values({ id, email, emailVerified: new Date() })
      await tx.insert(schema.customers).values({ id, userId: id, email, name: id })
    })
    const operatorId = id + '-instructor'
    if (!overlapSignup) await signup()
    let verification
    await db.transaction(async (tx) => {
      const { lockInstructorCalendar } = require('../../src/lib/instructor-availability.ts')
      await lockInstructorCalendar(tx)
      await tx.insert(schema.users).values({ id: operatorId, email: operatorId + '@example.com' })
      const [iris] = await tx.select().from(schema.tiomanInstructors).where(eq(schema.tiomanInstructors.isIris, true))
      await tx
        .insert(schema.tiomanActivities)
        .values({
          id,
          kind: 'fun_dive',
          instructorId: iris.id,
          startDay: '2025-05-01',
          endDay: '2025-05-01',
          shop: 'Local',
          capacity: 1,
        })
      await tx
        .insert(schema.tiomanParties)
        .values({ id, activityId: id, organiserName: id, organiserPhone: '555', intakeChannel: 'walk_in' })
      await tx
        .insert(schema.tiomanParticipants)
        .values({
          id,
          activityId: id,
          partyId: id,
          name: id,
          email,
          priceMinor: 1000,
          depositMinor: 500,
          attendanceState: 'completed',
          completedAt: now,
          completedBy: operatorId,
        })
      await tx
        .insert(schema.tiomanOutcomes)
        .values({
          id,
          activityId: id,
          participantId: id,
          actorId: operatorId,
          outcome: 'complete',
          mutationKey: id,
          fingerprint: id,
          version: 2,
          attendanceConfirmed: true,
          reportConfirmed: false,
          visitDelivered: false,
          recordedAt: now,
        })
      await tx
        .insert(schema.tiomanEntitlements)
        .values({
          id,
          participantId: id,
          completedAt: now,
          normalizedEmail: email,
          claimDeadline: new Date(+now + 168 * 3600000),
          expiresAt: new Date(+now + 365 * 86400000),
          awardPoints: 10,
          basis: [],
          ruleSnapshot: {
            version: 'fixture-v1',
            activityKind: 'fun_dive',
            method: 'floor_per_allocation',
            expiryMonths: 12,
          },
        })
      if (!overlapSignup) return

      // Completion checked the individual before signup and still owns the calendar lock.
      assert.equal(await issueMatchedTiomanEntitlement(tx, id, new Date()), false)
      await signup()
      const firstPid = (await first.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      const secondPid = (await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      assert.notEqual(firstPid, secondPid)
      let finished = false
      verification = registering.transaction(t => claimTiomanAtVerification(t, id, id, new Date())).then(
        issued => ({ issued }),
        error => ({ error }),
      ).finally(() => { finished = true })
      // The baseline returns zero immediately. The fix must actually wait for this completion.
      // Release only after observing one of those outcomes, so scheduler timing cannot hide the race.
      let waiting = false
      const until = Date.now() + 5000
      while (!finished && !waiting && Date.now() < until) {
        waiting = (await first.query('SELECT $1 = ANY(pg_blocking_pids($2)) AS blocked', [firstPid, secondPid])).rows[0].blocked
        if (!finished && !waiting) await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.ok(finished || waiting, 'Could not establish the signup/completion interleaving')
    })
    if (overlapSignup) {
      const result = await verification
      if (result.error) throw result.error
      assert.equal(result.issued, 1, 'Verified signup must issue even when completion commits during its callback')
    } else {
      // Hold both backends just before the claim, so neither can finish before the other transaction begins.
      let ready = 0,
        release
      const barrier = new Promise((resolve) => {
        release = resolve
      })
      const race = (c) =>
        drizzle(c, { schema }).transaction(async (tx) => {
          if (++ready === 2) release()
          await barrier
          return claim(tx, id, id, new Date())
        })
      assert.deepEqual((await Promise.all([race(first), race(second)])).sort(), [0, 1])
    }
    const ledger = await db.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.customerId, id))
    assert.deepEqual(
      ledger.map((l) => [l.points, l.tiomanEntitlementId]),
      [[10, id]],
    )
  } finally {
    try {
      await first.query('BEGIN')
      await first.query('UPDATE tioman_entitlements SET issued_ledger_id=NULL, issued_customer_id=NULL WHERE id=$1', [
        id,
      ])
      await first.query('DELETE FROM points_ledger WHERE customer_id=$1', [id])
      await first.query('DELETE FROM tioman_entitlements WHERE id=$1', [id])
      await first.query('ALTER TABLE tioman_outcomes DISABLE TRIGGER tioman_cash_immutable')
      await first.query('DELETE FROM tioman_outcomes WHERE id=$1', [id])
      await first.query('ALTER TABLE tioman_outcomes ENABLE TRIGGER tioman_cash_immutable')
      for (const table of ['tioman_participants', 'tioman_parties', 'tioman_activities', 'customers', 'users'])
        await first.query('DELETE FROM ' + table + ' WHERE id=$1', [id])
      await first.query('DELETE FROM users WHERE id=$1', [id + '-instructor'])
      await first.query('COMMIT')
    } catch (e) {
      await first.query('ROLLBACK')
      throw e
    } finally {
      first.release()
      second.release()
      await pool.end()
    }
  }
}

for (const [kind, issued, originalRate, pointsAtCompletion, pointsAfterRefund] of [
  ['fun_dive', false, 1, 150, 140],
  ['fun_dive', true, 1, 150, 140],
  ['refresher', true, 3, 49, 46],
  ['other_course', false, 3, 49, 46],
])
  test(
    kind + ' source correction after completion ' +
      (issued ? 'reverses partly spent points' : 'reduces the award before claim'),
    async () => {
      await classFixture(
        async (f) => {
          const id = f.students[0],
            email = id + '@example.com'
          await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
          if (originalRate !== 1)
            await f.tx.insert(schema.settings).values({ key: 'points_rules', value: { earnRmPerPoint: originalRate } })
          await f.tx
            .update(schema.tiomanParticipants)
            .set({ priceMinor: 15150, depositMinor: 5000 })
            .where(eq(schema.tiomanParticipants.id, id))
          if (issued) await enroll(f, 0, email, new Date())
          const first = await f.pay([[0, 10075]])
          await f.pay([[0, 5075]])
          await complete(f, 0, { participantEmail: email })
          const [ent] = await f.tx.select().from(schema.tiomanEntitlements)
          assert.equal(ent.awardPoints, pointsAtCompletion)
          assert.equal(ent.ruleSnapshot.earnRmPerPoint, originalRate)
          // Refunds and later claims must keep the completion rate, even for a legacy snapshot.
          if (kind === 'fun_dive' && issued) {
            const legacyRule = { ...ent.ruleSnapshot }
            delete legacyRule.earnRmPerPoint
            await f.tx.update(schema.tiomanEntitlements).set({ ruleSnapshot: legacyRule })
              .where(eq(schema.tiomanEntitlements.id, ent.id))
          }
          await f.tx.insert(schema.settings).values({ key: 'points_rules', value: { earnRmPerPoint: 2 } })
            .onConflictDoUpdate({ target: schema.settings.key, set: { value: { earnRmPerPoint: 2 } } })
          if (issued)
            await f.tx
              .insert(schema.pointsLedger)
              .values({
                id: randomUUID(),
                customerId: id,
                sourceLotId: ent.issuedLedgerId,
                type: 'redeemed',
                points: -(pointsAfterRefund + 1),
              })
          const [source] = await f.tx
            .select()
            .from(schema.tiomanAllocations)
            .where(eq(schema.tiomanAllocations.transferId, first.transactionId))
          const fields = {
            activityId: f.activityId,
            participantId: id,
            expectedVersion: await f.version(),
            mutationKey: randomUUID(),
            allocationId: source.id,
            bankDate: '2025-06-01',
            amount: '10',
            reason: 'Agreed correction after delivery',
            completedCorrection: 'on',
          }
          const refund = require('../../src/lib/tioman-payment-actions.ts').recordTiomanRefund
          const result = await refund(form(fields))
          assert.equal(result.status, 'saved', JSON.stringify(result))
          assert.deepEqual(await refund(form(fields)), result)
          const [updated] = await f.tx.select().from(schema.tiomanEntitlements)
          assert.equal(updated.awardPoints, pointsAfterRefund)
          assert.equal(updated.basis.find((s) => s.allocationId === source.id).netMinor, 9075)
          assert.equal(+updated.claimDeadline, +ent.claimDeadline)
          const account = await f.account(0)
          assert.deepEqual(
            [account.feeMinor, account.netReceivedMinor, account.attendanceState],
            [14150, 14150, 'completed'],
          )
          if (!issued) {
            await enroll(f, 0, email, new Date())
            const { claimEligibleTiomanAwards: claim } = require('../../src/lib/tioman-rewards.ts')
            await claim(f.tx, id, id, new Date())
          }
          const lots = await f.tx.select().from(schema.pointsLedger)
          assert.deepEqual(
            lots.filter((l) => l.type === 'earned').map((l) => l.points),
            [issued ? pointsAtCompletion : pointsAfterRefund],
          )
          assert.deepEqual(
            lots.filter((l) => l.type === 'reversed').map((l) => [l.points, l.sourceLotId]),
            issued ? [[pointsAfterRefund - pointsAtCompletion, ent.issuedLedgerId]] : [],
          )
        },
        { kind },
      )
    },
  )

test('cash already returned before fun-dive completion is excluded per original allocation', async () => {
  await classFixture(
    async (f) => {
      const id = f.students[0]
      await f.tx.insert(schema.settings).values({ key: 'tioman_rewards', value: policy })
      await f.tx
        .update(schema.tiomanParticipants)
        .set({ priceMinor: 15150, depositMinor: 5000 })
        .where(eq(schema.tiomanParticipants.id, id))
      const first = await f.pay([[0, 10075]])
      await f.pay([[0, 5075]])
      const { recordTiomanCancellation, recordTiomanRefund } = require('../../src/lib/tioman-payment-actions.ts')
      const fields = async () => ({
        activityId: f.activityId,
        participantId: id,
        expectedVersion: await f.version(),
        mutationKey: randomUUID(),
      })
      assert.equal(
        (
          await recordTiomanCancellation(
            form({
              ...(await fields()),
              cause: 'partial_delivery',
              resolution: 'refund',
              revisedValue: '141.50',
              reason: 'Shortened fun dive',
            }),
          )
        ).status,
        'saved',
      )
      const [source] = await f.tx
        .select()
        .from(schema.tiomanAllocations)
        .where(eq(schema.tiomanAllocations.transferId, first.transactionId))
      assert.equal(
        (
          await recordTiomanRefund(
            form({
              ...(await fields()),
              amount: '10',
              bankDate: '2025-03-02',
              allocationId: source.id,
              reason: 'Returned to original sponsor',
            }),
          )
        ).status,
        'saved',
      )
      await complete(f)
      const [ent] = await f.tx.select().from(schema.tiomanEntitlements)
      assert.equal(ent.awardPoints, 140)
      assert.deepEqual(
        ent.basis.find((s) => s.allocationId === source.id),
        {
          allocationId: source.id,
          transferId: first.transactionId,
          currency: 'MYR',
          rateToMyr: '1',
          paidMinor: 10075,
          refundedMinor: 1000,
          netMinor: 9075,
          points: 90,
        },
      )
    },
    { kind: 'fun_dive' },
  )
})
