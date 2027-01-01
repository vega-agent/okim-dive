// No environment URL is accepted. Every physical connection checks its server
// identity before the pool can hand it to application or fixture code.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { Socket } = require('node:net')
const { join } = require('node:path')
const { Client, Pool } = require('@neondatabase/serverless')

const profile = process.env.TIOMAN_REHEARSAL ?? 'demo'
assert.ok(profile === 'demo' || profile === 'migrated', 'TIOMAN_REHEARSAL must be demo or migrated')
const target = Object.freeze({
  host: '127.0.0.1', port: 55433, role: 'okim_payment_test',
  database: profile === 'migrated' ? 'okim_tioman_migrated' : 'okim_tioman_rehearsal',
})
const identitySQL = `SELECT current_database() AS database, current_user AS role,
  inet_server_port() AS port, host(inet_server_addr()) AS host,
  to_regclass('public.payment_allocations') IS NOT NULL AS migrated`

class AttestedClient extends Client {
  constructor(config) {
    super({ ...config, stream: new Socket(), ssl: false })
    this.neonConfig.pipelineConnect = false
  }

  connect(callback) {
    super.connect(error => {
      if (error) return callback(error)
      this.query(identitySQL).then(({ rows }) => {
        assert.deepEqual(rows[0], { ...target, migrated: true }, 'Incorrect Tioman test database')
        callback()
      }).catch(error => { this.end(); callback(error) })
    })
  }
}

// A bundled Next app must construct the same Pool class used by its Drizzle driver.
function createTiomanPool(PoolClass = Pool) {
  const pool = new PoolClass({ ...target, user: target.role, password: '', ssl: false,
    max: 6, connectionTimeoutMillis: 5000, idleTimeoutMillis: 3000 })
  pool.Client = AttestedClient
  return pool
}

// Drizzle's table export omits SQL functions and triggers. Keep the migration
// as the sole source for the local check and the two-statement repair.
function firstVerificationDDL() {
  const source = readFileSync(join(__dirname, '../../src/db/migrations/20261203_tioman_rewards.sql'), 'utf8')
  const match = source.match(/^CREATE FUNCTION tioman_first_verification\(\) RETURNS trigger LANGUAGE plpgsql AS \$\$([^$]+)\$\$;\s+(CREATE TRIGGER tioman_first_verification [^;]+ EXECUTE FUNCTION tioman_first_verification\(\));/m)
  assert.ok(match, 'Review the first-verification DDL in the rewards migration')
  return { sql: match[0], body: match[1], trigger: match[2].replace(/\s+/g, ' ').replace(' ON users ', ' ON public.users ') }
}

async function hasFirstVerification(db) {
  const { rows: [state] } = await db.query(`SELECT p.prosrc AS body, pg_get_triggerdef(t.oid) AS definition,
      t.tgfoid = p.oid AND t.tgenabled IN ('O','A') AND NOT p.prosecdef
        AND current_setting('session_replication_role') = 'origin' AS active
    FROM (SELECT 1) anchor
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure('public.tioman_first_verification()')
    LEFT JOIN pg_trigger t ON t.tgrelid = 'public.users'::regclass
      AND t.tgname = 'tioman_first_verification' AND NOT t.tgisinternal`)
  if (state.body === null && state.definition === null) return false
  const expected = firstVerificationDDL()
  assert.ok(state.active && state.body === expected.body && state.definition === expected.trigger,
    'Local tioman_first_verification is incomplete, disabled or different from the rewards migration. Inspect before repair.')
  return true
}

// A table-only export also omits finance triggers and the instructor seed.
// Check each table's trigger, since seven tables share the same trigger name.
async function assertMigratedRehearsal(db) {
  const { rows: [state] } = await db.query(`WITH required(rel, trigger_name, fn) AS (
      SELECT unnest(ARRAY['tioman_transfers','tioman_allocations','tioman_receipts',
        'tioman_price_changes','tioman_refunds','tioman_decisions','tioman_outcomes']),
        'tioman_cash_immutable', 'tioman_cash_immutable'
      UNION ALL VALUES
        ('tioman_transfers','tioman_transfer_reconciles','tioman_check_transfer'),
        ('tioman_allocations','tioman_allocation_reconciles','tioman_check_transfer'),
        ('tioman_participants','tioman_protect_completion','tioman_protect_completion')
    )
    SELECT EXISTS (SELECT FROM public.tioman_instructors WHERE is_iris) AS instructor,
      ARRAY(SELECT rel || '.' || trigger_name FROM required r WHERE NOT EXISTS (
        SELECT FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.' || r.rel)
          AND t.tgname = r.trigger_name AND t.tgfoid = to_regprocedure('public.' || r.fn || '()')
          AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
      )) AS missing`)
  assert.deepEqual(state.missing, [], 'Missing or disabled Tioman finance triggers')
  assert.ok(state.instructor, 'Missing baseline Tioman instructor')
}

async function openTiomanLocal() {
  process.env.OKIM_DISABLE_EMAILS = '1'
  delete process.env.RESEND_API_KEY
  delete process.env.AUTH_RESEND_KEY
  delete process.env.BREVO_API_KEY
  delete process.env.BREVO_FROM_EMAIL
  delete process.env.BREVO_FROM_NAME
  process.env.AUTH_URL = 'http://127.0.0.1'
  const pool = createTiomanPool()
  try {
    assert.ok(await hasFirstVerification(pool),
      'Missing local tioman_first_verification. See README.md#overseas-guest-rehearsal before running fixtures.')
    if (profile === 'migrated') await assertMigratedRehearsal(pool)
    return pool
  } catch (error) {
    await pool.end()
    throw error
  }
}

module.exports = { profile, target, createTiomanPool, openTiomanLocal, firstVerificationDDL, hasFirstVerification }
