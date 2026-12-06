const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { Socket } = require('node:net')
const path = require('node:path')
const { test } = require('node:test')
const { Client } = require('@neondatabase/serverless')
const { fixture, fingerprints, originalTables } = require('../support/tioman-migration.cjs')

function migrationBody(name) {
  const source = readFileSync(path.join(__dirname, '../../src/db/migrations', name), 'utf8')
  assert.match(source, /^BEGIN;[\s\S]*COMMIT;\s*$/)
  return source.replace(/^BEGIN;/, '').replace(/COMMIT;\s*$/, '')
}

test('rewards migration rolls back and retries without changing historical lots, policies or completion dates', async () => {
  const target = {
    database: 'okim_tioman_finance_migration',
    user: 'okim_payment_test',
    host: '127.0.0.1',
    port: 55433,
  }
  const client = new Client({ ...target, password: '', stream: new Socket(), ssl: false })
  client.neonConfig.pipelineConnect = false
  await client.connect()
  try {
    const identity = await client.query(
      'SELECT current_database() AS database, current_user AS "user", host(inet_server_addr()) AS host, inet_server_port() AS port',
    )
    assert.deepEqual(identity.rows[0], target)
    await client.query('BEGIN')
    await client.query(migrationBody('20261203_tioman_finance.sql'))
    await client.query(fixture)
    await client.query(`UPDATE users SET "emailVerified"='2025-01-03' WHERE id='audit';
      UPDATE points_ledger SET expires_at='2027-02-28', rate_snapshot=3.5000, rule_snapshot='{"legacy":true}' WHERE id='audit';
      INSERT INTO points_ledger(id,customer_id,booking_id,type,points,source_lot_id)
        VALUES ('audit-reversal','audit','audit','reversed',-2,'audit');
      UPDATE tioman_participants SET attendance_state='completed',completed_at='2025-01-05',completed_by='audit' WHERE id='audit';
      INSERT INTO tioman_outcomes(id,activity_id,participant_id,actor_id,mutation_key,fingerprint,outcome,version,
        attendance_confirmed,report_confirmed,visit_delivered,recorded_at)
        VALUES ('audit','audit','audit','audit','audit','audit','complete',2,true,false,false,'2025-01-05');`)
    const tables = await originalTables(client)
    const before = await fingerprints(client, tables)
    await client.query('SAVEPOINT before_rewards')
    const ddl = migrationBody('20261203_tioman_rewards.sql')
    await client.query(ddl)
    await assert.rejects(client.query('SELECT 1/0'), { code: '22012' })
    await client.query('ROLLBACK TO before_rewards')
    assert.deepEqual(await originalTables(client), tables)
    assert.deepEqual(await fingerprints(client, tables), before)
    await client.query(ddl)
    await client.query('SET CONSTRAINTS ALL IMMEDIATE')
    assert.deepEqual(await fingerprints(client, tables), before)
    assert.equal((await client.query('SELECT count(*)::int AS n FROM tioman_entitlements')).rows[0].n, 0)
    assert.equal(
      (await client.query("SELECT count(*)::int AS n FROM settings WHERE key='tioman_rewards'")).rows[0].n,
      0,
    )
    console.log(
      tables.length,
      'original table fingerprints matched; pre-activation completion has no entitlement or deadline',
    )
  } finally {
    await client.query('ROLLBACK')
    await client.end()
  }
})
