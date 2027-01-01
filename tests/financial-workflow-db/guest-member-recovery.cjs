const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq, inArray, sql } = require('drizzle-orm')
const { openTiomanLocal, profile } = require('../support/tioman-local.cjs')
const s = require('../../src/db/schema.ts')
const { reserveTripBooking, offerFingerprint } = require('@/lib/booking-reservation')
const { buildTripStages } = require('@/lib/trip-display')

const root = 'p14-' + randomUUID()
const owner = root + '-iris', peer = root + '-peer', member = root + '-member', other = root + '-other'
const account = id => 'c-' + id
const address = id => id + '@example.com'
const email = address(member)
const diver = id => ({ id, customerId: account(id) })
const tokens = new Map([owner, peer, member, other].map(id => [id, randomUUID()]))
const kinds = ['privacy', 'refund', 'terms']
function form(values) {
  const result = new FormData()
  for (const [key, value] of Object.entries(values)) result.set(key, String(value))
  return result
}
function stub(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}

async function seed(tx) {
  await tx.insert(s.users).values([...tokens.keys()].map(id => ({
    id, email: address(id), emailVerified: new Date(), role: [peer, owner].includes(id) ? 'instructor' : 'customer',
  })))
  await tx.insert(s.customers).values([...tokens.keys()].map(id => ({
    id: account(id), userId: id, email: address(id), name: id === member ? 'Preferred name' : id,
  })))
  await tx.insert(s.sessions).values([...tokens].map(([userId, sessionToken]) =>
    ({ userId, sessionToken, expires: new Date(Date.now() + 7 * 86400000) })))
  await tx.insert(s.settings).values({ key: 'instructor_emails', value: { emails: [address(peer)] } })
  await tx.insert(s.policyVersions).values(kinds.map(kind =>
    ({ id: root + kind, kind, version: 901, bodyEn: 'Test', bodyZh: 'Test' })))
  const [trip] = await tx.insert(s.trips).values({
    id: root, slug: root, titleEn: 'Trip', titleZh: 'Trip', published: true, status: 'open', capacity: 1,
    travelStart: new Date('2098-06-12'), travelEnd: new Date('2098-06-14'),
    priceAmount: '1200', depositValue: '360', balanceDueDate: '2098-06-04',
  }).returning()
  const [deposit] = await tx.insert(s.tripDeposits).values({
    id: root, tripId: root, sort: 0, amount: '360', dueDate: '2098-06-01', dueDays: 11,
  }).returning()
  const request = {
    userId: null, customerId: null, guestEmail: email, name: 'Booked guest', slug: root,
    operationKey: randomUUID(), acceptedOffer: offerFingerprint(trip, buildTripStages(trip, [deposit])),
    refundVersionId: root + 'refund', termsVersionId: root + 'terms', privacyVersionId: root + 'privacy',
    privacyAccepted: true, declarations: { medical: true, dob: '2000-02-29', emergencyPhone: '1234567', locale: 'en' }, equipment: {},
  }
  const reservation = await reserveTripBooking(tx, request)
  assert.equal(reservation.status, 'created')
  const reserveAgain = extra => reserveTripBooking(tx, { ...request, operationKey: randomUUID(), ...extra })
  assert.equal((await reserveAgain({ guestEmail: address(other) })).status, 'trip_full')
  assert.equal((await reserveAgain({ userId: member, customerId: account(member), guestEmail: undefined })).status, 'already_booked')
  return reservation.bookingId
}

