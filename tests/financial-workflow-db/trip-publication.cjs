const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { AsyncLocalStorage } = require('node:async_hooks')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq } = require('drizzle-orm')
const { openTiomanLocal, profile } = require('../support/tioman-local.cjs')
const { trips, tripDeposits, auditLog, users, customers, bookings } = require('../../src/db/schema.ts')

const scoped = new AsyncLocalStorage()
const actor = 'publication-' + randomUUID()
let pool, db, actions
before(async () => {
  assert.equal(profile, 'migrated')
  pool = await openTiomanLocal()
  db = drizzle(pool)
  for (const [name, exports] of [
    ['@/db', { db, transactionDb: { transaction: fn => (scoped.getStore() || db).transaction(fn) } }],
    ['@/auth', { auth: async () => ({ user: { id: actor, role: 'instructor' } }) }],
    ['next/cache', { revalidatePath() {} }],
  ]) {
    const path = require.resolve(name)
    assert.equal(require.cache[path], undefined)
    require.cache[path] = { id: path, filename: path, loaded: true, exports }
  }
  actions = require('@/lib/trip-actions')
  await db.insert(users).values({ id: actor, email: actor + '@example.com' })
})
after(async () => {
  if (!pool) return
  try { await db.delete(users).where(eq(users.id, actor)) } finally { await pool.end() }
})

const settings = { titleEn: 'Sunlit Reef', titleZh: '阳光礁', priceAmount: '200', depositAmount: '50',
  depositDueDate: '2098-04-01', balanceDueDate: '2098-04-10', travelStart: '2098-05-01', travelEnd: '2098-05-04' }
const content = { locale: 'en', summary: 'A reef', highlights: 'Fish', itinerary: 'Day one', included: 'Guide' }
async function fixture(t, status = 'open', extra = {}) {
  const id = actor + '-' + randomUUID()
  t.diagnostic('Trip, optional booking and customer ' + id)
  t.after(() => db.transaction(async tx => {
    await tx.delete(auditLog).where(eq(auditLog.entityId, id))
    await tx.delete(bookings).where(eq(bookings.id, id))
    await tx.delete(customers).where(eq(customers.id, id))
    await tx.delete(tripDeposits).where(eq(tripDeposits.tripId, id))
    await tx.delete(trips).where(eq(trips.id, id))
  }))
  const [initial] = await db.insert(trips).values({
    id, slug: id, status, published: status !== 'draft', priceAmount: '200', depositValue: '50', balanceDueDate: '2098-04-10',
    travelStart: new Date('2098-05-01'), travelEnd: new Date('2098-05-04'), titleEn: 'Sunlit Reef', titleZh: '阳光礁',
    locationEn: 'Malaysia', locationZh: '马来西亚', summaryEn: 'A reef', summaryZh: '珊瑚礁',
    highlightsEn: ['Fish'], highlightsZh: ['鱼群'], itineraryEn: ['Day one'], itineraryZh: ['第一天'],
    includedEn: ['Guide'], includedZh: ['向导'], ...extra,
  }).returning()
  await db.insert(tripDeposits).values({ id, tripId: id, sort: 0, amount: '50', dueDate: '2098-04-01', dueDays: 30 })
  const read = async () => (await db.select().from(trips).where(eq(trips.id, id)))[0]
  const snapshot = async () => ({
    trip: await read(),
    deposits: await db.select().from(tripDeposits).where(eq(tripDeposits.tripId, id)),
    audits: await db.select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(auditLog.id),
  })
  const form = (values, revision = initial.updatedAt) => {
    const data = new FormData()
    data.set('tripId', id)
    if (revision) data.set('expectedUpdatedAt', revision.toISOString())
    for (const [key, value] of Object.entries(values)) data.set(key, value)
    return data
  }
  return { id, read, snapshot, form }
}

