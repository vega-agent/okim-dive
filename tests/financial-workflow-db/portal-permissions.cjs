const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq, sql } = require('drizzle-orm')
const { openTiomanLocal, profile } = require('../support/tioman-local.cjs')
const { users, sessions, settings, auditLog, policyVersions, trips } = require('../../src/db/schema.ts')

const iris = 'p18-iris', peer = 'p18-peer', member = 'p18-member', other = 'p18-deployed'
const email = id => id + '@example.com'
const tokens = new Map([iris, peer, member, other].map(id => [id, randomUUID()]))
let viewer, db, writes
function stub(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
function form(data) {
  const result = new FormData()
  for (const [name, value] of Object.entries(data)) result.set(name, value)
  return result
}
const edits = [
  { key: 'default_rm_rate', rmRate: '3.25' },
  { key: 'public_whatsapp', number: '' },
  { key: 'payment_instructions', instructionsEn: 'Private test', instructionsZh: 'Synthetic test' },
  { key: 'points_rules', capPct: '13' },
  { key: 'tioman_welcome_points', open_water: '42', advanced_open_water: '65' },
]
const kinds = ['refund', 'privacy', 'terms']
const policy = (kind, bodyEn = 'English fixture') => form({ kind, bodyEn, bodyZh: 'Chinese fixture', confirm: 'on' })

test('portal permissions with Auth.js database sessions', async t => {
  assert.equal(profile, 'migrated')
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  t.after(async () => { client.release(); await pool.end() })
  db = drizzle(client)
  process.env.AUTH_SECRET = randomUUID()
  process.env.AUTH_INSTRUCTOR_EMAILS = ' P18-IRIS@example.com, p18-deployed@example.com '
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = iris
  stub('@/db', { get db() { return db }, get transactionDb() { return writes } })
  stub('next/cache', { revalidatePath() {} })
  stub('next/navigation', { redirect(path) { throw Object.assign(Error('Redirect'), { path }) } })
  stub('next/headers', { headers: async () => new Headers({
    host: '127.0.0.1', cookie: viewer ? 'authjs.session-token=' + tokens.get(viewer) : '',
  }) })
  const { auth, maySignIn, isInstructorEmail } = require('@/auth')
  const { updateSettings, updateTripSettings, updateInstructorAccess } = require('@/lib/trip-actions')
  const { instructorAccess } = require('@/lib/instructor-access')
  const access = async () => instructorAccess((await db.select().from(settings).where(eq(settings.key, 'instructor_emails')))[0])
  const editAccess = (emails, revision) => updateInstructorAccess(form({ emails, revision }))
  const { publishPolicyVersion } = require('@/lib/policy-actions')
  const { requireInstructor } = require('@/lib/portal-actions')

  // Keep account setup, settings (including the existing local WhatsApp key) and audits uncommitted.
  async function scenario(name, run, { seedList = true } = {}) {
    await t.test(name, async () => {
      const rollback = Error('Rollback synthetic users and settings')
      try {
        await db.transaction(async tx => {
          writes = tx
          viewer = iris
          await tx.insert(users).values([...tokens.keys()].map(id => ({
            id, name: id, email: email(id), emailVerified: new Date(), role: id === member ? 'customer' : 'instructor',
          })))
          await tx.insert(sessions).values([...tokens].map(([userId, sessionToken]) => ({
            userId, sessionToken, expires: new Date(Date.now() + 7 * 86400000),
          })))
          if (seedList) await tx.insert(settings).values({ key: 'instructor_emails', value: { emails: [email(peer)] } })
          await run(tx)
          throw rollback
        })
      } catch (error) {
        if (error !== rollback) throw error
      }
    })
  }

  await scenario('a listed peer edits a single trip while persisted roles alone grant nothing', async tx => {
    viewer = peer
    assert.equal(await requireInstructor(), peer)
    await tx.insert(trips).values({ id: 'p18', slug: 'p18', titleEn: 'Draft', titleZh: 'Draft',
      salesMode: 'scheduled', priceAmount: '200', depositValue: '100' })
    const edit = async () => {
      const [trip] = await tx.select().from(trips).where(eq(trips.id, 'p18'))
      return updateTripSettings(form({ tripId: trip.id, expectedUpdatedAt: trip.updatedAt.toISOString(), titleEn: 'Updated', priceAmount: '240' }))
    }
    await edit()
    assert.equal((await tx.select().from(trips))[0].titleEn, 'Updated')
    await tx.delete(settings).where(eq(settings.key, 'instructor_emails'))
    await assert.rejects(edit(), /Forbidden/)
    const diver = await auth()
    assert.equal(diver.user.role, 'customer')
    assert.ok(diver.user.customerId)
    assert.equal(await maySignIn(email(peer)), true)
    assert.equal(await maySignIn('unknown@example.com'), false)
  })
  await scenario('stored and deployment access normalize whitespace and case consistently', async tx => {
    await tx.update(settings).set({ value: { emails: [' P18-PEER@EXAMPLE.COM '] } }).where(eq(settings.key, 'instructor_emails'))
    viewer = peer
    assert.equal(await requireInstructor(), peer)
    assert.equal(await isInstructorEmail(' P18-DEPLOYED@example.com '), true)
  })
  await scenario('a listed, unverified account has no instructor permissions', async tx => {
    await tx.update(users).set({ emailVerified: null }).where(eq(users.id, iris))
    await assert.rejects(requireInstructor(), /Forbidden/)
    assert.ok(!(await auth())?.user?.customerId)
  })
  for (const [name, id] of [['peer', peer], ['member', member], ['signed out', null], ['expired', iris],
    ['unverified', iris], ['unbound', iris]]) {
    await scenario(name + ' cannot write any global setting', async tx => {
      viewer = id
      if (name === 'expired') await tx.update(sessions).set({ expires: new Date(0) }).where(eq(sessions.userId, iris))
      if (name === 'unverified') await tx.update(users).set({ emailVerified: null }).where(eq(users.id, iris))
      if (name === 'unbound') delete process.env.OKIM_REGISTRATION_OWNER_USER_ID
      const before = await tx.select().from(settings)
      try {
        for (const edit of [...edits, { key: 'instructor_emails', emails: email(member) }])
          await assert.rejects(updateSettings(form(edit)), /Forbidden/)
        await assert.rejects(editAccess(email(member), (await access()).revision), /Forbidden/)
        for (const kind of kinds) await assert.rejects(publishPolicyVersion(policy(kind)), /Forbidden/)
        assert.deepEqual(await tx.select().from(settings), before)
        assert.equal((await tx.select().from(policyVersions)).length, 0)
        assert.equal((await tx.select().from(auditLog)).length, 0)
      } finally {
        process.env.OKIM_REGISTRATION_OWNER_USER_ID = iris
      }
    })
  }
  await scenario('Iris saves global settings and publishes immutable, audited versions', async tx => {
    for (const edit of edits) await updateSettings(form(edit))
    const saved = new Map((await tx.select().from(settings)).map(row => [row.key, row.value]))
    assert.deepEqual(saved.get('default_rm_rate'), { value: 3.25 })
    assert.deepEqual(saved.get('payment_instructions'), { en: 'Private test', zh: 'Synthetic test', sample: true })
    assert.deepEqual(saved.get('public_whatsapp'), { number: '' })
    assert.equal(saved.get('points_rules').capPct, 13)
    assert.deepEqual(saved.get('tioman_rewards'), { open_water: 42, advanced_open_water: 65 })
    for (const kind of kinds) {
      for (const version of [1, 2]) {
        await assert.rejects(publishPolicyVersion(policy(kind, 'Test ' + version)), {
          path: '/portal/policies/' + kind + '?published=' + version,
        })
      }
    }
    const rows = await tx.select().from(policyVersions)
    assert.equal(rows.length, 6)
    const events = await tx.select().from(auditLog)
    assert.equal(events.length, 11)
    for (const event of events) {
      assert.equal(event.actorUserId, iris)
      if (event.entity === 'settings') {
        assert.equal(event.action, 'settings_updated')
        if (['public_whatsapp', 'payment_instructions'].includes(event.entityId))
          assert.deepEqual(event.meta, { key: event.entityId })
      } else {
        assert.equal(event.action, 'policy_version_published')
        const row = rows.find(row => row.id === event.entityId)
        assert.equal(row.createdBy, iris)
        assert.equal(row.bodyEn, 'Test ' + row.version)
        assert.equal(row.bodyZh, 'Chinese fixture')
        assert.deepEqual(event.meta, { kind: row.kind, version: row.version })
      }
    }
  })
  await scenario('old forms cannot restore removed accounts and deployment access survives clearing', async tx => {
    const initial = await access()
    assert.deepEqual(initial.deployment, [email(iris), email(other)])
    assert.deepEqual(initial.stored, [email(peer)])
    const raw = '  P18-DEPLOYED@example.com,\np18-DEPLOYED@example.com '
    assert.deepEqual(await editAccess(raw, initial.revision), { status: 'saved' })
    await assert.rejects(updateSettings(form({ key: 'instructor_emails', emails: email(peer) })), /Unknown settings/)
    const next = await access()
    assert.deepEqual(next.stored, [email(other)])
    assert.deepEqual(next.overlap, [email(other)])
    assert.deepEqual(await editAccess(email(peer), initial.revision), { status: 'stale' })
    assert.deepEqual(await editAccess('', next.revision), { status: 'saved' })
    assert.deepEqual((await access()).stored, [])
    viewer = peer
    await assert.rejects(requireInstructor(), /Forbidden/)
    viewer = other
    assert.equal(await requireInstructor(), other)
    const events = await tx.select().from(auditLog)
    assert.equal(events.length, 2)
    for (const event of events) {
      assert.equal(event.actorUserId, iris)
      assert.equal(event.action, 'settings_updated')
      assert.deepEqual(event.meta, { key: 'instructor_emails' })
    }
  })
  await scenario('stored-only Iris cannot remove herself or replace malformed or missing form data', async tx => {
    const initial = await access()
    assert.deepEqual(await editAccess(email(iris), initial.revision), { status: 'saved' })
    const { revision } = await access()
    const deployed = process.env.AUTH_INSTRUCTOR_EMAILS
    try {
      process.env.AUTH_INSTRUCTOR_EMAILS = email(other)
      for (const data of [{ emails: '' }, { revision }, { revision, emails: 'bad' }, { revision, emails: ',' },
        { revision, emails: 'valid@example.com,invalid' }, { revision, emails: 'user@example.com;' },
        { revision, emails: 'user@domain..com' }])
        assert.deepEqual(await updateInstructorAccess(form(data)), { status: 'invalid' })
      const duplicate = form({ emails: email(iris), revision })
      duplicate.append('emails', '')
      assert.deepEqual(await updateInstructorAccess(duplicate), { status: 'invalid' })
      for (const emails of ['', email(other)])
        assert.deepEqual(await editAccess(emails, revision), { status: 'selfLockout' })
      assert.deepEqual((await access()).stored, [email(iris)])
      assert.equal((await tx.select().from(auditLog)).length, 1)
    } finally {
      process.env.AUTH_INSTRUCTOR_EMAILS = deployed
    }
  })
  await scenario('concurrent first saves of instructor access have one winner and one audit', async tx => {
    await auth()
    // A separate connection sees only committed data, excluding the synthetic session above.
    const assertEmpty = async () => assert.equal((await pool.query(`select
      exists(select from users) or exists(select from sessions) or exists(select from audit_log)
      or exists(select from settings where key='instructor_emails') as occupied`)).rows[0].occupied, false)
    await assertEmpty()
    const { revision } = await access()
    const second = await pool.connect()
    let pending
    try {
      await drizzle(pool).transaction(async first => {
        // Hold the winning insert uncommitted until the other writer is actually blocked.
        writes = first
        assert.deepEqual(await editAccess(email(peer), revision), { status: 'saved' })
        writes = drizzle(second)
        pending = Promise.allSettled([editAccess(email(member), revision)])
        const until = Date.now() + 2500
        while (Date.now() < until) {
          const wait = await first.execute(sql`select pg_backend_pid() = any(pg_blocking_pids(${second.processID})) as blocked`)
          if (wait.rows[0].blocked) return
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        assert.fail('Second save did not wait for the first transaction')
      })
      assert.deepEqual(await pending, [{ status: 'fulfilled', value: { status: 'stale' } }])
      assert.deepEqual((await access()).stored, [email(peer)])
      const events = await tx.select().from(auditLog)
      assert.equal(events.length, 1)
      const [event] = events
      assert.equal(event.actorUserId, iris)
      assert.equal(event.action, 'settings_updated')
      assert.equal(event.entity, 'settings')
      assert.equal(event.entityId, 'instructor_emails')
      assert.deepEqual(event.meta, { key: 'instructor_emails' })
    } finally {
      await pending
      second.release(true)
      await pool.query(`with audit as (delete from audit_log where actor_user_id=$1
        and entity='settings' and entity_id='instructor_emails')
        delete from settings where key='instructor_emails' and value::jsonb in ($2::jsonb, $3::jsonb)`,
        [iris, { emails: [email(peer)] }, { emails: [email(member)] }])
      await assertEmpty()
    }
  }, { seedList: false })
  await scenario('concurrent publications allocate separate versions with matching audits', async tx => {
    await auth() // Provision once before connecting the independent write transactions.
    assert.equal((await tx.select().from(policyVersions)).length, 0)
    assert.equal((await tx.select().from(auditLog)).length, 0)
    writes = drizzle(pool)
    try {
      const results = await Promise.allSettled(['A', 'B', 'C'].map(body => publishPolicyVersion(policy('terms', body))))
      assert.deepEqual(results.map(result => result.reason?.path).sort(),
        [1, 2, 3].map(version => '/portal/policies/terms?published=' + version))
      const versions = await tx.select().from(policyVersions)
      assert.deepEqual(versions.map(row => row.bodyEn).sort(), ['A', 'B', 'C'])
      const events = await tx.select().from(auditLog)
      assert.equal(events.length, 3)
      for (const row of versions) {
        const event = events.find(item => item.entityId === row.id)
        assert.deepEqual(event.meta, { kind: 'terms', version: row.version })
      }
    } finally {
      await writes.transaction(async cleanup => {
        await cleanup.delete(auditLog).where(eq(auditLog.actorUserId, iris))
        await cleanup.delete(policyVersions).where(eq(policyVersions.createdBy, iris))
      })
      assert.equal((await tx.select().from(policyVersions)).length, 0)
      assert.equal((await tx.select().from(auditLog)).length, 0)
    }
  })
  await scenario('failed audits roll back payment instructions and policy versions', async tx => {
    const query = client.query.bind(client)
    client.query = (request, ...args) => {
      if (/insert into "audit_log"/i.test(request.text)) throw Error('Synthetic audit failure')
      return query(request, ...args)
    }
    try {
      const { revision } = await access()
      for (const action of [() => updateSettings(form(edits[2])), () => editAccess('', revision),
        () => publishPolicyVersion(policy('privacy'))])
        await assert.rejects(action(), error => error.cause?.message === 'Synthetic audit failure')
      assert.deepEqual((await access()).stored, [email(peer)])
      assert.equal((await tx.select().from(settings).where(eq(settings.key, 'payment_instructions'))).length, 0)
      assert.equal((await tx.select().from(policyVersions)).length, 0)
    } finally {
      client.query = query
    }
  })
})
