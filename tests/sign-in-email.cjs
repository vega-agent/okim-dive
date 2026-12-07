// Run in its own Node process: node --unhandled-rejections=strict --import tsx --test tests/sign-in-email.cjs
const assert = require('node:assert/strict')
const { test } = require('node:test')

function stubModule(name, exports) {
  const filename = require.resolve(name)
  assert.equal(require.cache[filename], undefined)
  require.cache[filename] = { id: filename, filename, loaded: true, exports }
}

test('Portal sign-in reports an immediate provider rejection and accepts a subsequent successful send', async () => {
  const email = 'instructor@example.com'
  Object.assign(process.env, {
    AUTH_URL: 'http://localhost:4321',
    AUTH_SECRET: 'test-only-auth-secret',
    AUTH_INSTRUCTOR_EMAILS: email,
    RESEND_API_KEY: 'test-only',
    OKIM_DISABLE_EMAILS: '0',
  })
  stubModule('next/headers', {
    headers: async () => new Headers({ host: 'localhost:4321' }),
    cookies: async () => ({ set() {} }),
  })
  stubModule('@/db', {
    db: { select: () => ({ from: () => ({ where: async () => [{ n: 0 }] }) }) },
    transactionDb: { transaction: async (run) => run({}) },
  })
  stubModule('@/lib/invitation-send-budget', { reserveInvitationSend: async () => 'reserved' })
  stubModule('@auth/drizzle-adapter', {
    DrizzleAdapter() {
      // Only email-token operations participate in the request.
      return {
        ...Object.fromEntries(['createUser', 'getUser', 'getUserByAccount', 'updateUser',
          'linkAccount', 'createSession', 'getSessionAndUser', 'updateSession',
          'deleteSession', 'useVerificationToken'].map(name => [name, () => assert.fail(name)])),
        getUserByEmail: async () => null,
        createVerificationToken: async (token) => token,
      }
    },
  })
  const { requestPortalLink } = require('../src/lib/account-sign-in-actions.ts')
  const form = new FormData()
  form.set('email', email)
  let attempts = 0
  global.fetch = async (url) => {
    assert.equal(new URL(url).hostname, 'api.resend.com')
    attempts++
    if (attempts === 1) {
      return Response.json({ name: 'validation_error', message: 'Simulated rejection' }, { status: 422 })
    }
    return Response.json({ id: 'test-only' })
  }
  assert.equal(await requestPortalLink('', form), 'error')
  assert.equal(await requestPortalLink('', form), 'sent')
  assert.equal(attempts, 2)
})
