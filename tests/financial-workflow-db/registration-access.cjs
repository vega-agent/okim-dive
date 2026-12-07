const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')

let session, db
for (const [moduleName, exports] of [
  ['@/auth', { auth: async () => session }],
  [
    '@/db',
    {
      get db() {
        return db
      },
      get transactionDb() {
        return db
      },
    },
  ],
]) {
  const id = require.resolve(moduleName)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
const { registrationOwner } = require('../../src/lib/registration-owner.ts')
const {
  readPortalDivers,
  readJoinedDivers,
  changePortalInvite,
  createPortalInvite,
} = require('../../src/lib/registration-portal-actions.ts')

test('only the bound, verified Iris instructor can read or manage invitations', async () => {
  const pool = await openTiomanLocal()
  const owner = randomUUID()
  const peer = randomUUID()
  db = drizzle(pool)
  try {
    await pool.query('insert into users(id,email,"emailVerified") values ($1,$2,now()), ($3,$4,now())', [
      owner,
      owner + '@example.com',
      peer,
      peer + '@example.com',
    ])
    process.env.OKIM_REGISTRATION_OWNER_USER_ID = owner
    for (const identity of [null, { id: owner, role: 'customer' }, { id: peer, role: 'instructor' }]) {
      session = identity ? { user: identity } : null
      assert.equal(await registrationOwner(), null)
      for (const action of [
        () => readPortalDivers(),
        () => readJoinedDivers('missing'),
        () => changePortalInvite('missing', 'close'),
        () => createPortalInvite(new FormData()),
      ])
        await assert.rejects(action, /Access unavailable/)
    }
    session = { user: { id: owner, role: 'instructor' } }
    assert.equal(await registrationOwner(), owner)
    delete process.env.OKIM_REGISTRATION_OWNER_USER_ID
    assert.equal(await registrationOwner(), null)
  } finally {
    await pool.query('delete from users where id=any($1)', [[owner, peer]])
    await pool.end()
  }
})