for (const status of ['open', 'full']) {
  test(status + ' rejects missing content in either language without changing the offer', async t => {
    const { form, snapshot } = await fixture(t, status)
    const before = await snapshot()
    for (const [locale, field] of [['en', 'summary'], ['zh', 'itinerary']]) {
      const result = await actions.updateTripContent(form({ ...content, locale, [field]: '  ' }))
      assert.equal(result?.status, 'blocked')
      assert.ok(result.blockers.some(b => b.fields.includes('content:' + field + ':' + locale)))
      assert.deepEqual(await snapshot(), before)
    }
  })
  test(status + ' refuses incomplete settings before date audit, price or deposit changes', async t => {
    const { id, form, snapshot } = await fixture(t, status)
    await db.insert(customers).values({ id, email: id + '@example.com', name: 'May' })
    await db.insert(bookings).values({ id, customerId: id, productId: id, status: 'confirmed', currency: 'MYR',
      originalPriceAmount: '200', departureTimezone: 'Asia/Kuala_Lumpur', declarations: {} })
    const before = await snapshot()
    for (const invalid of [{ titleZh: ' ' }, { titleEn: '' }, { balanceDueDate: '2098-06-01' }, { depositAmount: '300' }]) {
      const result = await actions.updateTripSettings(form({
        ...settings, travelStart: '2098-05-02', priceAmount: '250', depositAmount: '80', ...invalid,
      }))
      assert.equal(result?.status, 'blocked')
      assert.deepEqual(await snapshot(), before)
    }
  })
}

test('each interface names the fields in its own language when English content is missing', async t => {
  const { form, snapshot } = await fixture(t)
  const before = await snapshot()
  const issue = await actions.updateTripContent(form({ ...content, summary: '', highlights: '' }))
  assert.equal(issue?.status, 'blocked')
  const [warning] = issue.blockers
  assert.match(warning.en, /English.*summary.*highlights/)
  assert.match(warning.zh, /英文.*简介.*亮点/)
  assert.deepEqual(await snapshot(), before)
})

for (const status of ['open', 'draft']) {
  test(status + ' rejects reversed dates and accepts same-day correction on the same revision', async t => {
    const { form, read, snapshot } = await fixture(t, status)
    const before = await snapshot()
    const edit = { ...settings, titleEn: 'Keep this', travelStart: '2098-05-06' }
    const issue = await actions.updateTripSettings(form(edit))
    assert.equal(issue?.status, 'blocked')
    assert.deepEqual(issue.blockers.flatMap(b => b.fields), ['travelStart', 'travelEnd'])
    assert.deepEqual(await snapshot(), before)
    assert.equal(await actions.updateTripSettings(form({ ...edit, travelEnd: edit.travelStart })), undefined)
    const saved = await read()
    assert.equal(saved.titleEn, 'Keep this')
    assert.equal(saved.status, status)
    assert.deepEqual(saved.travelEnd, new Date('2098-05-06'))
    assert.deepEqual(saved.travelStart, saved.travelEnd)
  })
}

test('the other language and existing payment dates also gate a live content save', async t => {
  const { form, snapshot } = await fixture(t, 'full', { summaryZh: null, balanceDueDate: null })
  const before = await snapshot()
  const issue = await actions.updateTripContent(form(content))
  assert.deepEqual(issue?.blockers.flatMap(b => b.fields).sort(), ['balanceDueDate', 'content:summary:zh'])
  assert.deepEqual(await snapshot(), before)
})

for (const [action, values] of [['updateTripSettings', settings], ['updateTripContent', content], ['setLaunchState', { state: 'closed' }]]) {
  test(action + ' rejects missing and stale revisions and advances a reused timestamp', async t => {
    const stamp = new Date('2098-01-01T12:00:00Z')
    const { form, snapshot, read } = await fixture(t, 'open', { updatedAt: stamp })
    const before = await snapshot()
    assert.equal((await actions[action](form(values, null)))?.status, 'stale')
    assert.deepEqual(await snapshot(), before)
    assert.equal(await actions[action](form(values)), undefined)
    const current = await read()
    assert.ok(current.updatedAt > stamp)
    const saved = await snapshot()
    assert.equal((await actions[action](form(values)))?.status, 'stale')
    assert.deepEqual(await snapshot(), saved)
  })
}

