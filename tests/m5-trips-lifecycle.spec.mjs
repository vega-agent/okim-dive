import { expect, test } from '@playwright/test'
import { eq, sql } from 'drizzle-orm'
import { trips, bookings, bookingStages, customers, settings, auditLog } from '../src/db/schema.ts'
import { instructorAccess } from '../src/lib/instructor-access.ts'
import { actionForm, withLocalTripActions } from './support/local-payment-db.mjs'

test('trip settings freeze the rate at creation, require bilingual content and protect launched slugs and capacity', async () => {
  await withLocalTripActions(async ({ actor, tx, tripActions: actions }) => {
    const rate = value => actions.updateSettings(actionForm({ key: 'default_rm_rate', rmRate: value }))
    const create = async title => {
      await expect(actions.createTrip(actionForm({ titleEn: title }))).rejects.toMatchObject({ path: expect.stringMatching(/^\/portal\/trips\/TRP-/) })
      const [trip] = await tx.select().from(trips).where(eq(trips.titleEn, title))
      return trip
    }
    await rate('3.25')
    const first = await create(actor)
    await rate('4.05')
    const second = await create(actor + '-next')
    expect([first.rmRate, second.rmRate]).toEqual(['3.2500', '4.0500'])
    const readTrip = async () => (await tx.select().from(trips).where(eq(trips.id, first.id)))[0]
    const edit = async values => actionForm({ expectedUpdatedAt: (await readTrip()).updatedAt.toISOString(), ...values })
    const facts = { tripId: first.id, titleEn: actor, titleZh: '合成测试行程', locationKey: 'malaysia',
      currency: 'SGD', priceAmount: '500', depositAmount: ['50', '100'], depositDueDate: ['2099-01-01', '2099-02-01'],
      balanceDueDate: '2099-03-01', travelStart: '2099-04-01', travelEnd: '2099-04-05', capacity: 2, minParticipants: 1,
    }
    await actions.updateTripSettings(await edit(facts))
    const content = { tripId: first.id, summary: 'Test reef', highlights: ['Reef'], itinerary: ['Day one'], included: ['Guide'] }
    await actions.updateTripContent(await edit({ ...content, locale: 'en' }))
    const launch = async state => actions.setLaunchState(await edit({ tripId: first.id, state }))
    expect(await launch('open')).toMatchObject({ status: 'blocked' })
    await actions.updateTripContent(await edit({ tripId: first.id, locale: 'zh', summary: '礁石', highlights: ['礁石'], itinerary: ['第一天'], included: ['向导'] }))
    await launch('open')
    expect(await readTrip()).toMatchObject({ published: true, status: 'open', rmRate: '3.2500', costDisplayEn: 'SGD 500.00', costDisplayZh: 'SGD 500.00' })
    await actions.updateTripSettings(await edit({ ...facts, titleEn: actor + '-renamed', priceAmount: '450' }))
    const updated = await readTrip()
    expect(updated.slug).toBe(first.slug)
    expect([updated.costDisplayEn, updated.costDisplayZh]).toEqual(['SGD 450.00', 'SGD 450.00'])
    expect([updated.balanceTextEn, updated.balanceTextZh].every(value => value.includes('300.00') && value.includes('2099-03-01'))).toBe(true)
    for (const index of [1, 2]) {
      const id = actor + '-' + index
      await tx.insert(customers).values({ id, name: id, email: id + '@example.com' })
      await tx.insert(bookings).values({ id, customerId: id, productId: first.id, status: 'awaiting_deposit', currency: 'SGD', originalPriceAmount: '450', departureTimezone: updated.departureTimezone, declarations: {} })
      await tx.insert(bookingStages).values([
        { id: id + '-1', bookingId: id, position: 1, kind: 'deposit', amount: '50', dueDate: '2099-01-01' },
        { id: id + '-2', bookingId: id, position: 2, kind: 'deposit', amount: '100', dueDate: '2099-02-01' },
        { id: id + '-3', bookingId: id, position: 3, kind: 'final', amount: '300', dueDate: '2099-03-01' },
      ])
    }
    await expect(actions.updateTripSettings(await edit({ ...facts, capacity: 1 }))).rejects.toThrow(/Capacity cannot drop below 2/)
    await expect(launch('draft')).rejects.toThrow(/bookings/)
    await expect(actions.deleteDraft(actionForm({ tripId: first.id }))).rejects.toThrow(/without bookings/)
    await launch('closed')
    expect(await readTrip()).toMatchObject({ capacity: 2, slug: first.slug, published: false, status: 'open' })

    await actions.updateSettings(actionForm({ key: 'points_rules', earnRate: 1, redeemValue: 0.05, expiryMonths: 12, capPct: 15 }))
    await actions.updateSettings(actionForm({ key: 'payment_instructions', instructionsEn: 'Test transfer', instructionsZh: '测试转账' }))
    const [stored] = await tx.select().from(settings).where(eq(settings.key, 'instructor_emails'))
    expect(await actions.updateInstructorAccess(actionForm({
      revision: instructorAccess(stored).revision, emails: 'SAMPLE@example.com, sample@example.com',
    }))).toEqual({ status: 'saved' })
    const config = new Map((await tx.select().from(settings)).map(row => [row.key, row.value]))
    expect(config.get('points_rules')).toMatchObject({ capPct: 15 })
    expect(config.get('payment_instructions')).toEqual({ en: 'Test transfer', zh: '测试转账', sample: true })
    expect(config.get('instructor_emails')).toEqual({ emails: ['sample@example.com'] })
    const audits = await tx.select().from(auditLog).where(eq(auditLog.actorUserId, actor))
    expect(audits.filter(row => row.action === 'settings_updated').map(row => row.meta.key).sort()).toEqual([
      'default_rm_rate', 'default_rm_rate', 'instructor_emails', 'payment_instructions', 'points_rules',
    ])
  })
})


