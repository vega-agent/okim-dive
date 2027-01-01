const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { classFixture, form, actor } = require('../support/tioman-class-fixture.cjs')

test('Iris manages a private hold through expiry, reduction, a shop change and a roster correction', async () => {
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  await classFixture(
    async ({ tx, client }) => {
      const {
        saveTiomanBooking,
        manageTiomanRoster,
        changeTiomanHold,
      } = require('../../src/lib/tioman-booking-actions.ts')
      const { readPublicRoster, submitPublicRoster } = require('../../src/lib/tioman-public-roster.ts')
      const { tiomanRosterSize, IRIS_INSTRUCTOR_ID } = require('../../src/lib/tioman-bookings.ts')
      await client.query('UPDATE users SET "emailVerified"=now() WHERE id=$1', [actor])
      const dates = {
        shop: 'Test shop',
        instructorId: IRIS_INSTRUCTOR_ID,
        shopConfirmed: 'on',
        instructorConfirmed: 'on',
        startDay: '2099-02-03',
        endDay: '2099-02-03',
      }
      const booking = form({
        ...dates,
        mode: 'create',
        mutationKey: randomUUID(),
        kind: 'fun_dive',
        capacity: 3,
        entryMode: 'organiser',
        intakeChannel: 'whatsapp',
        organiserName: 'A',
        organiserPhone: '+60111111111',
        shopHoldGranted: 'on',
        deadline: '2099-02-01',
        participants: JSON.stringify([{ name: 'Prefilled', price: '140' }, { price: '180' }, { price: '210' }]),
      })
      const saved = await saveTiomanBooking(booking)
      assert.equal(saved.status, 'saved', JSON.stringify(saved))
      assert.deepEqual(await saveTiomanBooking(booking), saved)
      const { activityId, partyId } = saved
      async function state() {
        return (
          await client.query(
            'SELECT p.version, a.version AS activity_version, r.link_id FROM tioman_parties p JOIN tioman_activities a ON a.id=p.activity_id JOIN tioman_rosters r ON r.id=p.roster_id WHERE p.id=$1',
            [partyId],
          )
        ).rows[0]
      }
      const manage = async (action, data = {}) =>
        manageTiomanRoster(
          form({
            action,
            activityId,
            partyId,
            expectedVersion: (await state()).activity_version,
            mutationKey: randomUUID(),
            ...data,
          }),
        )
      async function extend() {
        const s = await state()
        return changeTiomanHold(
          form({
            action: 'extend',
            activityId,
            partyId,
            expectedVersion: s.version,
            expectedActivityVersion: s.activity_version,
            mutationKey: randomUUID(),
            deadline: '2099-02-02',
            shopHoldConfirmed: 'on',
          }),
        )
      }
      let linkId = (await state()).link_id
      const open = await readPublicRoster(tx, linkId)
      assert.equal(open.status, 'open')
      assert.equal(open.places.length, 3)
      await client.query("UPDATE tioman_parties SET hold_deadline='2000-01-01' WHERE id=$1", [partyId])
      assert.equal((await readPublicRoster(tx, linkId)).status, 'paused')
      assert.equal((await submitPublicRoster(tx, linkId, [])).status, 'paused')
      assert.equal(await tiomanRosterSize(tx, activityId), 3)

      process.env.OKIM_REGISTRATION_OWNER_USER_ID = 'another-person'
      try {
        await assert.rejects(extend(), /Forbidden/)
        await assert.rejects(manage('remove', { placeId: open.places[0].id }), /Forbidden/)
      } finally {
        process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
      }
      assert.equal((await extend()).status, 'saved')
      assert.equal((await readPublicRoster(tx, linkId)).status, 'open')
      const blank = open.places.find((p) => !p.name)
      assert.equal((await manage('remove', { placeId: blank.id })).status, 'saved')
      assert.equal(await tiomanRosterSize(tx, activityId), 2)
      assert.equal((await readPublicRoster(tx, linkId)).status, 'unavailable')
      linkId = (await state()).link_id
      const rescheduled = await saveTiomanBooking(
        form({
          ...dates,
          mode: 'reschedule',
          shop: 'Changed shop',
          partyId,
          activityId,
          expectedVersion: (await state()).activity_version,
          mutationKey: randomUUID(),
        }),
      )
      assert.equal(rescheduled.status, 'saved')
      assert.equal((await readPublicRoster(tx, linkId)).status, 'unavailable')
      assert.equal((await manage('rotate')).field, 'shopHoldConfirmed')
      assert.equal((await extend()).status, 'saved')
      assert.equal((await readPublicRoster(tx, linkId)).status, 'unavailable')
      assert.equal((await manage('rotate')).status, 'saved')
      linkId = (await state()).link_id
      const entries = (await readPublicRoster(tx, linkId)).places.map((p, i) => ({
        id: p.id,
        name: p.name || 'Guest',
        email: 'roster-' + i + '@example.com',
      }))
      assert.equal(entries.length, 2)
      assert.equal((await submitPublicRoster(tx, linkId, entries)).status, 'submitted')
      const [first, second] = entries
      assert.equal(
        (await manage('correct', { participantId: first.id, name: 'Corrected', email: second.email })).field,
        'duplicateEmail',
      )
      assert.equal(
        (await manage('correct', { participantId: first.id, name: 'Corrected', email: 'corrected@example.com' }))
          .status,
        'saved',
      )
      const {
        rows: [diver],
      } = await client.query('SELECT name,email FROM tioman_participants WHERE id=$1', [first.id])
      assert.deepEqual(diver, { name: 'Corrected', email: 'corrected@example.com' })
      assert.equal((await readPublicRoster(tx, linkId)).status, 'submitted')
    },
    { kind: 'fun_dive' },
  )
})

