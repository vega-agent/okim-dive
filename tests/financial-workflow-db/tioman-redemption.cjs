const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { eq } = require('drizzle-orm')
const schema = require('../../src/db/schema.ts')
const { classFixture, form } = require('../support/tioman-class-fixture.cjs')

test('an issued course lot pays only the overseas final instalment, once and before cash', async () => {
  await classFixture(async ({ tx, client, activityId, students, pay, version }) => {
    await client.query("SET LOCAL TIME ZONE 'Asia/Kuala_Lumpur'")
    const started = Date.now()
    const { updateSettings } = require('../../src/lib/trip-actions.ts')
    const { redeemPoints } = require('../../src/lib/portal-actions.ts')
    const { readLockedPaymentFacts } = require('../../src/lib/payment-queries.ts')
    const { recordTiomanOutcome } = require('../../src/lib/tioman-payment-actions.ts')
    const customerId = students[0],
      email = customerId + '@example.com'
    await tx.insert(schema.settings).values([
      { key: 'tioman_rewards', value: { version: 'fixture', expiryMonths: 12, open_water: 800 } },
      { key: 'points_rules', value: { redeemValue: 0.05, capPct: 20 } },
    ])
    await tx.insert(schema.users).values({ id: customerId, email, emailVerified: new Date() })
    await tx.insert(schema.customers).values({ id: customerId, userId: customerId, email, name: 'Graduate' })
    await pay([[0, 170000]], { payerEmail: 'sponsor@example.com' })
    const outcome = await recordTiomanOutcome(
      form({
        activityId,
        participantId: customerId,
        expectedVersion: await version(),
        outcome: 'complete',
        attendanceConfirmed: 'on',
        mutationKey: randomUUID(),
        participantEmail: email,
        confirmedParticipantEmail: email,
      }),
    )
    assert.equal(outcome.status, 'saved')
    const [earned] = await tx
      .select()
      .from(schema.pointsLedger)
      .where(eq(schema.pointsLedger.customerId, customerId))
    assert.equal(earned.points, 800)
    assert.ok(earned.createdAt.getTime() >= started && earned.createdAt.getTime() <= Date.now(),
      'Award ledger timestamp must reflect the issuance instant')

    const { readIssuedTiomanLots } = require('../../src/lib/tioman-issued-lots.ts')
    const origins = (rows) => readIssuedTiomanLots(tx, rows)
    const unlinkedId = randomUUID(),
      otherId = randomUUID()
    const [unlinked] = await tx
      .insert(schema.pointsLedger)
      .values({
        id: unlinkedId,
        customerId,
        type: 'earned',
        points: 999,
        expiresAt: new Date('2099-01-01Z'),
      })
      .returning()
    assert.deepEqual([...(await origins([earned, unlinked])).kindByLot], [[earned.id, 'open_water']])
    await tx.insert(schema.customers).values({ id: otherId, name: 'Other', email: otherId + '@example.com' })
    const source = eq(schema.tiomanEntitlements.id, earned.tiomanEntitlementId)
    await tx.update(schema.tiomanEntitlements).set({ issuedCustomerId: otherId }).where(source)
    assert.equal((await origins([earned])).entitlementIds.size, 0)
    await tx
      .update(schema.tiomanEntitlements)
      .set({ issuedCustomerId: customerId, issuedLedgerId: unlinkedId })
      .where(source)
    assert.equal((await origins([earned, unlinked])).entitlementIds.size, 0)
    await tx.update(schema.tiomanEntitlements).set({ issuedLedgerId: earned.id }).where(source)

    const holder = eq(schema.customers.id, customerId)
    await tx.update(schema.customers).set({ mergedInto: otherId }).where(holder)
    assert.equal((await origins([earned])).entitlementIds.size, 0, 'merged customer')
    await tx.update(schema.customers).set({ mergedInto: null, userId: null }).where(holder)
    assert.equal((await origins([earned])).entitlementIds.size, 0, 'unlinked customer')
    await tx.update(schema.customers).set({ userId: customerId }).where(holder)
    const user = eq(schema.users.id, customerId)
    await tx.update(schema.users).set({ emailVerified: null }).where(user)
    assert.equal((await origins([earned])).entitlementIds.size, 0, 'unverified account')
    await tx.update(schema.users).set({ emailVerified: new Date() }).where(user)

    const tripId = randomUUID()
    await tx.insert(schema.trips).values({
      id: tripId,
      slug: tripId,
      titleEn: 'Overseas',
      titleZh: '海外',
      priceAmount: '1000',
      depositValue: '300',
      status: 'open',
      travelStart: new Date('2099-01-01Z'),
      travelEnd: new Date('2099-01-05Z'),
    })
    async function book() {
      const id = randomUUID()
      const [booking] = await tx
        .insert(schema.bookings)
        .values({
          id,
          customerId,
          productId: tripId,
          declarations: {},
          originalPriceAmount: '1000',
          currency: 'MYR',
          depositAmount: '300',
          balanceAmount: '700',
          departureTimezone: 'Asia/Kuala_Lumpur',
        })
        .returning()
      await tx.insert(schema.bookingStages).values([
        {
          id: id + '-deposit',
          bookingId: id,
          kind: 'deposit',
          position: 1,
          amount: '300',
          dueDate: '2098-01-01',
        },
        {
          id: id + '-final',
          bookingId: id,
          kind: 'final',
          position: 3,
          amount: '700',
          dueDate: '2098-12-01',
        },
      ])
      return booking
    }
    const primary = await book(),
      second = await book(),
      withCash = await book()
    await tx
      .insert(schema.payments)
      .values({ id: randomUUID(), bookingId: withCash.id, kind: 'deposit', amount: '300', currency: 'MYR' })
    const request = (id) =>
      form({
        bookingId: id,
        points: 800,
        expectedRevision: 0,
        expectedDiscountMinor: 4000,
        operationKey: randomUUID(),
      })
    await assert.rejects(redeemPoints(request(withCash.id)), /before payment/)
    const setRate = (rate) => updateSettings(form({
      key: 'points_rules', redeemPointsPerRm: rate, expiryMonths: 12, capPct: 20,
    }))
    const use = request(primary.id)
    await setRate(25)
    // The original 800-point quote was RM40. At the new rate it must be requoted at RM32.
    assert.deepEqual(await redeemPoints(use), { status: 'stale' })
    use.set('expectedDiscountMinor', '3200')
    assert.deepEqual(await redeemPoints(use), { status: 'saved' })
    await setRate(20)
    assert.deepEqual(await redeemPoints(use), { status: 'saved' })
    const [current] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, primary.id))
    const { summaries } = await readLockedPaymentFacts(tx, [current])
    assert.deepEqual(
      summaries.get(primary.id).stages.map((s) => s.payableMinor),
      [30000, 66800],
    )
    await assert.rejects(redeemPoints(request(second.id)), /Insufficient/)
    const rows = await tx.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.type, 'redeemed'))
    assert.deepEqual(
      rows.map((r) => [r.sourceLotId, r.points, r.bookingId]),
      [[earned.id, -800, primary.id]],
    )
    assert.equal(rows[0].rmAmount, '32.00')
    assert.equal(rows[0].ruleSnapshot.redeemPointsPerRm, 25)
    assert.ok(rows.every(row => row.createdAt.getTime() >= started && row.createdAt.getTime() <= Date.now()),
      'Redemption ledger timestamp must reflect the debit instant')
    // Split this pre-rollout redemption across two allocations with different remaining lives.
    const [first] = rows
    const redeemedAt = new Date('2020-01-01T00:00:00Z')
    await tx.update(schema.pointsLedger).set({
      points: -500, createdAt: redeemedAt, expiresAt: new Date('2020-01-04T00:00:00Z'),
    }).where(eq(schema.pointsLedger.id, first.id))
    await tx.insert(schema.pointsLedger).values({
      ...first, id: randomUUID(), operationKey: null, points: -300, createdAt: redeemedAt,
      expiresAt: new Date('2020-01-09T00:00:00Z'),
    })
    const { cancelBooking } = require('../../src/lib/payment-actions.ts')
    const cancellation = form({ bookingId: primary.id, cancellationKind: 'operator_cancelled', reason: 'Shop closed' })
    for (let attempt = 0; attempt < 2; attempt++)
      assert.equal((await cancelBooking(cancellation)).status, 'saved')
    const [cancelled] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, primary.id))
    const restored = await tx.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.type, 'restored'))
    assert.deepEqual(restored.map(row => [row.points, (+row.expiresAt - +cancelled.cancelledAt) / 86400000])
      .sort((a,b) => a[0] - b[0]), [[300, 8], [500, 3]])
    assert.deepEqual(await redeemPoints(request(second.id)), { status: 'saved' })
    const { respondToPostponement } = require('../../src/lib/payment-actions.ts')
    const changeId = randomUUID()
    await tx.insert(schema.auditLog).values({ id: changeId, entity: 'trip', entityId: tripId,
      action: 'trip_dates_changed', meta: { bookingIds: [second.id] } })
    const decline = form({ bookingId: second.id, decision: 'decline', changeId, reason: 'Cannot make new dates' })
    for (let attempt = 0; attempt < 2; attempt++)
      assert.equal((await respondToPostponement(decline)).status, 'saved')
    for (const kind of ['diver_withdrawal', 'nonpayment', 'no_show']) {
      const next = await book()
      const partial = request(next.id)
      partial.set('points', '100')
      partial.set('expectedDiscountMinor', '500')
      assert.deepEqual(await redeemPoints(partial), { status: 'saved' })
      assert.equal((await cancelBooking(form({
        bookingId: next.id, cancellationKind: kind, reason: 'Fixture',
      }))).status, 'saved')
    }
    assert.equal((await tx.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.type, 'restored'))).length, 4)
    const pending = await book()
    await tx.update(schema.trips).set({ salesMode: 'on_demand' }).where(eq(schema.trips.id, tripId))
    await assert.rejects(redeemPoints(request(pending.id)), /Redemption unavailable/)
  })
})
