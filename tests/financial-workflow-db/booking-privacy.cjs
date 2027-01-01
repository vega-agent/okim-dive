const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq, sql } = require('drizzle-orm')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')
const { buildTripStages } = require('../../src/lib/trip-display.ts')
const { reserveTripBooking, offerFingerprint } = require('../../src/lib/booking-reservation.ts')
const { equipmentFromProfile } = require('../../src/lib/diver-equipment.ts')
const { validBookingDob, validEmergencyPhone } = require('../../src/lib/booking-validation.ts')

function inject(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}

test('Malaysia midnight changes the latest valid birth date without an age threshold', () => {
  assert.equal(validBookingDob('2028-02-29', new Date('2028-02-28T15:59:59Z')), false)
  assert.equal(validBookingDob('2028-02-29', new Date('2028-02-28T16:00:00Z')), true)
  assert.equal(validBookingDob('2100-02-29', new Date('2101-01-01T00:00:00Z')), false)
})

test('local and international emergency numbers accept familiar formatting', () => {
  for (const phone of ['1234567', '03-1234 5678', '+1 (234) 567-8901', '012.345.6789', '+123456789012345']) {
    assert.equal(validEmergencyPhone(phone), true)
  }
})

test('scheduled checkout records only the privacy version the diver accepted', async t => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool, { schema })
  const id = 'privacy-' + randomUUID()
  t.diagnostic('Rollback fixture ' + id)
  const rollback = Error('rollback privacy fixtures')
  try {
    await assert.rejects(db.transaction(async tx => {
      let session = null
      inject('@/db', { db: tx, transactionDb: tx })
      inject('@/auth', { auth: async () => session })
      inject('next/cache', { revalidatePath() {} })
      const sent = []
      inject('../../src/lib/emails.ts', { async sendDepositPromptEmail(message) { sent.push(message); return true } })
      // Simulate a change after the reservation lock is released. Only the in-memory
      // sender is reachable here. The real email gate stays closed for the whole run.
      let beforeDelivery
      const notifications = require.resolve('../../src/lib/booking-notifications.ts')
      const { attemptBookingAcknowledgment } = require(notifications)
      require.cache[notifications].exports = {
        async attemptBookingAcknowledgment(id, booking, deps) {
          assert.equal(deps.suppressed, true)
          if (!beforeDelivery) return attemptBookingAcknowledgment(id, booking, deps)
          await beforeDelivery(id)
          return attemptBookingAcknowledgment(id, booking, { ...deps, suppressed: false })
        },
      }
      const { createBooking } = require('../../src/lib/booking-actions.ts')
      const { localEmailsDisabled } = require('../../src/lib/local-email-gate.ts')
      assert.ok(localEmailsDisabled())

      await tx.insert(schema.users).values({ id, email: id + '@example.com' })
      await tx.insert(schema.customers).values({ id, userId: id, name: 'Member', email: id + '@example.com' })
      const [trip] = await tx.insert(schema.trips).values({
        id, slug: id, salesMode: 'scheduled', titleEn: 'Test', titleZh: '测试', status: 'open', published: true,
        depositValue: '360', priceAmount: '1200', capacity: 8, reqInsurance: true, reqMedical: true,
        travelStart: new Date('2098-06-12T00:00:00Z'), travelEnd: new Date('2098-06-14T00:00:00Z'), balanceDueDate: '2098-06-04',
      }).returning()
      const [deposit] = await tx.insert(schema.tripDeposits).values({
        id: id + '-D', tripId: id, sort: 0, amount: '360', dueDate: '2098-06-01', dueDays: 11,
      }).returning()
      const offer = offerFingerprint(trip, buildTripStages(trip, [deposit]))
      const policy = (kind, version, bodyZh = '测试 ' + version) => tx.insert(schema.policyVersions).values({
        id: id + kind + version, kind, version, bodyEn: 'Test ' + version, bodyZh,
      })
      for (const kind of ['refund', 'terms']) await policy(kind, 901)
      const privacy = id + 'privacy901'
      const form = (overrides = {}) => {
        const data = new FormData()
        for (const [key, value] of Object.entries({
          ...(session ? { expectedCustomerId: id } : { mode: 'guest', guestEmail: 'guest-' + id + '@example.com' }),
          operationKey: randomUUID(), acceptedOffer: offer, name: 'Sample', cert_level: 'Open Water', logged_dives: '3',
          emergency_name: 'Private contact', emergency_phone: '+60 (12) 345-6789', dob: '2000-02-29',
          insurance: 'on', medical: 'on', accept_policy: 'on', accept_deposits: 'on', accept_privacy: 'on',
          refund_version_id: id + 'refund901', terms_version_id: id + 'terms901', privacy_version_id: privacy,
          locale: session ? 'zh' : 'en', equipment: JSON.stringify(equipmentFromProfile(null)), ...overrides,
        })) if (value !== undefined) data.set(key, value)
        return data
      }
      const counts = async () => (await tx.execute(sql`select
        (select count(*) from bookings) as bookings, (select count(*) from booking_stages) as stages,
        (select count(*) from invoices) as invoices, (select count(*) from audit_log) as events,
        (select count(*) from bookings where acknowledgment_attempted_at is not null) as acknowledgments`)).rows[0]
      const scenario = async (label, fn) => t.test(label, async () => {
        await tx.execute(sql`savepoint scenario`)
        try { await fn() } finally { await tx.execute(sql`rollback to savepoint scenario`) }
      })
      const reject = async (data, status = 'invalid') => {
        const before = await counts()
        assert.equal((await createBooking(id, data)).status, status)
        assert.deepEqual(await counts(), before)
      }
      await scenario('no privacy document prevents checkout', () => reject(form(), 'policy_changed'))
      await policy('privacy', 901)
      const email = id + '@example.com'
      const other = id + '-other'
      const changeCustomer = fields => tx.update(schema.customers).set(fields).where(eq(schema.customers.id, id))
      const changeAccount = fields => tx.update(schema.users).set(fields).where(eq(schema.users.id, id))
      const changeBooking = fields => bookingId => tx.update(schema.bookings).set(fields).where(eq(schema.bookings.id, bookingId))
      for (const [label, sessionEmail, change] of [
        ['verified member', ' ' + email.toUpperCase() + ' ', () => tx.update(schema.trips).set({ titleEn: 'Later' }).where(eq(schema.trips.id, id))],
        ['missing session address', null, () => {}],
        ['different session address', 'other@example.com', () => {}],
        ['different account address', email, () => changeAccount({ email: 'other@example.com' })],
        ['different customer address', email, () => changeCustomer({ email: 'other@example.com' })],
        ['unverified account', email, () => changeAccount({ emailVerified: null })],
        ['merged customer', email, () => changeCustomer({ mergedInto: other })],
        ['reassigned account', email, () => changeCustomer({ userId: other })],
        ['reassigned booking', email, changeBooking({ customerId: other })],
        ['different original account', email, bookingId => tx.update(schema.auditLog)
          .set({ actorUserId: other }).where(eq(schema.auditLog.entityId, bookingId))],
        ['guest booking', email, changeBooking({ customerId: null, guestEmail: email })],
        ['different booking operation', email, changeBooking({ requestOperationKey: randomUUID() })],
      ]) await scenario('member acknowledgement checks ' + label, async () => {
        await changeAccount({ emailVerified: new Date(), email: email.toUpperCase() })
        await changeCustomer({ email: ' ' + email + ' ' })
        await tx.insert(schema.users).values({ id: other, email, emailVerified: new Date() })
        await tx.insert(schema.customers).values({ id: other, userId: id, name: 'Other', email })
        session = { user: { id, customerId: id, email: sessionEmail } }
        beforeDelivery = change
        sent.length = 0
        try {
          const result = await createBooking(id, form())
          assert.equal(result.status, 'created')
          if (label === 'verified member') {
            assert.equal(sent.length, 1)
            assert.equal(sent[0].to, email)
            assert.equal(sent[0].guest, false)
            assert.equal(sent[0].locale, 'en')
            assert.equal(sent[0].departure.titleEn, 'Test')
            assert.equal(result.acknowledgment, 'provider_accepted')
          } else {
            assert.equal(sent.length, 0)
            assert.equal(result.acknowledgment, 'failed')
            const events = await tx.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, result.bookingId))
            assert.equal(events.find(event => event.action === 'booking_acknowledgment').meta.notifyIris, true)
          }
        } finally { session = null; beforeDelivery = undefined }
      })
      for (const [field, value] of [
        ['titleEn', 'Renamed'], ['titleZh', '新行程'],
        ['travelStart', new Date('2098-06-13T00:00:00Z')], ['travelEnd', new Date('2098-06-15T00:00:00Z')],
      ]) await scenario('review required after a change to ' + field, async () => {
        await tx.update(schema.trips).set({ [field]: value }).where(eq(schema.trips.id, id))
        await reject(form(), 'offer_changed')
      })
      await scenario('a scheduled booking needs a complete departure', async () => {
        for (const travelEnd of [null, new Date('2098-06-11T00:00:00Z')]) {
          await tx.update(schema.trips).set({ travelEnd }).where(eq(schema.trips.id, id))
          await reject(form(), 'trip_unavailable')
        }
      })
      await scenario('an unrequested declaration is neither required nor recorded', async () => {
        for (const [reqInsurance, reqMedical] of [[false, false], [true, false], [false, true]]) {
          const changes = { reqInsurance, reqMedical }
          await tx.update(schema.trips).set(changes).where(eq(schema.trips.id, id))
          const saved = await createBooking(id, form({
            acceptedOffer: offerFingerprint({ ...trip, ...changes }, buildTripStages(trip, [deposit])),
            guestEmail: randomUUID() + '@example.com',
            insurance: reqInsurance ? 'on' : undefined, medical: reqMedical ? 'on' : undefined,
          }))
          assert.equal(saved.status, 'created')
          const [booking] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, saved.bookingId))
          assert.equal(booking.declarations.insurance, reqInsurance || undefined)
          assert.equal(booking.declarations.medical, reqMedical || undefined)
        }
      })
      await scenario('the accepted policy stays current through commit', async () => {
        assert.equal((await createBooking(id, form())).status, 'created')
        // A publisher needs ROW EXCLUSIVE to insert. A row lock on yesterday's
        // version alone would still allow a new version before we commit.
        await assert.rejects(db.transaction(other => other.execute(
          sql`lock table policy_versions in row exclusive mode nowait`
        )), err => err.cause?.code === '55P03')
      })
      for (const kind of ['privacy', 'refund', 'terms']) {
        await scenario('latest incomplete ' + kind + ' cannot fall back to an older version', async () => {
          await policy(kind, 902, ' \t ')
          await reject(form({ [kind + '_version_id']: id + kind + 902 }), 'policy_changed')
        })
      }
      for (const role of ['guest', 'member']) {
        session = role === 'guest' ? null : { user: { id, customerId: id } }
        await scenario(role + ' replays only the accepted departure after an edit', async () => {
          const [current] = await tx.update(schema.trips).set({
            departureTimezone: 'Asia/Kuala_Lumpur', travelStart: new Date('2098-06-11T16:00:00Z'),
            travelEnd: new Date('2098-06-13T16:00:00Z'), travelDatesEn: 'Wrong', travelDatesZh: '错误',
          }).where(eq(schema.trips.id, id)).returning()
          const data = form({ acceptedOffer: offerFingerprint(current, buildTripStages(current, [deposit])),
            travelStart: '2099-01-01', travelEnd: '2099-01-02', titleEn: 'Fake', titleZh: '伪造' })
          const saved = await createBooking(id, data)
          const departure = { titleEn: 'Test', titleZh: '测试', start: '2098-06-12', end: '2098-06-14' }
          assert.equal(saved.status, 'created')
          assert.deepEqual(saved.departure, departure)
          const before = await counts()
          const events = await tx.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, saved.bookingId))
          const accepted = events.find(event => event.action === 'booking_policy_accepted')
          assert.deepEqual(accepted.meta.departure, departure)
          const [updated] = await tx.update(schema.trips).set({ titleEn: 'Changed', titleZh: '已更改',
            travelStart: new Date('2099-01-01T00:00:00Z'), travelEnd: new Date('2099-01-04T00:00:00Z'),
          }).where(eq(schema.trips.id, id)).returning()
          assert.deepEqual(await createBooking(id, data), { ...saved, replay: true })
          await reject(form({ operationKey: data.get('operationKey'), acceptedOffer: offerFingerprint(updated, buildTripStages(updated, [deposit])) }))
          const replaceDeparture = value => tx.update(schema.auditLog)
            .set({ meta: { ...accepted.meta, departure: value } }).where(eq(schema.auditLog.id, accepted.id))
          await replaceDeparture({ ...departure, unrelated: 'Private' })
          assert.deepEqual(await createBooking(id, data), { ...saved, replay: true })
          // Simulate a historic acceptance without recorded travel dates.
          for (const value of [undefined, { ...departure, end: '2098-06-31' }, { ...departure, end: '2098-06-10' }]) {
            await replaceDeparture(value)
            assert.deepEqual(await createBooking(id, data), { ...saved, departure: null, replay: true })
          }
          assert.deepEqual(await counts(), before)
        })
        await scenario(role + ' must affirm privacy separately', async () => {
          for (const accept_privacy of [undefined, 'off', 'true', ' on']) await reject(form({ accept_privacy }))
          for (const key of ['accept_policy', 'accept_deposits', 'insurance', 'medical', 'locale', 'privacy_version_id']) {
            await reject(form({ [key]: undefined }))
          }
          await reject(form({ privacy_version_id: ' ' }))
          await reject(form({ privacy_version_id: privacy.padEnd(201) }))
          await reject(form({ locale: 'invalid' }))
        })
        await scenario(role + ' rejects duplicate or non-text fields', async () => {
          for (const key of ['accept_privacy', 'privacy_version_id', 'accept_policy', 'locale', 'dob', 'emergency_phone', 'medical']) {
            const data = form()
            data.append(key, data.get(key))
            await reject(data)
          }
          await reject(form({ emergency_name: new Blob(['Test']) }))
        })
        await scenario(role + ' rejects malformed, impossible and future dates', async () => {
          for (const dob of ['2025-02-29', '2000-13-01', '0000-01-01', '2000-2-2', '2099-12-31', '2000-02-29 ', '2000-02-29'.padEnd(20) + 'x']) {
            await reject(form({ dob }))
          }
        })
        await scenario(role + ' rejects unusable numbers before trimming or truncation', async () => {
          for (const emergency_phone of ['text', '00000000', '123456', '+01234567', '1+2345678', '(12345678', '1234567890123456',
            '12345678\n', '12345678'.padEnd(40) + 'x', '12345678'.padEnd(41)]) await reject(form({ emergency_phone }))
        })
        const declarations = { dob: '2000-02-29', emergencyPhone: '(03) 1234 5678', locale: 'en', medical: true, insurance: true }
        const direct = {
          slug: id, name: 'Test', equipment: {}, acceptedOffer: offer, operationKey: randomUUID(), declarations,
          userId: session ? id : null, customerId: session ? id : null, guestEmail: session ? undefined : 'guest-' + id + '@example.com',
          refundVersionId: id + 'refund901', termsVersionId: id + 'terms901', privacyVersionId: privacy, privacyAccepted: true,
        }
        await scenario(role + ' late invoice failure rolls the reservation back', async () => {
          const first = await reserveTripBooking(tx, direct)
          assert.equal(first.status, 'created')
          const [invoice] = await tx.select().from(schema.invoices).where(eq(schema.invoices.bookingId, first.bookingId))
          // Reserve the next invoice number without using a numbered ID.
          const next = invoice.number.replace(/\d+$/, n => String(Number(n) + 1).padStart(n.length, '0'))
          await tx.insert(schema.invoices).values({ id, bookingId: first.bookingId, number: next })
          const before = await counts()
          await assert.rejects(reserveTripBooking(tx, { ...direct, operationKey: randomUUID(), userId: null,
            customerId: null, guestEmail: 'second-' + id + '@example.com' }), err => err.cause?.code === '23505')
          assert.deepEqual(await counts(), before)
        })
        await scenario(role + ' direct calls must enforce consent, locale and contact checks', async () => {
          const before = await counts()
          for (const invalid of [
            { privacyAccepted: false }, { privacyAccepted: 'on' }, { privacyVersionId: undefined },
            ...[{ dob: '2001-02-29' }, { dob: '2099-01-01' }, { emergencyPhone: '000' }, { emergencyPhone: 12345678 },
              { locale: undefined }, { medical: false }, { insurance: false }].map(changes => ({ declarations: { ...declarations, ...changes } })),
          ]) assert.equal((await reserveTripBooking(tx, { ...direct, ...invalid })).status, 'invalid')
          assert.deepEqual(await counts(), before)
          assert.equal((await reserveTripBooking(tx, direct)).status, 'created')
        })
        await scenario(role + ' rejects superseded evidence for a new operation', async () => {
          await policy('privacy', 902)
          await reject(form(), 'policy_changed')
          assert.equal((await reserveTripBooking(tx, direct)).status, 'policy_changed')
        })
        await scenario(role + ' pins historical evidence and replays only the same intent', async () => {
          const data = form({ acceptedAt: 'fake', privacyAccepted: 'fake' })
          const before = Date.now()
          const saved = await createBooking(id, data)
          assert.equal(saved.status, 'created')
          assert.equal(saved.acknowledgment, 'suppressed')
          const after = Date.now()
          const initial = await counts()
          assert.equal((await tx.select().from(schema.invoices).where(eq(schema.invoices.bookingId, saved.bookingId))).length, 1)
          assert.equal((await tx.select().from(schema.bookingStages).where(eq(schema.bookingStages.bookingId, saved.bookingId))).length, 2)
          await policy('privacy', 902)
          const [booking] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, saved.bookingId))
          assert.equal(booking.customerId, session ? id : null)
          assert.equal(booking.declarations.privacyVersionId, privacy)
          assert.equal(booking.declarations.privacyAccepted, true)
          assert.ok(booking.acceptedAt >= before && booking.acceptedAt <= after)
          const [original] = await tx.select().from(schema.policyVersions).where(eq(schema.policyVersions.id, booking.declarations.privacyVersionId))
          const acceptedBody = booking.declarations.locale === 'zh' ? original.bodyZh : original.bodyEn
          assert.equal(acceptedBody, role === 'guest' ? 'Test 901' : '测试 901')
          const events = await tx.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, saved.bookingId))
          const accepted = events.filter(event => event.action === 'booking_policy_accepted')
          assert.equal(accepted.length, 1)
          const { meta, actorUserId } = accepted[0]
          assert.equal(actorUserId, session ? id : null)
          assert.equal(meta.privacyVersionId, privacy)
          assert.equal(meta.privacyAccepted, true)
          assert.equal(meta.locale, role === 'guest' ? 'en' : 'zh')
          assert.equal(meta.locale, booking.declarations.locale)
          assert.equal(meta.acceptedAt, booking.acceptedAt.toISOString())
          assert.doesNotMatch(JSON.stringify([events, saved]), /Private contact|2000-02-29|345-6789|@example.com|Test 901|测试 901/)
          assert.deepEqual(await createBooking(id, data), { ...saved, replay: true })
          const operationKey = data.get('operationKey')
          await reject(form({ operationKey, privacy_version_id: id + 'privacy902' }))
          await reject(form({ operationKey, locale: session ? 'en' : 'zh' }))
          await reject(form({ operationKey, accept_privacy: 'off' }))
          assert.deepEqual(await counts(), initial)
        })
      }
      throw rollback
    }), err => err === rollback)
  } finally { await pool.end() }
})
