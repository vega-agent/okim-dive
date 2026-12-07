const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const {
  issueInvitation,
  replaceInvitation,
  registrationStatus,
} = require('../../src/lib/registration-invitations.ts')
const { prepareVerification, redeemVerification } = require('../../src/lib/registration-verification.ts')

test('one place, two verified mailboxes, one named member, rollback and replay', async () => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool)
  process.env.AUTH_SECRET = randomUUID()
  const owner = randomUUID()
  const op = randomUUID()
  const address = (name) => name + '-' + owner + '@example.com'
  const run = (fn) => db.transaction(fn)
  try {
    await pool.query('insert into users(id,email,"emailVerified",role) values($1,$2,now(),\'instructor\')', [
      owner,
      address('iris'),
    ])
    const invite = await run((tx) => issueInvitation(tx, owner, op, null, 1))
    assert.equal(await run((tx) => issueInvitation(tx, owner, op, null, 1)), invite)
    await assert.rejects(run((tx) => issueInvitation(tx, owner, randomUUID(), null, 0)))
    const personal = await run((tx) => issueInvitation(tx, owner, randomUUID(), address('mei'), 1))
    const request = (id, name) =>
      run((tx) => prepareVerification(tx, id, address(name), name + owner, 'en', '/myokim'))
    assert.equal((await request(personal, 'lin')).status, 'unavailable')
    await pool.query(
      "update registration_invitations set created_at=created_at-interval '8 days', expires_at=expires_at-interval '8 days' where id=$1",
      [personal],
    )
    const replacement = await run((tx) => replaceInvitation(tx, owner, personal))
    assert.ok(replacement)
    assert.equal(await run((tx) => replaceInvitation(tx, owner, personal)), replacement)
    const [kai, lin] = await Promise.all([request(invite, 'kai'), request(invite, 'lin')])
    assert.equal(kai.status, 'ready')
    assert.equal(lin.status, 'ready')
    assert.equal((await run((tx) => registrationStatus(tx, invite))).used, 0)
    await assert.rejects(
      run(async (tx) => {
        assert.equal((await redeemVerification(tx, kai.proof, null)).status, 'verified')
        throw Error('force rollback')
      }),
      /force rollback/,
    )
    const results = await Promise.all([kai, lin].map((c) => run((tx) => redeemVerification(tx, c.proof, null))))
    assert.deepEqual(results.map((r) => r.status).sort(), ['full', 'verified'])
    assert.equal((await run((tx) => registrationStatus(tx, invite))).used, 1)
    const winner = results[0].status === 'verified' ? kai : lin
    assert.equal((await run((tx) => redeemVerification(tx, winner.proof, null))).status, 'used')
    assert.equal(
      (await pool.query('select * from customers where email=any($1)', [[address('kai'), address('lin')]]))
        .rowCount,
      1,
    )
  } finally {
    const emails = ['iris', 'kai', 'lin', 'mei'].map(address)
    await pool.query('delete from verification_tokens where identifier=any($1)', [emails])
    await pool.query(
      "delete from audit_log where meta->>'invitationId' in (select id from registration_invitations where creator=$1)",
      [owner],
    )
    await pool.query(
      'delete from registration_joins where invitation_id in (select id from registration_invitations where creator=$1)',
      [owner],
    )
    await pool.query(
      'delete from registration_challenges where invitation_id in (select id from registration_invitations where creator=$1)',
      [owner],
    )
    await pool.query('delete from registration_invitations where creator=$1', [owner])
    await pool.query('delete from customers where email=any($1)', [emails])
    await pool.query('delete from users where email=any($1)', [emails])
    await pool.end()
  }
})

async function inRollback(check) {
  const pool = await openTiomanLocal()
  const db = drizzle(pool)
  const rollback = new Error('test complete')
  try {
    await assert.rejects(
      db.transaction(async (tx) => {
        const { sql } = require('drizzle-orm')
        const owner = randomUUID()
        await tx.execute(sql`INSERT INTO users(id,email) VALUES(${owner},${owner + '@example.com'})`)
        await check(tx, owner, sql)
        throw rollback
      }),
      (e) => e === rollback,
    )
  } finally {
    await pool.end()
  }
}

