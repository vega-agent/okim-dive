const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq, sql } = require('drizzle-orm')
const { getURLFromRedirectError } = require('next/dist/client/components/redirect')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')

function inject(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}

test('enquiry and waitlist consent only authorise follow-up', async t => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool, { schema })
  const tripId = 'enquiry-' + randomUUID()
  const slug = 'full-' + tripId
  const email = tripId + '@example.com'
  const rollback = Error('rollback enquiry fixtures')
  t.diagnostic('Rollback fixture ' + tripId)
  try {
    await assert.rejects(db.transaction(async tx => {
      inject('@/db', { db: tx, transactionDb: tx })
      inject('@/auth', { auth: async () => null })
      const { submitInquiry } = require('../../src/lib/contact-action.ts')
      const { registerInterest } = require('../../src/lib/seamless-actions.ts')
      assert.ok(require('../../src/lib/local-email-gate.ts').localEmailsDisabled())
      await tx.insert(schema.trips).values({
        id: tripId, slug, salesMode: 'scheduled', titleEn: 'Test', titleZh: '测试', status: 'full', published: true,
        depositValue: '360', priceAmount: '1200', capacity: 8,
        travelStart: new Date('2098-06-12T00:00:00Z'), travelEnd: new Date('2098-06-14T00:00:00Z'), balanceDueDate: '2098-06-04',
      })
      await tx.insert(schema.tripDeposits).values({
        id: tripId + '-D', tripId, sort: 0, amount: '360', dueDate: '2098-06-01', dueDays: 11,
      })
      const form = values => {
        const data = new FormData()
        for (const [key, value] of Object.entries({
          name: 'Enquiry Sender', email, whatsapp: '+60 12 345 6789', message: 'Private message',
          interest: 'general-question', tripId, locale: 'en',
        })) data.set(key, value)
        for (const value of values) data.append('consent', value)
        return data
      }
      const waitlist = (data, result) => assert.rejects(registerInterest(data), error => {
        assert.equal(getURLFromRedirectError(error), '/trips/' + slug + '?interest=' + result)
        return true
      })
      const counts = async () => (await tx.execute(sql`select
        (select count(*) from inquiries) as inquiries, (select count(*) from bookings) as bookings,
        (select count(*) from audit_log) as events`)).rows[0]
      const scenario = (label, fn) => t.test(label, async () => {
        await tx.execute(sql`savepoint scenario`)
        try { await fn() } finally { await tx.execute(sql`rollback to savepoint scenario`) }
      })
      for (const [label, submit] of [
        ['contact', async data => assert.deepEqual(await submitInquiry(data), { status: 'error' })],
        ['waitlist', data => waitlist(data, 'error')],
      ]) {
        await scenario(label + ' rejects missing, refused, malformed and duplicate choices before insert', async () => {
          const before = await counts()
          for (const values of [[], ['off'], [''], [' on '], ['true'], [new Blob(['on'])], ['off', 'on'], ['on', 'off'], ['on', 'on']]) {
            await submit(form(values))
            assert.deepEqual(await counts(), before)
          }
        })
      }
      for (const interest of ['general-question', 'trip:' + tripId, 'waitlist']) {
        await scenario(interest + ' keeps the sender and choice time on the enquiry', async () => {
          const data = form(['on'])
          const legacyId = tripId + '-legacy'
          if (interest === 'waitlist') await tx.insert(schema.auditLog).values({
            id: legacyId, action: 'interest_registered', entity: 'trip', entityId: tripId, meta: { email },
          })
          const before = await counts()
          const start = Date.now()
          if (interest === 'waitlist') await waitlist(data, 'registered')
          else {
            data.set('interest', interest)
            assert.deepEqual(await submitInquiry(data), { status: 'success' })
          }
          const rows = await tx.select().from(schema.inquiries).where(eq(schema.inquiries.email, email))
          assert.equal(rows.length, 1)
          const [row] = rows
          t.diagnostic('Rollback enquiry ' + row.id)
          assert.equal(row.name, data.get('name'))
          assert.equal(row.whatsapp, data.get('whatsapp'))
          assert.equal(row.interestDetail, interest)
          assert.equal(row.tripId, interest === 'general-question' ? null : tripId)
          assert.equal(row.status, 'new')
          assert.ok(row.consentAt.getTime() >= start && row.consentAt.getTime() <= Date.now())
          const after = await counts()
          assert.equal(Number(after.inquiries) - Number(before.inquiries), 1)
          assert.equal(after.bookings, before.bookings)
          assert.equal(Number(after.events) - Number(before.events), interest === 'waitlist' ? 1 : 0)
          if (interest === 'waitlist') {
            const events = await tx.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, tripId))
            assert.equal(events.length, 2)
            assert.deepEqual(events.find(event => event.id === legacyId).meta, { email })
            const event = events.find(event => event.id !== legacyId)
            t.diagnostic('Rollback waitlist event ' + event.id)
            assert.equal(event.entity, 'trip')
            assert.equal(event.action, 'interest_registered')
            assert.equal(event.actorUserId, null)
            assert.deepEqual(event.meta, { inquiryId: row.id })
            for (const value of [row.name, row.email, row.whatsapp, row.message, data.get('message')]) {
              assert.ok(!JSON.stringify(event).includes(value))
            }
          }
        })
      }
      throw rollback
    }), error => error === rollback)
  } finally { await pool.end() }
})
