const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { eq } = require('drizzle-orm')
const schema = require('../../src/db/schema.ts')
const { classFixture, form, actor } = require('../support/tioman-class-fixture.cjs')

test('only a verified third deposit reprices the class, preserving each source receipt', async () => {
  await classFixture(async ({ tx, students, pay, account }) => {
    const mei = await pay([
      [0, 85000],
      [1, 85000],
    ])
    assert.deepEqual(await Promise.all([0, 1].map(async (i) => (await account(i)).outstandingMinor)), [85000, 85000])
    const receipt = () => tx.select().from(schema.tiomanReceipts).where(eq(schema.tiomanReceipts.id, mei.receiptId))
    const original = await receipt()
    await pay([[2, 69999]])
    assert.equal((await account(0)).feeMinor, 170000)
    await pay([[2, 1]])
    const amounts = await Promise.all([0, 1, 2].map(account))
    assert.deepEqual(
      amounts.map((row) => row.outstandingMinor),
      [55000, 55000, 70000],
    )
    assert.deepEqual(
      amounts.map((row) => row.feeMinor),
      [140000, 140000, 140000],
    )
    assert.deepEqual(
      amounts.map((row) => row.grossReceivedMinor),
      [85000, 85000, 70000],
    )
    assert.deepEqual(await receipt(), original)
    const changes = await tx.select().from(schema.tiomanPriceChanges)
    assert.deepEqual(changes.map((r) => r.participantId).sort(), students.slice(0, 2).sort())
  })
})

test('a paid-in-full original student is owed RM300 and keeps their payment history', async () => {
  await classFixture(async ({ pay, account }) => {
    await pay([
      [0, 170000],
      [1, 85000],
    ])
    await pay([[2, 70000]])
    const a = await account(0)
    assert.deepEqual(
      [a.feeMinor, a.grossReceivedMinor, a.actualRefundsMinor, a.outstandingMinor, a.refundDueMinor],
      [140000, 170000, 0, 0, 30000],
    )
  })
})

