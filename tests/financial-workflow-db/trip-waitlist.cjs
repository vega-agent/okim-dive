const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq, inArray } = require('drizzle-orm')
const { getURLFromRedirectError } = require('next/dist/client/components/redirect')
const { openTiomanLocal, profile } = require('../support/tioman-local.cjs')
const { trips, users, customers, bookings, invoices, tripDeposits, bookingStages, inquiries, auditLog, policyVersions } = require('@/db/schema')
const { reserveTripBooking, offerFingerprint } = require('@/lib/booking-reservation')

const actor = 'wait-' + randomUUID()
let pool, db, role = 'instructor', readPublishedTripOffers, registerInterest, cancelBooking, handleInquiry, tripActions
const policies = ['refund', 'terms', 'privacy'].map(kind => ({ id: actor + kind, kind, version: 991, bodyEn: 'Test', bodyZh: '测试' }))
before(async t => {
  assert.equal(profile, 'migrated')
  pool = await openTiomanLocal()
  db = drizzle(pool)
  process.env.AUTH_SECRET = randomUUID()
  for (const [name, exports] of [
    ['@/db', { db, transactionDb: db }],
    ['@/auth', { auth: async () => ({ user: { id: actor, role } }) }],
    ['next/cache', { revalidatePath() {} }],
  ]) {
    const id = require.resolve(name)
    assert.equal(require.cache[id], undefined)
    require.cache[id] = { id, filename: id, loaded: true, exports }
  }
  ;({ readPublishedTripOffers } = require('@/lib/trip-offer'))
  ;({ registerInterest } = require('@/lib/seamless-actions'))
  ;({ cancelBooking } = require('@/lib/payment-actions'))
  ;({ handleInquiry } = require('@/lib/portal-actions'))
  tripActions = require('@/lib/trip-actions')
  assert.ok(require('@/lib/local-email-gate').localEmailsDisabled())
  t.diagnostic('Actor and policy root ' + actor)
  await db.insert(users).values({ id: actor, email: actor + '@example.com' })
  await db.insert(policyVersions).values(policies)
})
after(async () => {
  if (!db) return
  try {
    await db.delete(policyVersions).where(inArray(policyVersions.id, policies.map(p => p.id)))
    await db.delete(users).where(eq(users.id, actor))
  } finally { await pool.end() }
})

const form = values => {
  const data = new FormData()
  for (const [k, v] of Object.entries(values)) data.set(k, v)
  return data
}
const one = 'one@example.com', two = 'two@example.com', three = 'three@example.com'
const start = Date.parse('2098-01-01T16:00:00Z')
const hour = 3600000
const settings = { titleEn: 'Sunlit Reef', titleZh: '阳光礁', priceAmount: '200', depositAmount: '50',
  depositDueDate: '2098-04-01', balanceDueDate: '2098-04-10', travelStart: '2098-05-01', travelEnd: '2098-05-04' }