// Only the original reservation is committed so that independent transactions
// can actually race. Every other scenario runs in a rollback transaction.
async function cleanup(tx, id) {
  const ids = [...tokens.keys()]
  const cash = tx.select({ id: s.payments.id }).from(s.payments).where(eq(s.payments.bookingId, id))
  await tx.delete(s.auditLog).where(inArray(s.auditLog.entityId, [id, ...(await cash).map(row => row.id)]))
  await tx.delete(s.paymentAllocations).where(inArray(s.paymentAllocations.paymentId, cash))
  for (const table of [s.overseasGuestMail, s.payments, s.paymentClaims, s.invoices, s.bookingStages])
    await tx.delete(table).where(eq(table.bookingId, id))
  await tx.delete(s.bookings).where(eq(s.bookings.id, id))
  await tx.delete(s.tripDeposits).where(eq(s.tripDeposits.tripId, root))
  await tx.delete(s.trips).where(eq(s.trips.id, root))
  await tx.delete(s.policyVersions).where(inArray(s.policyVersions.id, kinds.map(kind => root + kind)))
  await tx.delete(s.settings).where(sql`key='instructor_emails' AND value::jsonb=${JSON.stringify({ emails: [address(peer)] })}::jsonb`)
  await tx.delete(s.sessions).where(inArray(s.sessions.userId, ids))
  await tx.delete(s.customers).where(inArray(s.customers.id, ids.map(account)))
  await tx.delete(s.users).where(inArray(s.users.id, ids))
}