for (const reason of ['closed', 'expired', 'expiredProof', 'switchAccount', 'nameTaken']) {
  test('pending verification handles ' + reason, () =>
    inRollback(async (tx, owner, sql) => {
      const email = owner + '-new@example.com'
      const id = await issueInvitation(tx, owner, randomUUID(), email, 1)
      const name = 'Mei ' + owner
      const { proof } = await prepareVerification(tx, id, email, name, 'zh', '/myokim')
      if (reason === 'closed')
        await tx.execute(sql`UPDATE registration_invitations SET closed_at=now() WHERE id=${id}`)
      if (reason === 'expired')
        await tx.execute(
          sql`UPDATE registration_invitations SET created_at=now()-interval '168 hours',expires_at=now() WHERE id=${id}`,
        )
      if (reason === 'expiredProof')
        await tx.execute(sql`UPDATE registration_challenges SET expires_at=now() WHERE invitation_id=${id}`)
      if (reason === 'nameTaken')
        await tx.execute(
          sql`INSERT INTO customers(id,name,email) VALUES(${owner},${name.toUpperCase()},${owner + '-clash@example.com'})`,
        )
      const result = await redeemVerification(tx, proof, reason === 'switchAccount' ? 'another@example.com' : null)
      assert.equal(result.status, reason)
      assert.equal((await registrationStatus(tx, id)).used, 0)
      assert.equal((await tx.execute(sql`SELECT id FROM users WHERE email=${email}`)).rows.length, 0)
    }),
  )
}

test('same email on two links, returning diver, unavailable checkout and zero invitation awards', () =>
  inRollback(async (tx, owner, sql) => {
    process.env.AUTH_SECRET = randomUUID()
    const email = owner + '-mei@example.com'
    const first = await issueInvitation(tx, owner, randomUUID(), null, 2)
    const second = await issueInvitation(tx, owner, randomUUID(), email, 1)
    const a = await prepareVerification(tx, first, email, 'Mei ' + owner, 'en', '/book/missing-departure')
    await tx.execute(sql`UPDATE audit_log SET at=at-interval '2 minutes' WHERE meta->>'invitationId'=${first}`)
    const b = await prepareVerification(tx, second, email, 'Other name ' + owner, 'en', '/myokim')
    const verified = await redeemVerification(tx, a.proof, null)
    assert.equal(verified.destination, '/myokim?registration=trip-unavailable')
    assert.equal((await redeemVerification(tx, b.proof, null)).status, 'verified')
    assert.equal((await registrationStatus(tx, first)).used, 1)
    assert.equal((await registrationStatus(tx, second)).used, 0)
    assert.equal(
      (await tx.execute(sql`SELECT name FROM customers WHERE email=${email}`)).rows[0].name,
      'Mei ' + owner,
    )
    assert.equal(
      (
        await tx.execute(
          sql`SELECT 1 FROM points_ledger p JOIN customers c ON p.customer_id=c.id WHERE c.email=${email}`,
        )
      ).rows.length,
      0,
    )
  }))

test('per-invite verification budget limits attempts independently of capacity', () =>
  inRollback(async (tx, owner) => {
    const id = await issueInvitation(tx, owner, randomUUID(), null, 20)
    for (let i = 0; i < 11; i++) {
      const result = await prepareVerification(tx, id, owner + i + '@example.com', 'Diver ' + i, 'en', '/myokim')
      assert.equal(result.status, i === 10 ? 'wait' : 'ready')
    }
    assert.equal((await registrationStatus(tx, id)).used, 0)
  }))