async function fixture(t) {
  const id = 'queue-' + randomUUID()
  t.diagnostic('Trip and deposit ' + id)
  t.after(async () => db.transaction(async tx => {
    const ids = async (table, where) => (await tx.select({ id: table.id }).from(table).where(where)).map(r => r.id)
    const b = await ids(bookings, eq(bookings.productId, id)), q = await ids(inquiries, eq(inquiries.tripId, id))
    const a = await ids(auditLog, inArray(auditLog.entityId, [id, ...b, ...q]))
    t.diagnostic(JSON.stringify({ bookings: b, inquiries: q, audit: a, invoices: await ids(invoices, inArray(invoices.bookingId, b)) }))
    await tx.delete(auditLog).where(inArray(auditLog.id, a))
    await tx.delete(invoices).where(inArray(invoices.bookingId, b))
    await tx.delete(bookingStages).where(inArray(bookingStages.bookingId, b))
    await tx.delete(bookings).where(inArray(bookings.id, b))
    await tx.delete(customers).where(eq(customers.id, id))
    await tx.delete(inquiries).where(eq(inquiries.tripId, id))
    await tx.delete(tripDeposits).where(eq(tripDeposits.tripId, id))
    await tx.delete(trips).where(eq(trips.id, id))
  }))
  await db.insert(trips).values({
    id, slug: id, status: 'open', published: true, priceAmount: '200', depositValue: '50', balanceDueDate: '2098-04-10',
    travelStart: new Date(settings.travelStart), travelEnd: new Date(settings.travelEnd), titleEn: settings.titleEn, titleZh: settings.titleZh,
    locationEn: 'Malaysia', locationZh: '马来西亚', summaryEn: 'A reef', summaryZh: '珊瑚礁',
    highlightsEn: ['Fish'], highlightsZh: ['鱼群'], itineraryEn: ['Day one'], itineraryZh: ['第一天'],
    includedEn: ['Guide'], includedZh: ['向导'], capacity: 1,
  })
  await db.insert(tripDeposits).values({ id, tripId: id, sort: 0, amount: '50', dueDate: '2098-04-01', dueDays: 30 })
  const offer = async () => (await readPublishedTripOffers(id))[0]
  const request = async (email, waitlistToken) => {
    const { trip, stages } = await offer()
    return { customerId: null, userId: null, guestEmail: email, slug: id, operationKey: randomUUID(), waitlistToken,
      name: 'Guest', acceptedOffer: offerFingerprint(trip, stages), refundVersionId: actor + 'refund', termsVersionId: actor + 'terms',
      privacyVersionId: actor + 'privacy', privacyAccepted: true, equipment: {},
      declarations: { locale: 'en', medical: true, emergencyPhone: '+60123456789', dob: '2000-01-01' } }
  }
  const original = await reserveTripBooking(db, await request('booked@example.com'))
  assert.equal(original.status, 'created')
  const join = (email, expected = 'registered') => assert.rejects(registerInterest(form({
    tripId: id, name: 'Waiting diver', email, locale: 'en', consent: 'on',
  })), e => getURLFromRedirectError(e) === '/trips/' + id + '?interest=' + expected)
  const cancel = async (bookingId = original.bookingId) => assert.equal((await cancelBooking(form({
    bookingId, cancellationKind: 'diver_withdrawal', reason: 'Test',
  }))).status, 'saved')
  const entries = () => db.select().from(inquiries).where(eq(inquiries.tripId, id))
  const edit = async (action, fields) => {
    const [trip] = await db.select().from(trips).where(eq(trips.id, id))
    assert.equal(await tripActions[action](form({ tripId: id, expectedUpdatedAt: trip.updatedAt.toISOString(), ...fields })), undefined)
  }
  return { id, join, entries, cancel, offer, request, edit, bookingId: original.bookingId }
}

test('a cancelled place stays off the public offer for exactly two consecutive 72-hour turns', async t => {
  const { join, cancel, offer } = await fixture(t)
  await join(one)
  await join(two)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  await cancel()
  for (const delta of [0, 72 * hour, 144 * hour - 1]) {
    t.mock.timers.setTime(start + delta)
    assert.equal((await offer()).status, 'full')
  }
  t.mock.timers.setTime(start + 144 * hour)
  assert.equal((await offer()).status, 'open')
})

test('a stale checkout cannot bypass priority with or without the waiting address', async t => {
  const { join, request, cancel } = await fixture(t)
  await join(one)
  const stale = await request('public@example.com')
  await cancel()
  for (const intent of [stale, await request(one)]) assert.equal((await reserveTripBooking(db, intent)).status, 'trip_full')
})

test('concurrent duplicate interest keeps one place and Mark handled cannot remove it', async t => {
  const { join, entries } = await fixture(t)
  await Promise.all([join(one), join('  ONE@example.com  ')])
  const rows = await entries()
  assert.equal(rows.length, 1)
  await handleInquiry(form({ inquiryId: rows[0].id }))
  assert.equal((await entries())[0].status, 'new')
})

const actions = () => require('@/lib/trip-waitlist-actions')
const queue = async id => (await actions().getTripWaitlists()).filter(row => row.tripId === id)
const token = row => {
  assert.ok(row.invitePath?.startsWith('/book/' + row.tripId + '#waitlist='))
  return row.invitePath.split('#waitlist=')[1]
}
const update = (row, action) => actions().updateWaitlist(form({
  tripId: row.tripId, inquiryId: row.id, startsAt: row.startsAt ?? '', turnId: row.turnId ?? '', action,
}))

