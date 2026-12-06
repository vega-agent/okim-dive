// No environment URL is accepted. Every physical connection checks its server
// identity before the pool can hand it to application or fixture code.
const assert = require('node:assert/strict')
const { Socket } = require('node:net')
const { Client, Pool } = require('@neondatabase/serverless')

const target = Object.freeze({
  host: '127.0.0.1', port: 55433, database: 'okim_tioman_rehearsal', role: 'okim_payment_test',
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

async function openTiomanLocal() {
  process.env.OKIM_DISABLE_EMAILS = '1'
  delete process.env.RESEND_API_KEY
  process.env.AUTH_URL = 'http://127.0.0.1'
  const pool = createTiomanPool()
  try {
    const client = await pool.connect()
    client.release()
    return pool
  } catch (error) {
    await pool.end()
    throw error
  }
}

module.exports = { target, createTiomanPool, openTiomanLocal }