test('an instructor can recover the member’s last seat before the first payment', async t => {
  assert.equal(profile, 'migrated')
  const pool = await openTiomanLocal()
  const db = drizzle(pool)
  let database = db, writes, viewer = peer, bookingId
  t.after(async () => {
    try { if (bookingId) await db.transaction(tx => cleanup(tx, bookingId)) }
    finally { await pool.end() }
  })
  process.env.AUTH_SECRET = randomUUID()
  process.env.AUTH_INSTRUCTOR_EMAILS = address(owner)
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = owner
  process.env.IRIS_DOCUMENT_EMAIL = address(owner)
  stub('@/db', { get db() { return database }, get transactionDb() { return writes ?? database } })
  stub('next/cache', { revalidatePath() {} })
  stub('next/headers', { headers: async () => new Headers({
    host: '127.0.0.1', cookie: viewer ? 'authjs.session-token=' + tokens.get(viewer) : '',
  }) })
  const { requireInstructor, redeemPoints, completeBooking } = require('@/lib/portal-actions')
  const { recordBookingPayment } = require('@/lib/payment-actions')
  const { readInvoice, readReceipt } = require('@/lib/payment-documents')
  const { readPaymentBooks } = require('@/lib/payment-queries')
  const { claimGuestPoints } = require('@/lib/overseas-guest-claims')
  t.diagnostic('Fixture ' + root)
  bookingId = await db.transaction(seed)
  t.diagnostic('Booking ' + bookingId)
  viewer = member
  await assert.rejects(requireInstructor(), /Forbidden/)
  assert.equal(await db.transaction(tx => claimGuestPoints(tx, email, member)), false)
  assert.deepEqual((await readPaymentBooks({ userId: member, customerId: account(member) })).bookings, [])
  viewer = peer
  assert.equal(await requireInstructor(), peer)
  const actions = require('@/lib/guest-member-recovery')
  const request = { bookingId, expectedGuestEmail: email, expectedRevision: 0 }
  const preview = (changes = {}) => actions.previewGuestMember(form({ ...request, ...changes }))
  const initial = await preview()
  assert.equal(initial?.status, 'preview', 'listed peer needs a booking-specific verified member preview')
  const { previewToken, ...details } = initial
  assert.ok(previewToken)
  assert.deepEqual(details.departure, { titleEn: 'Trip', titleZh: 'Trip', start: '2098-06-12', end: '2098-06-14' })
  assert.deepEqual(details, { status: 'preview', guestName: 'Booked guest', memberName: 'Preferred name', guestEmail: email, departure: details.departure })
  const save = (changes = {}) => actions.linkGuestMember(form({ ...request, previewToken, confirmedDirectly: 'on', ...changes }))
  const payment = (changes = {}) => recordBookingPayment(form({
    bookingId, expectedRevision: 0, amount: 10, operationKey: randomUUID(), paidOn: '2025-04-01',
    receivingAccount: 'Test', bankId: randomUUID(), ...changes,
  }))
  const booked = async () => (await database.select().from(s.bookings).where(eq(s.bookings.id, bookingId)))[0]
  const links = () => database.select().from(s.auditLog).where(eq(s.auditLog.action, 'guest_member_linked'))
  const original = await booked()
  const scenario = (name, run) => t.test(name, async () => {
    const rollback = Error('undo')
    try {
      await assert.rejects(db.transaction(async tx => {
        database = tx
        await run(tx)
        throw rollback
      }), error => error === rollback)
    } finally { database = db; viewer = peer; writes = undefined }
  })
  for (const [role, id] of [['guest', null], ['member', member], ['other account', other], ['revoked instructor', peer]]) {
    await scenario(role + ' cannot preview or link even with a real token', async tx => {
      viewer = id
      if (id === peer) await tx.delete(s.settings).where(eq(s.settings.key, 'instructor_emails'))
      assert.deepEqual(await preview(), { status: 'forbidden' })
      assert.deepEqual(await save(), { status: 'forbidden' })
      assert.deepEqual(await booked(), original)
    })
  }
  await scenario('a revocation after session validation still blocks the write', async tx => {
    writes = { transaction: async run => {
      await tx.delete(s.settings).where(eq(s.settings.key, 'instructor_emails'))
      return tx.transaction(run)
    } }
    assert.deepEqual(await save(), { status: 'forbidden' })
    assert.deepEqual(await booked(), original)
  })
  await scenario('owner must confirm their own preview, stale and forged forms fail', async () => {
    assert.deepEqual(await preview({ expectedGuestEmail: address(other) }), { status: 'stale' })
    assert.deepEqual(await preview({ expectedRevision: 1 }), { status: 'stale' })
    assert.deepEqual(await preview({ guestEmail: address(other) }), { status: 'invalid' })
    assert.deepEqual(await save({ confirmedDirectly: '' }), { status: 'invalid' })
    assert.deepEqual(await save({ previewToken: '0'.repeat(64) }), { status: 'stale' })
    assert.deepEqual(await save({ expectedGuestEmail: address(other) }), { status: 'stale' })
    viewer = owner
    assert.deepEqual(await save(), { status: 'stale' })
    assert.deepEqual(await save({ previewToken: (await preview()).previewToken }), { status: 'saved' })
    assert.equal((await links())[0].actorUserId, owner)
  })

  const changeBooking = values => tx => tx.update(s.bookings).set(values).where(eq(s.bookings.id, bookingId))
  const changeTrip = values => tx => tx.update(s.trips).set(values).where(eq(s.trips.id, root))
  const changeCustomer = values => tx => tx.update(s.customers).set(values).where(eq(s.customers.id, account(member)))
  const changeUser = values => tx => tx.update(s.users).set(values).where(eq(s.users.id, member))
  const freshAccount = async tx => {
    await changeUser({ email: address(root) })(tx)
    await tx.insert(s.users).values({ id: root, email, emailVerified: new Date() })
    await changeCustomer({ userId: root })(tx)
  }
  for (const [name, change] of [
    ['account behind the same email', freshAccount],
    ['departure title', changeTrip({ titleEn: 'New title' })],
    ['account name', changeCustomer({ name: 'Changed' })],
    ['guest name', changeBooking({ declarations: { ...original.declarations, name: 'Changed' } })],
    ['revision with updated form', changeBooking({ paymentRevision: 1 })],
    ['guest contact with updated form', changeBooking({ guestEmail: address(other) })],
  ]) await scenario('reject a signed preview after changing the ' + name, async tx => {
    await change(tx)
    const { guestEmail: expectedGuestEmail, paymentRevision: expectedRevision } = await booked()
    assert.deepEqual(await save({ expectedGuestEmail, expectedRevision }), { status: 'stale' })
    assert.deepEqual(await links(), [])
  })
  const conflict = identity => tx => tx.insert(s.bookings).values({
    ...original, id: root, requestOperationKey: randomUUID(), ...identity,
  })
  for (const [name, change, status = 'ineligible'] of [
    ['unverified', changeUser({ emailVerified: null }), 'no_match'],
    ['blank profile name', changeCustomer({ name: '' }), 'name_required'],
    ['whitespace profile name', changeCustomer({ name: '  ' }), 'name_required'],
    ['account address mismatch', changeUser({ email: address(root) }), 'no_match'],
    ['customer address mismatch', changeCustomer({ email: address(root) }), 'no_match'],
    ['merged customer', changeCustomer({ mergedInto: account(other) }), 'no_match'],
    ['wrong user', changeCustomer({ userId: other }), 'no_match'],
    ['second normalized user', tx => tx.insert(s.users).values({ id: root, email: ' ' + email.toUpperCase() + ' ' }), 'no_match'],
    ['duplicate with other outer whitespace', tx => tx.insert(s.users).values({ id: root, email: '\t' + email + '\n' }), 'no_match'],
    ['second normalized customer', tx => tx.insert(s.customers).values({ id: root, email: ' ' + email.toUpperCase(), name: root }), 'no_match'],
    ['second customer on same user', tx => tx.insert(s.customers).values({ id: root, email: address(root), userId: member, name: root }), 'no_match'],
    ['duplicate member seat', conflict({ guestEmail: null, customerId: account(member) }), 'conflict'],
    ['duplicate guest seat', conflict({ guestEmail: ' ' + email.toUpperCase() }), 'conflict'],
    ['pending dates', tx => tx.insert(s.auditLog).values({ id: root, entity: 'trip', entityId: root,
      action: 'trip_dates_changed', meta: { bookingIds: [bookingId] } })],
    ['withdrawn trip', changeTrip({ published: false })],
    ['closed trip', changeTrip({ status: 'full' })],
    ['past trip', changeTrip({ travelStart: new Date(0) })],
    ['non-scheduled trip', changeTrip({ salesMode: 'on_demand' })],
    ['cancelled', changeBooking({ status: 'cancelled' })],
    ['expired', changeBooking({ status: 'expired' })],
    ['expired hold', changeBooking({ holdExpiresAt: new Date(0) })],
    ['declined', changeBooking({ eligibilityStatus: 'declined' })],
    ['completed', changeBooking({ status: 'completed' })],
    ['prior claim', tx => tx.insert(s.overseasGuestClaims).values({ bookingId, deadline: new Date(), expiresAt: new Date(),
      points: 1, rmAmount: '1', ruleSnapshot: {} })],
    ['existing redemption', changeBooking({ pointsDiscountAmount: '1' })],
    ['historical award', tx => tx.insert(s.pointsLedger).values({
      id: root, bookingId, customerId: account(member), type: 'earned', points: 10,
    })],
    ['payment claim', tx => tx.insert(s.paymentClaims).values({
      id: root, bookingId, amount: '1', currency: 'MYR', paidOn: new Date(), reference: bookingId,
    })],
    ['retired payment', async tx => {
      await tx.insert(s.payments).values({ id: root, bookingId, kind: 'deposit', amount: '1', currency: 'MYR' })
      await tx.insert(s.auditLog).values({ id: 'cash-retired:overseas:' + root, entity: 'payment', entityId: root, action: 'retired' })
    }],
  ]) await scenario(name + ' blocks both preview and save', async tx => {
    await change(tx)
    const before = await booked()
    assert.deepEqual(await preview(), { status })
    assert.deepEqual(await save(), { status })
    assert.deepEqual(await booked(), before)
    assert.deepEqual(await links(), [])
  })
  await scenario('a first partial payment keeps the guest identity', async tx => {
    assert.equal((await payment()).status, 'saved')
    assert.equal((await booked()).status, 'awaiting_deposit')
    assert.deepEqual(await save(), { status: 'stale' })
    assert.deepEqual(await preview({ expectedRevision: 1 }), { status: 'ineligible' })
    assert.equal((await booked()).guestEmail, email)
    assert.equal((await tx.select().from(s.payments)).length, 1)
  })
  await scenario('an audit collision rolls back the link', async tx => {
    await tx.insert(s.auditLog).values({ id: 'guest-member:' + bookingId, entity: 'test', entityId: root, action: 'reserved' })
    assert.deepEqual(await save(), { status: 'unavailable' })
    assert.deepEqual(await booked(), original)
    assert.deepEqual(await links(), [])
  })
  await scenario('peer keeps the reservation intact, then redeems separately before payment', async tx => {
    const memberBook = () => readPaymentBooks({ userId: member, customerId: account(member) })
    const kept = async () => Promise.all([s.bookingStages, s.invoices, s.pointsLedger, s.payments, s.overseasGuestMail,
      s.overseasGuestClaims, s.users, s.customers].map(table => tx.select().from(table)))
    await tx.insert(s.pointsLedger).values({ id: root, customerId: account(member), type: 'manual', points: 20,
      expiresAt: new Date('2099-01-01') })
    const before = await kept()
    assert.deepEqual(await save(), { status: 'saved' })
    assert.deepEqual(await booked(), { ...original, guestEmail: null, customerId: account(member), paymentRevision: 1 })
    assert.deepEqual(await kept(), before)
    assert.deepEqual((await memberBook()).bookings.map(b => b.id), [bookingId])
    assert.deepEqual((await readPaymentBooks({ userId: other, customerId: account(other) })).bookings, [])
    assert.notEqual((await save()).status, 'saved')
    assert.notEqual((await preview({ expectedRevision: 1 })).status, 'preview')
    const events = await links()
    assert.equal(events.length, 1)
    assert.equal(events[0].entityId, bookingId)
    assert.equal(events[0].actorUserId, peer)
    assert.equal(events[0].meta.guestEmail, email)
    assert.equal(events[0].meta.customerId, account(member))
    assert.equal(events[0].meta.userId, member)
    assert.equal((await payment()).status, 'stale')
    assert.deepEqual(await redeemPoints(form({ bookingId, points: 20, expectedRevision: 1,
      expectedDiscountMinor: 100, operationKey: randomUUID() })), { status: 'saved' })
    assert.equal((await booked()).pointsDiscountAmount, '1.00')
    const paid = await payment({ expectedRevision: 2, amount: 1199 })
    assert.equal(paid.status, 'saved')
    assert.equal((await readReceipt(tx, diver(member), paid.paymentId)).bookingId, bookingId)
    assert.equal(await readReceipt(tx, diver(other), paid.paymentId), null)
    assert.equal(await readInvoice(tx, diver(member), bookingId), null)
    await changeTrip({ travelStart: new Date('2025-05-01'), travelEnd: new Date('2025-05-02') })(tx)
    await completeBooking(form({ bookingId, participated: 'on' }))
    assert.equal((await readInvoice(tx, diver(member), bookingId)).number, before[1][0].number)
    assert.equal(await readInvoice(tx, diver(other), bookingId), null)
    assert.deepEqual(await tx.select().from(s.overseasGuestMail), [])
  })
  await t.test('two competing links and the first payment have one winner', async () => {
    // Wait until three separate PostgreSQL backends have begun transactions.
    // The payment winner may also open a delivery transaction after commit.
    const gate = Promise.withResolvers()
    const backends = new Set()
    writes = { transaction: run => db.transaction(async tx => {
      if (backends.size < 3) {
        backends.add((await tx.execute(sql`select pg_backend_pid() as pid`)).rows[0].pid)
        if (backends.size === 3) gate.resolve()
        await gate.promise
      }
      return run(tx)
    }) }
    const timer = setTimeout(() => gate.resolve(), 5000)
    let attempts
    try { attempts = await Promise.allSettled([save(), payment(), save()]) }
    finally { clearTimeout(timer); writes = undefined }
    assert.equal(backends.size, 3)
    const results = attempts.map(attempt => {
      if (attempt.status === 'rejected') throw attempt.reason
      assert.notEqual(attempt.value.status, 'unavailable')
      assert.notEqual(attempt.value.messageKey, 'unavailable')
      return attempt.value
    })
    assert.equal(results.filter(r => r.status === 'saved').length, 1)
    const linked = results[1].status !== 'saved'
    const final = await booked()
    assert.equal(final.paymentRevision, 1)
    assert.equal(final.customerId, linked ? account(member) : null)
    assert.equal(final.guestEmail, linked ? null : email)
    assert.equal((await links()).length, linked ? 1 : 0)
    assert.equal((await db.select().from(s.payments)).length, linked ? 0 : 1)
  })
})
