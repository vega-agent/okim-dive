// Start from the Plan 1 schema in the named disposable database. Each case rolls back.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { Socket } = require('node:net')
const path = require('node:path')
const { test } = require('node:test')
const { Client } = require('@neondatabase/serverless')

const target = {
  host: '127.0.0.1',
  port: 55433,
  user: 'okim_payment_test',
  database: 'okim_tioman_finance_migration',
}
const { fixture, originalTables, fingerprints } = require('../support/tioman-migration.cjs')

async function verifyLedgerConstraints(client) {
  await client.query(`INSERT INTO tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity)
    SELECT 'other','open_water',id,'Shop','2030-06-05','2030-06-07',2 FROM tioman_instructors WHERE is_iris;
    INSERT INTO tioman_parties(id,activity_id,intake_channel,organiser_name,organiser_phone)
      VALUES ('other','other','walk_in','Other','Phone');
    INSERT INTO tioman_participants(id,activity_id,party_id,name,price_minor,deposit_minor)
      VALUES ('other','other','other','Other diver',170000,85000);
    INSERT INTO tioman_transfers(id,activity_id,mutation_key,fingerprint,actor_id,payer_name,payer_phone,bank_date,reference,total_minor,version)
      VALUES ('cash','audit','cash','fixture','audit','Sponsor','Phone','2030-05-01','Test reference',85000,2);
    INSERT INTO tioman_receipts(id,transfer_id,snapshot) VALUES ('receipt','cash','{}');`)
  await client.query('SAVEPOINT bad_line')
  await assert.rejects(
    client.query(`INSERT INTO tioman_allocations(id,transfer_id,participant_id,activity_id,amount_minor)
    VALUES ('line','cash','other','audit',85000)`),
    { code: '23503' },
  )
  await client.query('ROLLBACK TO SAVEPOINT bad_line')
  await client.query(`INSERT INTO tioman_allocations(id,transfer_id,participant_id,activity_id,amount_minor)
    VALUES ('line','cash','audit','audit',84999)`)
  await assert.rejects(client.query('SET CONSTRAINTS ALL IMMEDIATE'), {
    code: '23514',
  })
  await client.query('ROLLBACK TO SAVEPOINT bad_line')
  await client.query(`INSERT INTO tioman_allocations(id,transfer_id,participant_id,activity_id,amount_minor)
    VALUES ('line','cash','audit','audit',85000)`)
  await client.query('SET CONSTRAINTS ALL IMMEDIATE')
}

test('additive Tioman finance migration preserves every Plan 1 table and permits a clean retry after an injected failure', async () => {
  const client = new Client({
    ...target,
    password: '',
    stream: new Socket(),
    ssl: false,
  })
  client.neonConfig.pipelineConnect = false
  await client.connect()
  try {
    const identity = await client.query(`SELECT host(inet_server_addr()) AS host, inet_server_port() AS port,
      current_user AS "user", current_database() AS database`)
    assert.deepEqual(identity.rows[0], target)
    const tables = await originalTables(client)
    assert.ok(tables.some((t) => t.table_name === 'tioman_participants'))
    assert.ok(
      tables.every((t) => t.table_name !== 'tioman_transfers'),
      'Use a Plan 1 baseline',
    )
    const migration = readFileSync(
      path.resolve(__dirname, '../../src/db/migrations/20261203_tioman_finance.sql'),
      'utf8',
    )
    assert.match(migration, /^BEGIN;[\s\S]*COMMIT;\s*$/)
    const ddl = migration.replace(/^BEGIN;/, '').replace(/COMMIT;\s*$/, '')
    const baseline = await fingerprints(client, tables)
    for (const scenario of ['empty', 'injected failure', 'populated retry']) {
      await client.query('BEGIN')
      if (scenario !== 'empty') await client.query(fixture)
      const before = await fingerprints(client, tables)
      await client.query(ddl)
      assert.deepEqual(await fingerprints(client, tables), before)
      const invalid = await client.query(
        "SELECT conname FROM pg_constraint WHERE connamespace='public'::regnamespace AND NOT convalidated",
      )
      assert.deepEqual(invalid.rows, [])
      if (scenario === 'populated retry') await verifyLedgerConstraints(client)
      await client.query('SET CONSTRAINTS ALL IMMEDIATE')
      if (scenario === 'injected failure') await assert.rejects(client.query('SELECT 1/0'), { code: '22012' })
      await client.query('ROLLBACK')
      assert.deepEqual(await originalTables(client), tables)
      assert.deepEqual(await fingerprints(client, tables), baseline)
      console.log(
        scenario,
        before.length,
        'original table fingerprints matched;',
        before
          .filter((t) => t.rows)
          .map((t) => t.name + '=' + t.rows)
          .join(', '),
      )
    }
  } finally {
    await client.query('ROLLBACK')
    await client.end()
  }
})