async function legacyInterest(tripId, ...emails) {
  await db.insert(inquiries).values(emails.map((email, i) => ({
    id: randomUUID(), tripId, name: 'Prior diver', email, interest: 'trip', interestDetail: 'waitlist',
    createdAt: new Date(Date.UTC(2020, 0, 1, i)), consentAt: new Date(Date.UTC(2020, 0, 1, i)),
    message: 'Historical interest without a recorded opening',
  })))
}

const rescheduled = { ...settings, travelStart: '2098-06-01', travelEnd: '2098-06-04' }
for (const hoursClosed of [24, 240]) test('rescheduling after ' + hoursClosed + ' hours closed starts a fresh turn without expiring the queue', async t => {
  const { id, join, cancel, edit, offer } = await fixture(t)
  await join(one)
  await join(two)
  await join(three)
  const cutoff = Date.parse('2098-04-30T16:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: cutoff - 73 * hour })
  await cancel()
  t.mock.timers.setTime(cutoff - hour)
  const [, prior] = await queue(id)
  const oldLink = token(prior)
  assert.equal(prior.expiresAt, '2098-04-30T16:00:00.000Z')
  const reopened = cutoff + hoursClosed * hour
  t.mock.timers.setTime(reopened)
  assert.equal((await offer()).status, 'booking_closed')
  await edit('updateTripSettings', rescheduled)
  assert.equal(await actions().validateWaitlistInvite(id, oldLink), null)
  const rows = await queue(id)
  assert.deepEqual(rows.map(r => r.status), ['expired', 'offered', 'waiting'])
  assert.equal(rows[1].startsAt, new Date(reopened).toISOString())
  assert.equal(rows[1].expiresAt, new Date(reopened + 72 * hour).toISOString())
  assert.deepEqual(await actions().validateWaitlistInvite(id, token(rows[1])), { expiresAt: rows[1].expiresAt })
  assert.equal((await offer()).status, 'full')
})

test('moving a live departure preserves the original turn and the elapsed hours', async t => {
  const { id, join, cancel, edit } = await fixture(t)
  await join(one)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  await cancel()
  const [first] = await queue(id)
  t.mock.timers.tick(12 * hour)
  await edit('updateTripSettings', rescheduled)
  assert.deepEqual(await actions().validateWaitlistInvite(id, token(first)), { expiresAt: first.expiresAt })
})

for (const [description, action, fields] of [
  ['reducing capacity', 'updateTripSettings', { ...settings, capacity: 2 }],
  ['changing the end date', 'updateTripSettings', { ...settings, travelEnd: '2098-05-05' }],
  ['publishing an already live trip', 'setLaunchState', { state: 'open' }],
]) test(description + ' leaves older vacancies public', async t => {
  const { id, edit, offer } = await fixture(t)
  await db.update(trips).set({ capacity: 3 }).where(eq(trips.id, id))
  await legacyInterest(id, one, two)
  assert.equal((await offer()).status, 'open')
  await edit(action, fields)
  assert.equal((await offer()).status, 'open')
  assert.deepEqual((await queue(id)).map(r => r.status), ['waiting', 'waiting'])
})

test('public checkout by a legacy inquirer leaves the remaining public vacancy open', async t => {
  const { id, request, offer } = await fixture(t)
  await db.update(trips).set({ capacity: 3 }).where(eq(trips.id, id))
  await legacyInterest(id, one, two)
  assert.equal((await reserveTripBooking(db, await request(one))).status, 'created')
  assert.deepEqual((await queue(id)).map(r => r.status), ['booked', 'waiting'])
  assert.equal((await offer()).status, 'open')
})

test('only additional seats start turns and a reduction removes public surplus first', async t => {
  const { id, request, edit, offer } = await fixture(t)
  await db.update(trips).set({ capacity: 2 }).where(eq(trips.id, id))
  await legacyInterest(id, one, two, three)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const resize = capacity => edit('updateTripSettings', { ...settings, capacity })
  await resize(3)
  const rows = await queue(id)
  assert.deepEqual(rows.map(r => r.status), ['offered', 'waiting', 'waiting'])
  assert.equal((await offer()).status, 'open')
  t.mock.timers.tick(hour)
  await resize(4)
  const [, second] = await queue(id)
  assert.equal(second.startsAt, '2098-01-01T17:00:00.000Z')
  await resize(3)
  assert.deepEqual(await actions().validateWaitlistInvite(id, token(rows[0])), { expiresAt: rows[0].expiresAt })
  assert.deepEqual(await actions().validateWaitlistInvite(id, token(second)), { expiresAt: second.expiresAt })
  assert.equal((await reserveTripBooking(db, await request(one))).status, 'trip_full')
})

for (const member of [false, true]) test('a withdrawing ' + (member ? 'member' : 'guest') + ' cannot reclaim the released seat through legacy interest', async t => {
  const { id, bookingId, cancel, offer, request } = await fixture(t)
  if (member) {
    await db.insert(customers).values({ id, userId: actor, name: 'Member', email: 'BOOKED@example.com' })
    await db.update(bookings).set({ guestEmail: null, customerId: id }).where(eq(bookings.id, bookingId))
  }
  await db.update(trips).set({ capacity: 2 }).where(eq(trips.id, id))
  await legacyInterest(id, '  Booked@example.com  ', one, two)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  await cancel()
  const rows = await queue(id)
  assert.deepEqual(rows.map(r => r.status), ['booked', 'offered', 'waiting'])
  assert.equal(rows[0].bookingId, bookingId)
  assert.equal(rows[1].startsAt, new Date(start).toISOString())
  assert.equal((await offer()).status, 'open')
  assert.equal((await reserveTripBooking(db, await request(one, token(rows[1])))).status, 'created')
  assert.equal((await offer()).status, 'open')
  assert.equal((await queue(id))[2].status, 'waiting')
})

test('malformed invitation cannot silently spend a spare public place', async t => {
  const { edit, request } = await fixture(t)
  await edit('updateTripSettings', { ...settings, capacity: 2 })
  assert.equal((await reserveTripBooking(db, await request(one, 'not-an-invite'))).status, 'waitlist_invalid')
})

test('contact records a separate action, decline passes a place immediately, older actions cannot move it again', async t => {
  const { join, cancel, id, offer } = await fixture(t)
  await join(one)
  await join(two)
  const [waiting] = await queue(id)
  assert.equal((await update(waiting, 'contact')).status, 'saved')
  await cancel()
  const [first, second] = await queue(id)
  assert.equal(first.email, one)
  assert.equal(first.status, 'offered')
  assert.equal(first.contacts.length, 1)
  assert.equal(second.status, 'waiting')
  assert.equal(second.invitePath, null)
  assert.equal((await update(waiting, 'decline')).status, 'stale')
  const link = token(first)
  assert.deepEqual(await actions().validateWaitlistInvite(id, link), { expiresAt: first.expiresAt })
  assert.equal(await actions().validateWaitlistInvite('another', link), null)
  assert.equal(await actions().validateWaitlistInvite(id, link + 'x'), null)
  const now = Date.parse(first.startsAt) + hour
  t.mock.timers.enable({ apis: ['Date'], now })
  assert.equal((await update(first, 'contact')).status, 'saved')
  assert.equal((await queue(id))[0].contacts.length, 2)
  assert.equal((await queue(id))[0].expiresAt, first.expiresAt)
  assert.equal((await update(first, 'decline')).status, 'saved')
  assert.equal((await update(first, 'decline')).status, 'stale')
  assert.equal(await actions().validateWaitlistInvite(id, link), null)
  const [declined, next] = await queue(id)
  assert.equal(declined.status, 'declined')
  assert.equal(declined.contacts.length, 2)
  assert.equal(next.startsAt, new Date(now).toISOString())
  assert.equal(next.expiresAt, new Date(now + 72 * hour).toISOString())
  assert.equal((await offer()).status, 'full')
  assert.equal((await update(next, 'decline')).status, 'saved')
  assert.equal((await offer()).status, 'open')
  const history = JSON.stringify(await db.select().from(auditLog).where(eq(auditLog.entityId, id)))
  for (const value of [one, two, first.name, link]) assert.ok(!history.includes(value))
})

test('missed windows advance without visits, old links fail, rejoining starts at the back', async t => {
  const { id, join, cancel, request } = await fixture(t)
  await join(one)
  await join(two)
  await join(three)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  await cancel()
  const [first] = await queue(id)
  const attempt = await request(one, token(first))
  t.mock.timers.setTime(start + 144 * hour)
  const rows = await queue(id)
  assert.deepEqual(rows.map(r => r.status), ['expired', 'expired', 'offered'])
  assert.equal(rows[2].expiresAt, '2098-01-10T16:00:00.000Z')
  assert.equal((await reserveTripBooking(db, attempt)).status, 'waitlist_invalid')
  await join(one)
  await join(three)
  assert.deepEqual((await queue(id)).map(r => r.status), ['expired', 'expired', 'offered', 'waiting'])
  t.mock.timers.setTime(start + 216 * hour)
  const last = (await queue(id))[3]
  assert.equal(last.email, one)
  assert.equal(last.status, 'offered')
  assert.equal((await reserveTripBooking(db, attempt)).status, 'waitlist_invalid')
})

test('one turn, matching email and two racing submissions create one booking that survives expiry and exact retry', async t => {
  const { id, join, cancel, request, offer } = await fixture(t)
  await join(one)
  await join(two)
  await cancel()
  const first = (await queue(id))[0]
  const link = token(first)
  assert.equal((await reserveTripBooking(db, await request(two, link))).status, 'waitlist_invalid')
  const attempts = [await request(one, link), await request(one, link)]
  const results = await Promise.all(attempts.map(intent => reserveTripBooking(db, intent)))
  assert.equal(results.filter(r => r.status === 'created').length, 1)
  const winner = results.findIndex(r => r.status === 'created')
  const bookingId = results[winner].bookingId
  assert.equal((await queue(id))[0].bookingId, bookingId)
  assert.equal(await actions().validateWaitlistInvite(id, link), null)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(first.expiresAt) + 1 })
  const saved = await reserveTripBooking(db, attempts[winner])
  assert.ok(saved.replay)
  assert.equal(saved.bookingId, bookingId)
  assert.equal((await offer()).status, 'full')
  assert.deepEqual((await queue(id)).map(r => r.status), ['booked', 'waiting'])
  await cancel(bookingId)
  assert.deepEqual((await queue(id)).map(r => r.status), ['booked', 'offered'])
})

