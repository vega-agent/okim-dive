const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { eq } = require('drizzle-orm')
const schema = require('../../src/db/schema.ts')
const { actor, classFixture, form } = require('../support/tioman-class-fixture.cjs')
const { spendablePoints } = require('../../src/lib/points-accounting.ts')

test('manual award expires at Malaysia midnight and restores its remaining validity on operator cancellation', async (t) => {
  const before = new Date('2097-07-15T15:00:00Z')
  const cutoff = new Date('2097-07-15T16:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: before })
  await classFixture(async ({ tx, client }) => {
    await client.query("SET LOCAL TIME ZONE 'Asia/Kuala_Lumpur'")
    const { awardManualPoints } = require('../../src/lib/manual-points-actions.ts')
    const { redeemPoints } = require('../../src/lib/portal-actions.ts')
    const { cancelBooking } = require('../../src/lib/payment-actions.ts')
    const customerId = randomUUID()
    const email = customerId + '@example.com'
    process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
    await tx.update(schema.users).set({ emailVerified: before }).where(eq(schema.users.id, actor))
    await tx.insert(schema.users).values({ id: customerId, email, emailVerified: before })
    await tx.insert(schema.customers).values({ id: customerId, email, userId: customerId, name: 'Member' })
    const trip = randomUUID()
    await client.query(`INSERT INTO trips(id,slug,title_en,title_zh,status,travel_start,travel_end,price_amount,deposit_value)
      VALUES($1,$1,'Trip','行程','open','2099-02-01','2099-02-05',100,30)`, [trip])
    async function newBooking() {
      const id = randomUUID()
      await client.query(`INSERT INTO bookings(id,customer_id,product_id,declarations,original_price_amount,currency,deposit_amount,balance_amount,departure_timezone)
        VALUES($1,$2,$3,'{}',100,'MYR',30,70,'Asia/Kuala_Lumpur')`, [id, customerId, trip])
      await client.query(`INSERT INTO booking_stages(id,booking_id,kind,position,amount,due_date)
        VALUES($1 || '-dep',$1,'deposit',1,30,'2098-01-01'),($1 || '-final',$1,'final',3,70,'2098-12-01')`, [id])
      return id
    }
    const first = await newBooking(), second = await newBooking()
    const rows = () => tx.select().from(schema.pointsLedger).where(eq(schema.pointsLedger.customerId, customerId))
    const state = async at => spendablePoints(await rows(), new Set(), at)
    const request = (id, points) => form({ bookingId: id, points, expectedRevision: 0,
      expectedDiscountMinor: points * 5, operationKey: randomUUID() })
    await tx.insert(schema.pointsLedger).values({ id: randomUUID(), customerId, type: 'earned', points: 777,
      expiresAt: new Date('2099-01-01Z') })
    assert.deepEqual(await awardManualPoints({ memberIds: [customerId], points: 120, key: randomUUID(),
      reason: 'Internal', expiryDate: '2097-07-15' }), { status: 'awarded', count: 1, total: 120 })
    const award = (await rows()).find(row => row.type === 'manual')
    assert.equal(+award.expiresAt, +cutoff)
    assert.equal((await state(before)).available, 120)
    await assert.rejects(redeemPoints(request(first, 121)), /Insufficient/)
    const redeem = request(first, 80)
    assert.deepEqual(await redeemPoints(redeem), { status: 'saved' })
    assert.deepEqual(await redeemPoints(redeem), { status: 'saved' })
    const debit = (await rows()).filter(row => row.type === 'redeemed')
    assert.deepEqual(debit.map(row => [row.sourceLotId, row.points, +row.expiresAt]), [[award.id, -80, +cutoff]])
    assert.equal((await state(new Date(+cutoff - 1))).available, 40)
    assert.equal((await state(cutoff)).available, 0)
    assert.equal((await state(cutoff)).total, 777, 'unused manual points expire before the next ledger write')

    const cancelled = new Date('2097-08-15T00:00:00Z')
    t.mock.timers.setTime(cancelled.getTime())
    await assert.rejects(redeemPoints(request(second, 1)), /Insufficient/)
    const cancellation = form({ bookingId: first, cancellationKind: 'operator_cancelled', reason: 'Cancelled trip' })
    for (let attempt = 0; attempt < 2; attempt++) assert.equal((await cancelBooking(cancellation)).status, 'saved')
    const restored = (await rows()).filter(row => row.type === 'restored')
    assert.deepEqual(restored.map(row => [row.sourceLotId, row.points, +row.expiresAt]),
      [[award.id, 80, +cancelled + (+cutoff - +before)]])
    assert.equal((await state(cancelled)).available, 80)
    assert.equal((await state(restored[0].expiresAt)).available, 0)
    assert.equal((await state(restored[0].expiresAt)).total, 777, 'first restoration expires at its own cutoff')
    const spendRestored = request(second, 80)
    assert.deepEqual(await redeemPoints(spendRestored), { status: 'saved' })
    assert.deepEqual(await redeemPoints(spendRestored), { status: 'saved' })
    assert.deepEqual((await rows()).filter(row => row.bookingId === second).map(row => [row.sourceLotId, row.points]),
      [[restored[0].id, -80]])
    assert.deepEqual((await rows()).filter(row => row.type === 'expired').map(row => [row.sourceLotId, row.points]),
      [[award.id, -40]])
    assert.equal((await state(cancelled)).total, 777, 'posted expiry is counted once')

    const cancelledAgain = new Date('2097-09-01T10:00:00Z')
    t.mock.timers.setTime(+cancelledAgain)
    assert.equal((await cancelBooking(form({ bookingId: second, cancellationKind: 'operator_cancelled',
      reason: 'Cancelled replacement trip' }))).status, 'saved')
    const nextRestore = (await rows()).find(row => row.type === 'restored' && row.bookingId === second)
    assert.equal(nextRestore.sourceLotId, restored[0].id)
    assert.equal(+nextRestore.expiresAt, +cancelledAgain + (+cutoff - +before))
    const justBeforeExpiry = await state(new Date(+nextRestore.expiresAt - 1))
    assert.deepEqual([justBeforeExpiry.available, justBeforeExpiry.total], [80, 857])
    t.mock.timers.setTime(+nextRestore.expiresAt)
    const afterExpiry = await state(nextRestore.expiresAt)
    assert.deepEqual([afterExpiry.available, afterExpiry.total], [0, 777])
    // The next successful redemption posts the expiry of the second restoration.
    assert.deepEqual(await awardManualPoints({ memberIds: [customerId], points: 20, key: randomUUID(),
      reason: 'Later grant', expiryDate: '2097-09-02' }), { status: 'awarded', count: 1, total: 20 })
    assert.deepEqual(await redeemPoints(request(await newBooking(), 20)), { status: 'saved' })
    const writeoff = (await rows()).filter(row => row.type === 'expired' && row.sourceLotId === nextRestore.id)
    assert.deepEqual(writeoff.map(row => row.points), [-80])
    const posted = await state(nextRestore.expiresAt)
    assert.deepEqual([posted.available, posted.total], [0, 777])
  })
})