test('migration preserves existing identities and booking records and rolls back cleanly', async () => {
  const { readFileSync } = require('node:fs')
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const scope = 'registration_rehearsal_' + randomUUID().replaceAll('-', '')
  try {
    await client.query('begin')
    await client.query('create schema ' + scope)
    await client.query('set local search_path to ' + scope)
    for (const table of ['users', 'customers', 'bookings'])
      await client.query('create table ' + table + ' (like public.' + table + ' including all)')
    await client.query("insert into users(id,email) values('existing','review@example.com')")
    await client.query(
      "insert into customers(id,user_id,name,email) values ('existing','existing','Historical','review@example.com')",
    )
    await client.query(
      "insert into bookings(id,customer_id,product_id,currency,original_price_amount,departure_timezone,status,declarations) values('old','existing','historic','MYR',100,'Asia/Kuala_Lumpur','completed','{}')",
    )
    const before = await client.query(
      'select to_jsonb(u) as u,to_jsonb(c) as c,to_jsonb(b) as b from users u,customers c,bookings b',
    )
    const migration = readFileSync('src/db/migrations/20261207_registration_invitations.sql', 'utf8')
    await client.query(migration.replace(/^BEGIN;/, '').replace(/COMMIT;\s*$/, ''))
    assert.deepEqual(
      (
        await client.query(
          'select to_jsonb(u) as u,to_jsonb(c) as c,to_jsonb(b) as b from users u,customers c,bookings b',
        )
      ).rows,
      before.rows,
    )
    assert.equal((await client.query('select count(*)::int as n from registration_joins')).rows[0].n, 0)
    await client.query('rollback')
    assert.equal((await client.query('select to_regnamespace($1) as id', [scope])).rows[0].id, null)
  } finally {
    await client.query('rollback')
    client.release()
    await pool.end()
  }
})

test('provider rejection invalidates only that proof and records a send attempt', () =>
  inRollback(async (tx, owner, sql) => {
    const { deliverRegistrationMail } = require('../../src/lib/registration-mail.ts')
    const email = owner + '@example.com'
    const id = await issueInvitation(tx, owner, randomUUID(), null, 1)
    const pending = await prepareVerification(tx, id, email, 'Mei', 'zh', '/myokim')
    let mail
    const status = await deliverRegistrationMail(tx, pending, 'zh', 'http://127.0.0.1', async (m) => {
      mail = m
      throw Error('synthetic rejection')
    })
    assert.equal(status, 'mailError')
    assert.equal(mail.to, email)
    assert.ok(mail.text.includes('/myokim/join/verify?proof=' + pending.proof))
    assert.equal((await redeemVerification(tx, pending.proof, null)).status, 'invalidProof')
    assert.equal((await tx.execute(sql`SELECT 1 FROM audit_log WHERE meta->>'invitationId'=${id}`)).rows.length, 1)
    assert.equal((await registrationStatus(tx, id)).used, 0)
  }))

test('ordinary verified provisioning and an invitation callback converge on one identity', async () => {
  const { createVerifiedAuthUser } = require('../../src/lib/registration-verification.ts')
  const pool = await openTiomanLocal()
  const db = drizzle(pool)
  const owner = randomUUID()
  const email = owner + '-race@example.com'
  try {
    await pool.query('insert into users(id,email) values($1,$2)', [owner, owner + '@example.com'])
    const id = await db.transaction((tx) => issueInvitation(tx, owner, randomUUID(), null, 1))
    const pending = await db.transaction((tx) =>
      prepareVerification(tx, id, email, 'Diver ' + owner, 'en', '/myokim'),
    )
    const [ordinary, invited] = await Promise.all([
      db.transaction((tx) => createVerifiedAuthUser(tx, { id: randomUUID(), email, emailVerified: new Date() })),
      db.transaction((tx) => redeemVerification(tx, pending.proof, null)),
    ])
    assert.equal(invited.status, 'verified')
    const identities = await pool.query('select id from users where email=$1', [email])
    assert.deepEqual(identities.rows, [{ id: ordinary.id }])
    const joins = await pool.query('select user_id from registration_joins where invitation_id=$1', [id])
    assert.ok(joins.rowCount <= 1)
    if (joins.rowCount) assert.equal(joins.rows[0].user_id, ordinary.id)
  } finally {
    await pool.query('delete from verification_tokens where identifier=$1', [email])
    await pool.query(
      'delete from registration_joins where invitation_id in (select id from registration_invitations where creator=$1)',
      [owner],
    )
    await pool.query(
      "delete from audit_log where meta->>'invitationId' in (select id from registration_invitations where creator=$1)",
      [owner],
    )
    await pool.query('delete from registration_challenges where email=$1', [email])
    await pool.query('delete from registration_invitations where creator=$1', [owner])
    await pool.query('delete from customers where email=$1', [email])
    await pool.query('delete from users where email=$1 or id=$2', [email, owner])
    await pool.end()
  }
})
