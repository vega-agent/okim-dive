// Run in its own Node process: node --unhandled-rejections=strict --import tsx --test tests/sign-in-email.cjs
const assert = require('node:assert/strict')
const { test } = require('node:test')

function stubModule(name, exports) {
  const filename = require.resolve(name)
  assert.equal(require.cache[filename], undefined)
  require.cache[filename] = { id: filename, filename, loaded: true, exports }
}

test('Portal sign-in reports an immediate provider rejection and accepts a subsequent successful send', async t => {
  const email = 'instructor@example.com'
  const previous = process.env
  t.after(() => { process.env = previous })
  process.env = {
    AUTH_URL: 'http://localhost:4321',
    AUTH_SECRET: 'test-only-auth-secret',
    AUTH_INSTRUCTOR_EMAILS: email,
    BREVO_API_KEY: 'test-only',
    BREVO_FROM_EMAIL: 'sender@example.com',
    BREVO_FROM_NAME: '',
    OKIM_DISABLE_EMAILS: '0',
  }
  stubModule('next/headers', {
    headers: async () => new Headers({ host: 'localhost:4321' }),
    cookies: async () => ({ set() {} }),
  })
  stubModule('@/db', {
    db: { select: () => ({ from: () => ({ where: async () => [{ n: 0 }] }) }) },
    transactionDb: { transaction: async (run) => run({}) },
  })
  const reservations = []
  stubModule('@/lib/invitation-send-budget', { reserveInvitationSend: async (_tx, _address, kind) => {
    reservations.push(kind)
    return 'reserved'
  } })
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
  const form = new FormData()
  form.set('email', email)
  const attempts = []
  t.mock.method(global, 'fetch', async (url, init) => {
    attempts.push({ url, init })
    if (attempts.length === 1) {
      return Response.json({ message: 'Simulated rejection' }, { status: 422 })
    }
    return Response.json({ messageId: 'test-only' }, { status: 201 })
  })
  const { requestPortalLink } = require('../src/lib/account-sign-in-actions.ts')
  assert.equal(await requestPortalLink('', form), 'error')
  assert.equal(new URL(attempts[0].url).hostname, 'api.brevo.com')
  assert.equal(await requestPortalLink('', form), 'sent')
  assert.equal(attempts.length, 2)
  assert.deepEqual(reservations, ['sign_in','sign_in'])
  const mail = JSON.parse(attempts[1].init.body)
  assert.deepEqual(mail.to, [{email}])
  assert.ok(mail.htmlContent.includes('/api/auth/callback/'))
  assert.ok(mail.htmlContent.includes('15 minutes'))
})

test('production requires the dedicated Brevo settings', () => {
  const build = () => require('../next.config.js')(require('next/constants').PHASE_PRODUCTION_BUILD)
  const env = process.env
  try {
    process.env = { VERCEL_ENV: 'production', DATABASE_URL: 'mock', AUTH_SECRET: 'mock', AUTH_URL: 'https://example.com',
      IRIS_DOCUMENT_EMAIL: 'forward@example.com', RESEND_API_KEY: 'legacy-test-only', EMAIL_FROM: 'legacy@example.com' }
    assert.throws(build, /BREVO_API_KEY, BREVO_FROM_EMAIL/)
    delete process.env.RESEND_API_KEY
    delete process.env.EMAIL_FROM
    Object.assign(process.env, { BREVO_API_KEY: 'test-only', BREVO_FROM_EMAIL: 'sender@example.com' })
    assert.doesNotThrow(build)
  } finally { process.env = env }
})

test('one recipient, one request, only a confirmed message ID counts as accepted', async t => {
  const { randomUUID } = require('node:crypto')
  const key = randomUUID()
  const message = { to: 'guest@example.com', subject: 'Receipt', text: 'Okim' }
  const requests = []
  let reply = () => Response.json({messageId:'mock'}, {status:201})
  t.mock.method(global, 'fetch', async (url, init) => {
    requests.push({url, init})
    return reply()
  })
  const { sendBrevoMail } = require('../src/lib/brevo-mail.ts')
  const previous = process.env
  process.env = { AUTH_URL:'http://127.0.0.1', BREVO_API_KEY:'mock', BREVO_FROM_EMAIL:'sender@example.com' }
  t.after(()=>{ process.env = previous })
  assert.equal(await sendBrevoMail(message,key),'accepted')
  assert.equal(requests.length,1)
  const {url, init} = requests[0]
  assert.equal(url,'https://api.brevo.com/v3/smtp/email')
  assert.equal(init.method,'POST')
  assert.equal(init.redirect,'error')
  assert.equal(new Headers(init.headers).get('api-key'),'mock')
  assert.ok(init.signal instanceof AbortSignal)
  assert.deepEqual(JSON.parse(init.body),{
    to:[{email:message.to}], subject:'Receipt', sender:{email:'sender@example.com',name:'Okim Dive'},
    textContent:'Okim', headers:{idempotencyKey:key},
  })
  for(const [response,expected] of [
    [()=>Response.json({messageId:' '},{status:201}),'uncertain'],
    [()=>Response.json({id:'wrong field'},{status:201}),'uncertain'],
    [()=>new Response('bad json',{status:201}),'uncertain'],
    [()=>Response.json({code:'duplicate_parameter'},{status:400}),'uncertain'],
    [()=>Response.json({message:'busy'},{status:503}),'uncertain'],
    [()=>Response.json({message:'denied'},{status:401}),'failed'],
    [()=>{ throw Error('Private provider response') },'uncertain'],
    [()=>{ throw new DOMException('Timed out','TimeoutError') },'uncertain'],
  ]) {
    reply = response
    const before = requests.length
    assert.equal(await sendBrevoMail(message),expected)
    assert.equal(requests.length, before+1)
  }
  const timer = t.mock.method(AbortSignal, 'timeout', () =>
    AbortSignal.abort(new DOMException('Timed out','TimeoutError')))
  reply = () => requests.at(-1).init.signal.throwIfAborted()
  assert.equal(await sendBrevoMail(message),'uncertain')
  assert.equal(timer.mock.calls.length,1)
  assert.ok(timer.mock.calls[0].arguments[0] > 0 && timer.mock.calls[0].arguments[0] <= 10000)
  const before = requests.length
  for (const to of ['a@example.com,b@example.com','x；y@example.com','x＠y@example.com','x\n@example.com'])
    assert.equal(await sendBrevoMail({...message,to}),'failed')
  process.env.BREVO_FROM_EMAIL = ' '
  assert.equal(await sendBrevoMail(message),'failed')
  process.env.BREVO_FROM_EMAIL = 'sender@example.com'
  delete process.env.BREVO_API_KEY
  assert.equal(await sendBrevoMail(message),'failed')
  process.env.OKIM_DISABLE_EMAILS = '1'
  assert.equal(await sendBrevoMail(message),'suppressed')
  process.env.AUTH_URL = 'https://example.com'
  assert.equal(await sendBrevoMail(message),'failed')
  assert.equal(requests.length,before)
})

test('every shared Playwright project excludes the legacy mail-producing specs', async () => {
  // Import configuration only. Never start or connect to a shared server.
  const { default: config } = await import('../playwright.config.mjs')
  assert.ok(config.projects.length > 0)
  for (const project of config.projects) {
    for (const spec of ['rate-limit.spec.mjs', 'customer-setup.spec.mjs', 'm4-booking.spec.mjs']) {
      assert.ok(project.testIgnore?.includes(spec), project.name + ' must ignore ' + spec)
      assert.ok(!project.testMatch?.includes(spec), project.name + ' still includes ' + spec)
    }
  }
})