test('recording attendance closes new link allocations while preserving a prior reservation', async () => {
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
  await classFixture(
    async ({ tx, client, activityId, version, students, pay }) => {
      await client.query('UPDATE users SET "emailVerified"=now() WHERE id=$1', [actor])
      await client.query('UPDATE tioman_activities SET capacity=6 WHERE id=$1', [activityId])
      const {
        saveTiomanBooking,
        manageTiomanRoster,
        changeTiomanHold,
      } = require('../../src/lib/tioman-booking-actions.ts')
      const { readPublicRoster, submitPublicRoster } = require('../../src/lib/tioman-public-roster.ts')
      const { recordTiomanOutcome, recordTiomanPayment } = require('../../src/lib/tioman-payment-actions.ts')
      const join = async (entryMode, entries) =>
        saveTiomanBooking(
          form({
            mode: 'join',
            intakeChannel: 'whatsapp',
            entryMode,
            activityId,
            expectedVersion: await version(),
            mutationKey: randomUUID(),
            organiserName: 'Waiting organiser',
            organiserPhone: '+60122222222',
            participants: JSON.stringify(entries),
            shopHoldGranted: 'on',
            extraSpace: 'on',
            privateConsent: 'on',
            deadline: '2098-01-01',
          }),
        )
      const reserved = await join('organiser', [{ price: '200' }])
      assert.equal(reserved.status, 'saved')
      const state = async () =>
        (
          await client.query(
            'SELECT p.version, r.link_id FROM tioman_parties p JOIN tioman_rosters r ON r.id=p.roster_id WHERE p.id=$1',
            [reserved.partyId],
          )
        ).rows[0]
      await pay([[0, 20000]])
      const seen = await recordTiomanOutcome(
        form({
          activityId,
          participantId: students[0],
          expectedVersion: await version(),
          mutationKey: randomUUID(),
          outcome: 'complete',
          attendanceConfirmed: 'on',
          reportConfirmed: 'on',
        }),
      )
      assert.equal(seen.status, 'saved', JSON.stringify(seen))
      assert.equal((await join('organiser', [{ price: '200' }])).field, 'attendanceHistory')
      assert.equal(
        (
          await manageTiomanRoster(
            form({
              action: 'grow',
              partyId: reserved.partyId,
              activityId,
              expectedVersion: await version(),
              mutationKey: randomUUID(),
              participants: JSON.stringify([{ price: '200' }]),
              extraSpace: 'on',
              privateConsent: 'on',
              deadline: '2098-01-02',
            }),
          )
        ).field,
        'attendanceHistory',
      )
      assert.equal(
        (await join('manual', [{ name: 'Extra', email: 'extra@example.com', price: '200' }])).status,
        'saved',
      )
      const link = (await state()).link_id
      const places = (await readPublicRoster(tx, link)).places
      assert.equal(
        (
          await submitPublicRoster(tx, link, [
            { id: places[0].id, name: 'Reserved', email: 'reserved@example.com' },
          ])
        ).status,
        'submitted',
      )
      assert.equal(
        (
          await changeTiomanHold(
            form({
              partyId: reserved.partyId,
              activityId,
              action: 'release',
              expectedVersion: (await state()).version,
              expectedActivityVersion: await version(),
              mutationKey: randomUUID(),
            }),
          )
        ).status,
        'saved',
      )
      const late = form({
        activityId,
        expectedVersion: await version(),
        mutationKey: randomUUID(),
        payerName: 'Buyer',
        payerPhone: '555',
        bankDate: '2025-03-01',
        reference: randomUUID(),
        receivingAccount: 'Main', bankId: randomUUID(),
        total: '100',
        shopReconfirmed: 'on',
        allocations: JSON.stringify([{ participantId: places[0].id, amount: '100' }]),
      })
      process.env.OKIM_REGISTRATION_OWNER_USER_ID = 'another-person'
      try {
        await assert.rejects(recordTiomanPayment(late), /Forbidden/)
      } finally {
        process.env.OKIM_REGISTRATION_OWNER_USER_ID = actor
      }
      assert.equal((await recordTiomanPayment(late)).status, 'saved')
      assert.equal((await readPublicRoster(tx, link)).status, 'unavailable')
    },
    { kind: 'fun_dive' },
  )
})