test('changing the redemption unit preserves legacy settings and saves the rate with its audit', async () => {
  await withLocalTripActions(async ({ tx, tripActions: actions }) => {
    const previous = { earnRate: 2, redeemValue: 0.03, expiryMonths: 12, capPct: 20 }
    await tx.insert(settings).values({ key: 'points_rules', value: previous })
      .onConflictDoUpdate({ target: settings.key, set: { value: previous } })
    const saved = async () => (await tx.select().from(settings).where(eq(settings.key, 'points_rules')))[0].value
    const update = rate => actions.updateSettings(actionForm({
      key: 'points_rules', expiryMonths: 12, capPct: 20, redeemPointsPerRm: rate,
    }))
    await update(String(1 / previous.redeemValue))
    expect(await saved()).toEqual(previous)
    // The test's outer transaction rolls back this trigger and both saved settings.
    await tx.execute(sql`CREATE FUNCTION pg_temp.reject_points_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Synthetic points audit failure'; END $$`)
    await tx.execute(sql`CREATE TRIGGER reject_points_audit BEFORE INSERT ON audit_log
      FOR EACH ROW WHEN (NEW.entity_id = 'points_rules') EXECUTE FUNCTION pg_temp.reject_points_audit()`)
    await expect(update(3)).rejects.toThrow()
    expect(await saved()).toEqual(previous)
    await tx.execute(sql`DROP TRIGGER reject_points_audit ON audit_log`)
    await update(3)
    expect(await saved()).toEqual({ earnRate: 2, redeemPointsPerRm: 3, expiryMonths: 12, capPct: 20 })
    const setEarning = earnRmPerPoint => actions.updateSettings(actionForm({ key: 'points_rules', earnRmPerPoint }))
    await setEarning('2.50')
    const savedRules = await saved()
    expect(savedRules).toMatchObject({ earnRmPerPoint: 2.5, redeemPointsPerRm: 3, expiryMonths: 12, capPct: 20 })
    const updates = () => tx.select().from(auditLog).where(eq(auditLog.entityId, 'points_rules'))
    const audit = await updates()
    expect(audit.some(row => row.meta.earnRmPerPoint === 2.5)).toBe(true)
    for (const invalid of ['', '0', '-2', '0.001']) await expect(setEarning(invalid)).rejects.toThrow()
    expect(await saved()).toEqual(savedRules)
    expect(await updates()).toHaveLength(audit.length)
    await update(5)
    expect(await saved()).toMatchObject({ earnRmPerPoint: 2.5, redeemPointsPerRm: 5 })
  })
})