test('a third deposit leaves completed fees and individual invoices intact', async () => {
  await classFixture(async ({ tx, activityId, students, pay, account, version }) => {
    await pay([[0,170000],[1,170000]])
    const { recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
    for (const participantId of students.slice(0,2)) {
      const result = await recordTiomanOutcome(form({
        activityId, participantId, expectedVersion:await version(), mutationKey:randomUUID(),
        outcome:'complete', attendanceConfirmed:'on',
      }))
      assert.equal(result.status,'saved',JSON.stringify(result))
    }
    const documents = () => tx.select({snapshot:schema.tiomanOutcomes.documentSnapshot})
      .from(schema.tiomanOutcomes).where(eq(schema.tiomanOutcomes.activityId,activityId)).orderBy(schema.tiomanOutcomes.id)
    const before = await documents()
    assert.equal(before.length,2)
    assert.deepEqual(before.map(d=>d.snapshot.totalMinor),[170000,170000])
    await pay([[2,70000]])
    for (const i of [0,1]) {
      const original = await account(i)
      assert.equal(original.feeMinor,170000)
      assert.equal(original.refundDueMinor,0)
    }
    assert.deepEqual(await documents(),before)
  })
})

test('a payer receipt exposes only the funded names and amounts to its verified owner or Iris', async () => {
  await classFixture(async ({ tx, pay, students }) => {
    const verified = randomUUID(),
      other = randomUUID()
    await tx.insert(schema.users).values([
      {
        id: verified,
        email: 'mei.receipt@example.com',
        emailVerified: new Date(),
      },
      { id: other, email: 'classmate@example.com', emailVerified: new Date() },
    ])
    await tx
      .update(schema.tiomanParticipants)
      .set({ email: 'classmate@example.com' })
      .where(eq(schema.tiomanParticipants.id, students[0]))
    const paid = await pay(
      [
        [0, 85000],
        [1, 85000],
      ],
      { payerEmail: 'Mei.Receipt@example.com' },
    )
    const { readTiomanReceipt } = require('../../src/lib/tioman-documents.ts')
    const receipt = (viewer) => readTiomanReceipt(tx, viewer, paid.receiptId)
    const result = await receipt({ id: verified, role: 'customer' })
    assert.deepEqual(
      result.lines,
      [
        { name: 'Student 0', amountMinor: 85000 },
        { name: 'Student 1', amountMinor: 85000 },
      ].sort((a, b) => students[Number(a.name.slice(-1))].localeCompare(students[Number(b.name.slice(-1))])),
    )
    assert.match(result.number, /^RCT-[A-F0-9]{20}$/)
    assert.equal(result.totalMinor, 170000)
    assert.equal(result.payerName, 'Mei')
    assert.deepEqual(await receipt({ id: actor, role: 'instructor' }), result)
    assert.equal(await receipt({ id: other, role: 'customer' }), null)
    assert.equal(await receipt({}), null)
    assert.deepEqual(
      Object.keys(result).sort(),
      ['receiptId', 'number', 'payerName', 'reference', 'bankDate', 'totalMinor', 'lines'].sort(),
    )
    await tx.update(schema.users).set({ email: 'new.mail@example.com' }).where(eq(schema.users.id, verified))
    await tx.update(schema.users).set({ email: 'mei.receipt@example.com' }).where(eq(schema.users.id, other))
    assert.deepEqual(await receipt({ id: verified, role: 'customer' }), result)
    assert.equal(await receipt({ id: other, role: 'customer' }), null)
  })
})

test('a RM200 fun dive retains its agreed RM60 on withdrawal, and refunds the supplier cancellation in full', async () => {
  await classFixture(
    async ({ activityId, students, pay, account, version }) => {
      await pay([
        [0, 20000],
        [1, 20000],
        [2, 20000],
      ])
      const { recordTiomanCancellation: cancel } = require('../../src/lib/tioman-payment-actions.ts')
      const input = async (i, cause, extra = {}) => ({
        activityId,
        participantId: students[i],
        expectedVersion: await version(),
        mutationKey: randomUUID(),
        cause,
        resolution: 'refund',
        reason: 'Agreed with diver',
        rate: 'keep',
        ...extra,
      })
      const withdrawal = await input(0, 'diver_withdrawal')
      const saved = await cancel(form(withdrawal))
      assert.equal(saved.status, 'saved')
      assert.deepEqual(await cancel(form(withdrawal)), saved)
      assert.equal((await cancel(form({ ...withdrawal, reason: 'Other' }))).field, 'mutationKey')
      const a = await account(0)
      assert.deepEqual(
        [a.deliveryState, a.feeMinor, a.actualRefundsMinor, a.refundDueMinor, a.outstandingMinor],
        ['withdrawn', 6000, 0, 14000, 0],
      )
      assert.equal((await cancel(form(await input(1, 'supplier_cancelled')))).status, 'saved')
      assert.equal((await account(1)).refundDueMinor, 20000)
      assert.equal((await cancel(form(await input(2, 'partial_delivery', { revisedValue: '80' })))).status, 'saved')
      assert.equal((await account(2)).refundDueMinor, 12000)
    },
    { kind: 'fun_dive' },
  )
})

test('withdrawal after repricing resolves conflicting deposits and protects a settled classmate', async () => {
  await classFixture(async ({ activityId, students, pay, account, version }) => {
    await pay([
      [0, 170000],
      [1, 85000],
      [2, 70000],
    ])
    const { recordTiomanCancellation: cancel } = require('../../src/lib/tioman-payment-actions.ts')
    const withdrawal = {
      activityId,
      participantId: students[1],
      expectedVersion: await version(),
      mutationKey: randomUUID(),
      cause: 'diver_withdrawal',
      resolution: 'refund',
      rate: 'tier',
      reason: 'Customer agreed',
    }
    assert.equal((await cancel(form(withdrawal))).field, 'retainedDeposit')
    assert.equal((await cancel(form({ ...withdrawal, retainedDeposit: '851' }))).field, 'retainedDeposit')
    assert.equal((await cancel(form({ ...withdrawal, retainedDeposit: '700' }))).status, 'saved')
    assert.equal((await account(1)).refundDueMinor, 15000)
    assert.equal((await account(0)).feeMinor, 140000)
    assert.equal((await account(2)).feeMinor, 170000)
  })
})

test('rescheduling a missed dive or interrupted course keeps the original participant and verified cash', async () => {
  for (const kind of ['fun_dive', 'open_water']) {
    await classFixture(
      async ({ activityId, students, pay, account, version, tx }) => {
        const { recordTiomanCancellation: cancel } = require('../../src/lib/tioman-payment-actions.ts')
        const { tiomanRosterSize } = require('../../src/lib/tioman-bookings.ts')
        const minor = kind === 'fun_dive' ? 20000 : 170000
        await pay([[0, minor]])
        const before = await account(0)
        const input = {
          activityId,
          participantId: students[0],
          mutationKey: randomUUID(),
          expectedVersion: await version(),
          cause: kind === 'fun_dive' ? 'partial_delivery' : 'interrupted_course',
          resolution: 'reschedule',
          reason: 'Weather',
        }
        assert.equal((await cancel(form({ ...input, expectedVersion: 1 }))).status, 'stale')
        assert.equal((await cancel(form(input))).status, 'saved')
        const after = await account(0)
        assert.equal(after.deliveryState, 'reschedule_required')
        assert.equal(after.netReceivedMinor, before.netReceivedMinor)
        assert.equal(after.feeMinor, before.feeMinor)
        assert.equal(after.refundDueMinor, 0)
        assert.equal(after.placeSecuredAt, null)
        const prematureRefund = await cancel(form({...input,mutationKey:randomUUID(),expectedVersion:await version(),
          cause:'supplier_cancelled',resolution:'refund'}))
        assert.deepEqual(prematureRefund,{status:'invalid',field:'alreadyDelivered'})
        assert.equal(await tiomanRosterSize(tx, activityId), 2)
        assert.equal((await account(1)).deliveryState, 'active')
      },
      { kind },
    )
  }
})

test('two paid students complete individually and a third needs a paid return visit', async () => {
  await classFixture(async ({ activityId, students, pay, version, tx }) => {
    await pay([
      [0, 170000],
      [1, 170000],
      [2, 140000],
    ])
    const { recordTiomanOutcome: outcome } = require('../../src/lib/tioman-payment-actions.ts')
    const input = async (i, action, extra = {}) => ({
      activityId,
      participantId: students[i],
      expectedVersion: await version(),
      mutationKey: randomUUID(),
      outcome: action,
      attendanceConfirmed: 'on',
      ...extra,
    })
    const a = await input(0, 'complete')
    assert.equal((await outcome(form({ ...a, attendanceConfirmed: '' }))).field, 'attendanceConfirmed')
    // Two original overpayments must be refunded first, so the pending refund blocks attendance completion.
    assert.equal((await outcome(form(a))).field, 'refundDue')
    const c = await input(2, 'needs_return')
    assert.equal((await outcome(form(c))).status, 'saved')
    const { readTiomanCompletion } = require('../../src/lib/tioman-completion.ts')
    assert.equal(await readTiomanCompletion(tx, students[2]), null)
    assert.equal((await outcome(form(await input(2, 'complete')))).field, 'visit')
  })
})

test('receipt or date alone never creates completion; verified attendance is individually immutable', async () => {
  await classFixture(
    async ({ activityId, students, pay, version, tx }) => {
      await pay([
        [0, 20000],
        [1, 20000],
      ])
      const { recordTiomanOutcome: outcome } = require('../../src/lib/tioman-payment-actions.ts')
      const { readTiomanCompletion } = require('../../src/lib/tioman-completion.ts')
      assert.equal(await readTiomanCompletion(tx, students[0]), null)
      const readAccount = (i) => require('../../src/lib/tioman-finance.ts').readTiomanAccount(tx, students[i])
      const make = async (i, action) => ({
        activityId,
        participantId: students[i],
        expectedVersion: await version(),
        mutationKey: randomUUID(),
        outcome: action,
        attendanceConfirmed: 'on',
      })
      const a = await make(0, 'complete')
      const saved = await outcome(form(a))
      assert.equal(saved.status, 'saved')
      assert.deepEqual(await outcome(form(a)), saved)
      const eligible = await readTiomanCompletion(tx, students[0])
      assert.equal(eligible.participantId, students[0])
      assert.equal(eligible.allocations[0].netMinor, 20000)
      assert.equal((await outcome(form(await make(1, 'no_show')))).status, 'saved')
      assert.equal(await readTiomanCompletion(tx, students[1]), null)
      assert.equal((await outcome(form(await make(1, 'complete')))).field, 'attendanceState')
      assert.equal((await outcome(form(await make(2, 'complete')))).field, 'outstanding')
      const { recordTiomanCancellation: cancel } = require('../../src/lib/tioman-payment-actions.ts')
      const consent = {
        activityId,
        participantId: students[1],
        expectedVersion: await version(),
        mutationKey: randomUUID(),
        cause: 'no_show_reschedule',
        resolution: 'reschedule',
        reason: 'Customer and Iris agreed to a replacement',
      }
      assert.equal((await cancel(form(consent))).status, 'saved')
      assert.equal((await readAccount(1)).netReceivedMinor, 20000)
      assert.equal((await readAccount(1)).attendanceState, 'pending')
      assert.equal((await readAccount(1)).deliveryState, 'reschedule_required')
      assert.equal((await outcome(form(await make(1, 'complete')))).field, 'visit')
    },
    { kind: 'fun_dive' },
  )
})

test('a charged course visit settles separately and only delivered attendance closes the third individual', async () => {
  await classFixture(async ({ activityId, students, pay, account, version, tx }) => {
    const {
      recordTiomanOutcome: outcome,
      recordTiomanCancellation: cancel,
    } = require('../../src/lib/tioman-payment-actions.ts')
    const { completeTiomanParticipant, readTiomanCompletion } = require('../../src/lib/tioman-completion.ts')
    const { IRIS_INSTRUCTOR_ID } = require('../../src/lib/instructor-availability.ts')
    const input = async (i, action, extra = {}) => ({
      activityId,
      participantId: students[i],
      expectedVersion: await version(),
      mutationKey: randomUUID(),
      outcome: action,
      attendanceConfirmed: 'on',
      ...extra,
    })
    await assert.rejects(completeTiomanParticipant(tx, students[0], await version(), actor), /attendanceConfirmed/)
    await pay([
      [0, 140000],
      [1, 140000],
      [2, 140000],
    ])
    const a = await outcome(form(await input(0, 'complete')))
    const b = await outcome(form(await input(1, 'complete')))
    assert.equal(a.status, 'saved')
    assert.equal(b.status, 'saved')
    assert.notEqual(a.outcomeId, b.outcomeId)
    assert.equal(
      (
        await cancel(
          form({
            activityId,
            participantId: students[0],
            expectedVersion: await version(),
            mutationKey: randomUUID(),
            cause: 'supplier_cancelled',
            resolution: 'refund',
            reason: 'Already completed',
          }),
        )
      ).field,
      'attendanceState',
    )
    assert.equal((await outcome(form(await input(2, 'needs_return')))).status, 'saved')
    const schedule = await input(2, 'schedule_visit', {
      startDay: '2025-05-01',
      endDay: '2025-05-01',
      instructorId: IRIS_INSTRUCTOR_ID,
      shop: 'Second shop',
      charge: '150',
      shopConfirmed: 'on',
      instructorConfirmed: 'on',
    })
    assert.equal((await outcome(form({ ...schedule, charge: '0' }))).field, 'charge')
    assert.equal((await outcome(form(schedule))).status, 'saved')
    assert.equal((await account(2)).outstandingMinor, 15000)
    assert.equal((await account(2)).visitChargesMinor, 15000)
    assert.equal((await outcome(form(await input(2, 'complete', { visitDelivered: 'on' })))).field, 'outstanding')
    await pay([[2, 15000]], { bankDate: '2025-05-01' })
    assert.equal((await outcome(form(await input(2, 'complete')))).field, 'visitDelivered')
    assert.equal(await readTiomanCompletion(tx, students[2]), null)
    const c = await outcome(form(await input(2, 'complete', { visitDelivered: 'on' })))
    assert.equal(c.status, 'saved')
    const all = await Promise.all(students.map((id) => readTiomanCompletion(tx, id)))
    assert.deepEqual(
      all.map((fact) => fact.allocations.reduce((s, line) => s + line.netMinor, 0)),
      [140000, 140000, 155000],
    )
    assert.ok(all.every((fact) => fact.allocations.every((line) => line.currency === 'MYR' && line.rateToMyr === '1')))
    assert.deepEqual(
      all.map((fact) => fact.completedAt.toISOString()),
      [a.completedAt, b.completedAt, c.completedAt],
    )
  })
})

test('future, late-payment and unconfirmed delegated attendance cannot complete', async () => {
  await classFixture(
    async ({ activityId, students, pay, version, tx }) => {
      const { recordTiomanOutcome: outcome } = require('../../src/lib/tioman-payment-actions.ts')
      const input = async (extra = {}) =>
        form({
          activityId,
          participantId: students[0],
          expectedVersion: await version(),
          mutationKey: randomUUID(),
          outcome: 'complete',
          attendanceConfirmed: 'on',
          ...extra,
        })
      await pay([[0, 20000]], { bankDate: '2025-04-02' })
      assert.equal((await outcome(await input())).field, 'paymentAtStart')
      const delegate = randomUUID()
      await tx.insert(schema.tiomanInstructors).values({ id: delegate, name: 'Other' })
      await tx
        .update(schema.tiomanActivities)
        .set({ instructorId: delegate })
        .where(eq(schema.tiomanActivities.id, activityId))
      assert.equal((await outcome(await input())).field, 'reportConfirmed')
      await tx
        .update(schema.tiomanActivities)
        .set({ startDay: '2099-05-01', endDay: '2099-05-03' })
        .where(eq(schema.tiomanActivities.id, activityId))
      assert.equal((await outcome(await input({ reportConfirmed: 'on' }))).field, 'endDay')
    },
    { kind: 'fun_dive' },
  )
})

test('weather replacement keeps the deposit, checks both calendars, and supports a later charged lesson', async () => {
  await classFixture(async ({ activityId, students, pay, account, version, tx, client }) => {
    const { recordTiomanCancellation, recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
    const {
      checkInstructorDates,
      checkDepartureDates,
      IRIS_INSTRUCTOR_ID,
    } = require('../../src/lib/instructor-availability.ts')
    const { auditTiomanCash } = require('../support/tioman-financial-audit.cjs')
    const activity = await tx.select().from(schema.tiomanActivities).where(eq(schema.tiomanActivities.id, activityId))
    const submit = async (action, fields) =>
      action(
        form({
          activityId,
          participantId: students[0],
          mutationKey: randomUUID(),
          expectedVersion: await version(),
          ...fields,
        }),
      )
    const schedule = (day, charge) =>
      submit(recordTiomanOutcome, {
        outcome: 'schedule_visit',
        instructorId: IRIS_INSTRUCTOR_ID,
        shop: 'Return shop',
        startDay: day,
        endDay: day,
        charge,
        instructorConfirmed: 'on',
        shopConfirmed: 'on',
      })
    await pay([[0, 85000]])
    assert.equal(
      (
        await submit(recordTiomanCancellation, {
          cause: 'interrupted_course',
          resolution: 'reschedule',
          rate: 'keep',
          reason: 'Weather',
        })
      ).status,
      'saved',
    )
    assert.equal((await schedule('2025-04-26', '0')).status, 'saved')
    const secondWeather = {
      activityId,
      participantId: students[0],
      mutationKey: randomUUID(),
      expectedVersion: await version(),
      cause: 'interrupted_course',
      resolution: 'reschedule',
      reason: 'Replacement also weathered out',
    }
    const movedAgain = await recordTiomanCancellation(form(secondWeather))
    assert.equal(movedAgain.status, 'saved')
    assert.deepEqual(await recordTiomanCancellation(form(secondWeather)), movedAgain)
    assert.equal(
      (
        await recordTiomanCancellation(
          form({
            ...secondWeather,
            expectedVersion: await version(),
            mutationKey: randomUUID(),
          }),
        )
      ).field,
      'deliveryState',
    )
    const released = await checkInstructorDates(tx, {
      instructorId: IRIS_INSTRUCTOR_ID,
      startDay: '2025-04-26',
      endDay: '2025-04-26',
    })
    assert.equal(released.length, 0)
    assert.equal((await account(0)).netReceivedMinor, 85000)
    assert.equal((await schedule('2025-05-01', '0')).status, 'saved')
    assert.equal((await account(0)).outstandingMinor, 85000)
    const conflicts = await checkInstructorDates(tx, {
      instructorId: IRIS_INSTRUCTOR_ID,
      startDay: '2025-05-01',
      endDay: '2025-05-01',
    })
    assert.equal(conflicts.length, 1)
    const launch = await checkDepartureDates(tx, {
      id: randomUUID(),
      status: 'open',
      salesMode: 'scheduled',
      travelStart: new Date('2025-05-01T00:00:00Z'),
      travelEnd: new Date('2025-05-02T00:00:00Z'),
      departureTimezone: 'Asia/Kuala_Lumpur',
    })
    assert.equal(launch.status, 'conflict')
    await pay([[0, 85000]], { bankDate: '2025-05-01' })
    assert.equal(
      (
        await submit(recordTiomanOutcome, {
          outcome: 'needs_return',
          attendanceConfirmed: 'on',
          visitDelivered: 'on',
        })
      ).status,
      'saved',
    )
    assert.equal((await schedule('2025-06-01', '150')).status, 'saved')
    await pay([[0, 15000]], { bankDate: '2025-05-20' })
    assert.equal((await account(0)).outstandingMinor, 0)
    const done = await submit(recordTiomanOutcome, {
      outcome: 'complete',
      attendanceConfirmed: 'on',
      visitDelivered: 'on',
    })
    assert.equal(done.status, 'saved')
    const [original] = await tx.select().from(schema.tiomanActivities).where(eq(schema.tiomanActivities.id, activityId))
    assert.equal(original.startDay, activity[0].startDay)
    assert.equal(original.endDay, activity[0].endDay)
    const audit = await auditTiomanCash(client, activityId, new Map(students.map((id, i) => [id, 'ABC'[i]])))
    assert.deepEqual(
      audit.map((t) => t.totalMinor),
      [85000, 85000, 15000],
    )
  })
})

test('completion records only the named diver’s optional email and commits valid attendance with no address', async () => {
  await classFixture(
    async ({ activityId, students, pay, version, tx }) => {
      const { recordTiomanOutcome: outcome } = require('../../src/lib/tioman-payment-actions.ts')
      const { readTiomanCompletion } = require('../../src/lib/tioman-completion.ts')
      await pay([
        [0, 20000],
        [1, 20000],
        [2, 20000],
      ])
      await tx
        .update(schema.tiomanParticipants)
        .set({ email: 'prior@example.com' })
        .where(eq(schema.tiomanParticipants.id, students[1]))
      const make = async (i) => ({
        activityId,
        participantId: students[i],
        expectedVersion: await version(),
        mutationKey: randomUUID(),
        outcome: 'complete',
        attendanceConfirmed: 'on',
      })
      const first = await make(0)
      const bad = await outcome(form({ ...first, participantEmail: 'not-an-email' }))
      assert.deepEqual(bad, { status: 'invalid', field: 'participantEmail' })
      assert.equal(await readTiomanCompletion(tx, students[0]), null)
      const fresh = { ...first, participantEmail: '  own@example.com  ', confirmedParticipantEmail:'own@example.com' }
      for (const confirmedParticipantEmail of ['', 'stale@example.com']) {
        assert.equal((await outcome(form({...fresh, confirmedParticipantEmail}))).field,'confirmedParticipantEmail')
        assert.equal(await readTiomanCompletion(tx,students[0]),null)
      }
      const original = await outcome(form(fresh))
      assert.equal(original.status, 'saved')
      assert.deepEqual(await outcome(form(fresh)), original)
      assert.equal((await outcome(form({ ...fresh, participantEmail: 'different@example.com' }))).field, 'mutationKey')
      assert.equal((await outcome(form({ ...(await make(1)), participantEmail: '' }))).field, 'confirmedParticipantEmail')
      assert.equal((await outcome(form({ ...(await make(1)), confirmedParticipantEmail:'prior@example.com' }))).status, 'saved')
      assert.equal((await outcome(form(await make(2)))).status, 'saved')
      const facts = await Promise.all(students.map((id) => readTiomanCompletion(tx, id)))
      assert.deepEqual(
        facts.map((fact) => fact.email),
        ['own@example.com', 'prior@example.com', null],
      )
    },
    { kind: 'fun_dive' },
  )
})

test('missing a prepaid charged return leaves its agreed charge and cash in place', async () => {
  await classFixture(async ({ activityId, students, pay, account, version, tx }) => {
    const { recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
    const { readTiomanCompletion } = require('../../src/lib/tioman-completion.ts')
    const { IRIS_INSTRUCTOR_ID } = require('../../src/lib/instructor-availability.ts')
    const outcome = async (action, extra = {}) =>
      recordTiomanOutcome(
        form({
          activityId,
          participantId: students[0],
          expectedVersion: await version(),
          mutationKey: randomUUID(),
          outcome: action,
          attendanceConfirmed: 'on',
          ...extra,
        }),
      )
    await pay([[0, 170000]])
    assert.equal((await outcome('needs_return')).status, 'saved')
    assert.equal(
      (
        await outcome('schedule_visit', {
          startDay: '2025-05-01',
          endDay: '2025-05-01',
          instructorId: IRIS_INSTRUCTOR_ID,
          shop: 'Return shop',
          charge: '150',
          shopConfirmed: 'on',
          instructorConfirmed: 'on',
        })
      ).status,
      'saved',
    )
    await pay([[0, 15000]], { bankDate: '2025-05-01' })
    const { recordTiomanCancellation } = require('../../src/lib/tioman-payment-actions.ts')
    const supplier = async () =>
      recordTiomanCancellation(
        form({
          activityId,
          participantId: students[0],
          expectedVersion: await version(),
          mutationKey: randomUUID(),
          cause: 'supplier_cancelled',
          resolution: 'refund',
          reason: 'Return lesson cancelled',
        }),
      )
    assert.deepEqual(await supplier(), {
      status: 'invalid',
      field: 'alreadyDelivered',
    })
    assert.equal((await outcome('no_show')).status, 'saved')
    assert.deepEqual(await supplier(), {
      status: 'invalid',
      field: 'alreadyDelivered',
    })
    const after = await account(0)
    assert.deepEqual(
      [after.attendanceState, after.feeMinor, after.netReceivedMinor, after.refundDueMinor],
      ['no_show', 185000, 185000, 0],
    )
    assert.equal(await readTiomanCompletion(tx, students[0]), null)
  })
})

test('recorded no-show protects original shop, dates and instructor but allows later capacity edits', async () => {
  await classFixture(
    async ({ activityId, students, version, tx }) => {
      const { recordTiomanOutcome: outcome } = require('../../src/lib/tioman-payment-actions.ts')
      const { saveTiomanBooking: booking } = require('../../src/lib/tioman-booking-actions.ts')
      const { IRIS_INSTRUCTOR_ID } = require('../../src/lib/instructor-availability.ts')
      assert.equal(
        (
          await outcome(
            form({
              activityId,
              participantId: students[0],
              expectedVersion: await version(),
              mutationKey: randomUUID(),
              outcome: 'no_show',
            }),
          )
        ).status,
        'saved',
      )
      const base = {
        mode: 'reschedule',
        activityId,
        partyId: students[1],
        mutationKey: randomUUID(),
        expectedVersion: await version(),
        capacity: 5,
        instructorId: IRIS_INSTRUCTOR_ID,
        startDay: '2025-04-01',
        endDay: '2025-04-03',
        shop: 'Local rehearsal',
        instructorConfirmed: 'on',
        shopConfirmed: 'on',
      }
      const delegate = randomUUID()
      await tx.insert(schema.tiomanInstructors).values({ id: delegate, name: 'Different instructor' })
      for (const changed of [
        { shop: 'Different shop' },
        { endDay: '2025-04-05' },
        { startDay: '2025-04-02' },
        { instructorId: delegate },
      ]) {
        assert.deepEqual(await booking(form({ ...base, ...changed })), {
          status: 'invalid',
          field: 'attendanceHistory',
        })
      }
      assert.equal((await booking(form(base))).status, 'saved')
      assert.equal(
        (await tx.select().from(schema.tiomanActivities).where(eq(schema.tiomanActivities.id, activityId)))[0].capacity,
        5,
      )
    },
    { kind: 'fun_dive' },
  )
})