test('capacity respects simultaneous and staggered turns, leaving only genuine spare inventory public', async t => {
  const { id, join, edit, request, offer } = await fixture(t)
  await join(one)
  await join(two)
  await join(three)
  const resize = capacity => edit('updateTripSettings', { ...settings, capacity })
  t.mock.timers.enable({ apis: ['Date'], now: start })
  await resize(3)
  const [a, b, c] = await queue(id)
  assert.equal(a.status, 'offered')
  assert.equal(a.startsAt, b.startsAt)
  assert.equal(c.status, 'waiting')
  assert.equal((await offer()).status, 'full')
  t.mock.timers.setTime(start + hour)
  await resize(2)
  assert.equal((await queue(id))[0].expiresAt, a.expiresAt)
  assert.equal(await actions().validateWaitlistInvite(id, token(b)), null)
  t.mock.timers.setTime(start + 2 * hour)
  await resize(5)
  assert.equal((await offer()).status, 'open')
  assert.equal((await queue(id))[1].startsAt, '2098-01-01T18:00:00.000Z')
  assert.equal((await reserveTripBooking(db, await request(two, token(b)))).status, 'waitlist_invalid')
  assert.equal((await reserveTripBooking(db, await request('public@example.com'))).status, 'created')
  assert.equal((await offer()).status, 'full')
  assert.equal((await reserveTripBooking(db, await request('extra@example.com'))).status, 'trip_full')
  await db.insert(customers).values({ id, userId: actor, name: 'Member', email: one.toUpperCase() })
  const member = { ...await request(one, token(a)), customerId: id, userId: actor, guestEmail: undefined }
  assert.equal((await reserveTripBooking(db, member)).status, 'created')
  assert.deepEqual((await queue(id)).map(r => r.status), ['booked', 'offered', 'offered'])
})

