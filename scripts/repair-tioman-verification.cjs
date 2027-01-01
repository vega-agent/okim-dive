// Local rehearsal only. The attested pool accepts no connection URL.
const assert = require('node:assert/strict')
const { profile, createTiomanPool, firstVerificationDDL, hasFirstVerification } = require('../tests/support/tioman-local.cjs')

async function repair(client) {
  await client.query('BEGIN')
  try {
    await client.query("SET LOCAL lock_timeout = '3s'")
    await client.query('SET LOCAL search_path = public, pg_temp')
    await client.query('LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE')
    const installed = await hasFirstVerification(client)
    if (!installed) {
      const { rows: [state] } = await client.query(`SELECT
        pg_typeof((NULL::public.users)."emailVerified") = 'timestamp'::regtype AND
        pg_typeof((NULL::public.users).first_email_verified_at) = 'timestamptz'::regtype AS compatible,
        EXISTS (SELECT FROM public.users WHERE "emailVerified" IS NOT NULL AND first_email_verified_at IS NULL) AS missing`)
      assert.ok(state.compatible, 'Unexpected local verification column types')
      assert.ok(!state.missing, 'Verified users lack first-verification dates. Review history before repair.')
      await client.query(firstVerificationDDL().sql)
      assert.ok(await hasFirstVerification(client), 'First-verification repair failed validation')
    }
    await client.query('COMMIT')
    console.log(installed ? 'Already installed. No changes.' : 'Installed local tioman_first_verification function and trigger.')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

async function main() {
  assert.deepEqual(process.argv.slice(2), ['--apply'], 'Expected --apply for the local rehearsal repair')
  assert.equal(profile, 'demo', 'The targeted repair is only for the demo database')
  const pool = createTiomanPool()
  try {
    const client = await pool.connect()
    try { await repair(client) } finally { client.release() }
  } finally {
    await pool.end()
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