for (const status of ['cancelled', 'completed']) {
  test(status + ' trips stay read-only even if still marked published', async t => {
    const { form, snapshot } = await fixture(t, status)
    const before = await snapshot()
    for (const [action, values] of [['updateTripSettings', settings], ['updateTripContent', content],
      ...['open', 'closed', 'draft'].map(state => ['setLaunchState', { state }])]) {
      assert.equal((await actions[action](form(values)))?.status, 'finished')
      assert.deepEqual(await snapshot(), before)
    }
    const rollback = Error('Rollback duplicated trip')
    await assert.rejects(db.transaction(tx => scoped.run(tx, async () => {
      await assert.rejects(actions.duplicateTrip(form({})), /NEXT_REDIRECT/)
      const [copy] = await tx.select().from(trips).where(eq(trips.slug, before.trip.slug + '-copy'))
      t.diagnostic('Rollback duplicate ' + copy.id)
      assert.equal(copy.status, 'draft')
      assert.equal(copy.published, false)
      assert.equal(copy.summaryZh, before.trip.summaryZh)
      assert.deepEqual(await snapshot(), before)
      throw rollback
    })), error => error === rollback)
  })
}

for (const status of ['full', 'departed']) {
  test(status + ' can be unpublished and republished without opening bookings', async t => {
    const { form, read } = await fixture(t, status)
    assert.equal(await actions.setLaunchState(form({ state: 'closed' })), undefined)
    const hidden = await read()
    assert.equal(hidden.published, false)
    assert.equal(hidden.status, status)
    assert.equal(await actions.setLaunchState(form({ state: 'open' }, hidden.updatedAt)), undefined)
    const published = await read()
    assert.equal(published.published, true)
    assert.equal(published.status, status)
  })
}

test('an incomplete listing can be unpublished for private fixes with existing bookings intact', async t => {
  const { id, form, read } = await fixture(t, 'full', { summaryEn: null })
  await db.insert(customers).values({ id, email: id + '@example.com', name: 'May' })
  await db.insert(bookings).values({ id, customerId: id, productId: id, status: 'confirmed', currency: 'MYR',
    originalPriceAmount: '200', departureTimezone: 'Asia/Kuala_Lumpur', declarations: {} })
  assert.equal(await actions.setLaunchState(form({ state: 'closed' })), undefined)
  const hidden = await read()
  assert.equal(hidden.published, false)
  assert.equal(await actions.updateTripContent(form({ locale: 'en', summary: 'Private' }, hidden.updatedAt)), undefined)
  assert.equal((await read()).summaryEn, 'Private')
  assert.equal((await actions.setLaunchState(form({ state: 'open' }, (await read()).updatedAt))).status, 'blocked')
  const [existing] = await db.select().from(bookings).where(eq(bookings.id, id))
  assert.equal(existing.status, 'confirmed')
})

test('private drafts allow partial content and require both languages before launch', async t => {
  const { form, read, snapshot } = await fixture(t, 'draft')
  await actions.updateTripContent(form({ locale: 'zh', summary: '海岛' }))
  const partial = await snapshot()
  assert.deepEqual(partial.trip.includedZh, [])
  const launch = async () => actions.setLaunchState(form({ state: 'open' }, (await read()).updatedAt))
  assert.equal((await launch())?.status, 'blocked')
  assert.deepEqual(await snapshot(), partial)
  await actions.updateTripContent(form({ ...content, locale: 'zh', summary: '海岛' }, partial.trip.updatedAt))
  assert.equal(await launch(), undefined)
  assert.equal((await read()).published, true)
})

test('two live writers sharing one revision serialize on the row and only the first saves', async t => {
  const { form, read, snapshot } = await fixture(t)
  const [first, second] = await Promise.all([pool.connect(), pool.connect()])
  let competing
  try {
    const pid = async client => (await client.query('select pg_backend_pid() as id')).rows[0].id
    const a = await pid(first), b = await pid(second)
    assert.notEqual(a, b)
    await drizzle(first).transaction(async tx => {
      await scoped.run(tx, () => actions.updateTripContent(form({ ...content, summary: 'First' })))
      competing = scoped.run(drizzle(second), () => actions.updateTripContent(form({ ...content, summary: 'Second' })))
      const until = Date.now() + 2500
      while (!(await pool.query('select $1 = any(pg_blocking_pids($2)) as blocked', [a, b])).rows[0].blocked) {
        assert.ok(Date.now() < until, 'Second writer must wait for the first')
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    })
    assert.equal((await competing)?.status, 'stale')
    assert.equal((await read()).summaryEn, 'First')
    assert.equal((await snapshot()).audits.length, 1)
    assert.equal(await actions.updateTripContent(form({ ...content, summary: 'Reviewed' }, (await read()).updatedAt)), undefined)
    assert.equal((await read()).summaryEn, 'Reviewed')
  } finally {
    try { await competing } finally { first.release(); second.release() }
  }
})