test('unpublish and local departure close links, republishing protects only active queue members', async t => {
  const { id, join, cancel, edit, offer, entries } = await fixture(t)
  await join(one)
  const [old] = await entries()
  await db.update(inquiries).set({ status: 'handled' }).where(eq(inquiries.id, old.id))
  await join(two)
  await join(three)
  await cancel()
  const [history, first] = await queue(id)
  assert.equal(history.status, 'handled')
  assert.equal(first.status, 'offered')
  await edit('setLaunchState', { state: 'closed' })
  assert.equal(await actions().validateWaitlistInvite(id, token(first)), null)
  assert.equal((await queue(id))[1].status, 'waiting')
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2098-04-30T15:59:59Z') })
  await edit('setLaunchState', { state: 'open' })
  const last = (await queue(id))[1]
  assert.notEqual(token(last), token(first))
  assert.equal(await actions().validateWaitlistInvite(id, token(first)), null)
  assert.equal((await offer()).status, 'full')
  assert.equal(last.expiresAt, '2098-04-30T16:00:00.000Z')
  assert.deepEqual(await actions().validateWaitlistInvite(id, token(last)), { expiresAt: '2098-04-30T16:00:00.000Z' })
  t.mock.timers.tick(1000)
  assert.equal((await offer()).status, 'booking_closed')
  assert.equal(await actions().validateWaitlistInvite(id, token(last)), null)
  const closed = ['handled', 'closed', 'closed']
  assert.deepEqual((await queue(id)).map(row => row.status), closed)
  t.mock.timers.tick(144 * hour)
  assert.deepEqual((await queue(id)).map(row => row.status), closed)
  await edit('setLaunchState', { state: 'closed' })
  assert.deepEqual((await queue(id)).map(row => row.status), closed)
})

test('only instructors can read or update, existing bookings cannot take a second place, ordinary enquiries still close', async t => {
  const { id, join, entries } = await fixture(t)
  await join('booked@example.com')
  assert.equal((await entries()).length, 0)
  await join(one)
  const [row] = await queue(id)
  role = 'diver'
  try {
    await assert.rejects(actions().getTripWaitlists(), /Forbidden/)
    await assert.rejects(update(row, 'decline'), /Forbidden/)
  } finally { role = 'instructor' }
  await db.insert(inquiries).values({ id, name: 'Ordinary', email: one, message: 'Details', tripId: id })
  await handleInquiry(form({ inquiryId: id }))
  assert.equal((await entries()).find(r => r.id === id).status, 'handled')
  assert.equal((await queue(id)).length, 1)
})

test('taking a spare place through ordinary checkout resolves the same email’s turn', async t => {
  const { id, join, edit, request, offer } = await fixture(t)
  await join(one)
  await edit('updateTripSettings', { ...settings, capacity: 3 })
  const result = await reserveTripBooking(db, await request(one))
  assert.equal(result.status, 'created')
  assert.equal((await offer()).status, 'open')
  const [row] = await queue(id)
  assert.equal(row.status, 'booked')
  assert.equal(row.bookingId, result.bookingId)
})

test('whole-trip cancellation ends every turn and does not continue expiring people after closure', async t => {
  const { id, join, cancel } = await fixture(t)
  await join(one)
  await join(two)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  await cancel()
  const [first] = await queue(id)
  const result = await tripActions.cancelTrip(form({ tripId: id, reason: 'Test', confirm: 'on', expectedBookings: '[]' }))
  assert.equal(result.status, 'saved')
  assert.equal(await actions().validateWaitlistInvite(id, token(first)), null)
  assert.equal((await update(first, 'contact')).status, 'stale')
  t.mock.timers.setTime(start + 145 * hour)
  assert.deepEqual((await queue(id)).map(row => row.status), ['closed', 'closed'])
})

test('an opening withdrawn and restored at the same timestamp cannot reuse the original invitation', async t => {
  const { id, join, cancel, edit } = await fixture(t)
  await join(one)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  await cancel()
  const [first] = await queue(id)
  const link = token(first)
  const wrong = (link[0] === 'a' ? 'b' : 'a') + link.slice(1)
  assert.equal(await actions().validateWaitlistInvite(id, wrong), null)
  await edit('setLaunchState', { state: 'closed' })
  await edit('setLaunchState', { state: 'open' })
  assert.equal(await actions().validateWaitlistInvite(id, link), null)
  assert.equal((await update(first, 'decline')).status, 'stale')
  assert.notEqual(token((await queue(id))[0]), link)
})

test('a corrected guest email resolves its open turn and passes that place to the next diver', async t => {
  const { id, bookingId, join, edit, offer } = await fixture(t)
  await join(one)
  await join(two)
  await edit('updateTripSettings', { ...settings, capacity: 2 })
  const [first] = await queue(id)
  assert.equal(first.status, 'offered')
  const now = Date.parse(first.startsAt) + hour
  t.mock.timers.enable({ apis: ['Date'], now })
  const email = '  ' + one.toUpperCase() + ' '
  await require('@/lib/portal-actions').correctGuestEmail(form({
    bookingId, expectedGuestEmail: 'booked@example.com', guestEmail: email, confirmedGuestEmail: email,
  }))
  const [booked, next] = await queue(id)
  assert.equal(booked.status, 'booked')
  assert.equal(booked.bookingId, bookingId)
  assert.equal(await actions().validateWaitlistInvite(id, token(first)), null)
  assert.equal(next.status, 'offered')
  assert.equal(next.startsAt, new Date(now).toISOString())
  assert.equal((await offer()).status, 'full')
})

for (const member of [false, true]) test('a legacy request matching a booked ' + (member ? 'member' : 'guest') + ' cannot consume a reopened seat', async t => {
  const { id, bookingId, join, edit } = await fixture(t)
  const email = 'booked@example.com'
  if (member) {
    await db.insert(customers).values({ id, userId: actor, name: 'Member', email: email.toUpperCase() })
    await db.update(bookings).set({ guestEmail: null, customerId: id }).where(eq(bookings.id, bookingId))
  }
  await db.insert(inquiries).values({
    id, tripId: id, name: 'Prior diver', email: '  ' + email + '  ', interest: 'trip', interestDetail: 'waitlist',
    consentAt: new Date(), message: 'Historical interest',
  })
  await join(two)
  await edit('updateTripSettings', { ...settings, capacity: 2 })
  const [booked, next] = await queue(id)
  assert.equal(booked.status, 'booked')
  assert.equal(booked.bookingId, bookingId)
  assert.equal(next.status, 'offered')
})

test('an unrelated guest address correction leaves a pre-existing public place open', async t => {
  const { id, bookingId, edit, offer } = await fixture(t)
  await edit('updateTripSettings', { ...settings, capacity: 2 })
  await db.insert(inquiries).values({
    id, tripId: id, name: 'Prior diver', email: one, interest: 'trip', interestDetail: 'waitlist',
    consentAt: new Date(), message: 'Historical interest without a recorded opening',
  })
  assert.equal((await offer()).status, 'open')
  await require('@/lib/portal-actions').correctGuestEmail(form({
    bookingId, expectedGuestEmail: 'booked@example.com', guestEmail: two, confirmedGuestEmail: two,
  }))
  assert.equal((await offer()).status, 'open')
  const [request] = await queue(id)
  assert.equal(request.status, 'waiting')
  assert.equal(request.invitePath, null)
})

test('private links do not disclose existing bookings before or after use', async t => {
  const { id, join, edit, request } = await fixture(t)
  await join(one)
  await edit('updateTripSettings', { ...settings, capacity: 2 })
  const link = token((await queue(id))[0])
  const status = async (...args) => (await reserveTripBooking(db, await request(...args))).status
  assert.equal(await status('booked@example.com'), 'already_booked')
  assert.equal(await status('booked@example.com', link), 'waitlist_invalid')
  assert.equal(await status(two, link), 'waitlist_invalid')
  const exact = await request(one, link)
  const saved = await reserveTripBooking(db, exact)
  assert.equal(saved.status, 'created')
  assert.equal(await status(one, link), 'waitlist_invalid')
  assert.equal(await status(two, link), 'waitlist_invalid')
  assert.equal((await reserveTripBooking(db, exact)).bookingId, saved.bookingId)
  assert.equal(await status(one), 'already_booked')
  assert.equal(await status(two), 'trip_full')
})
