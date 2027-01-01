const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { openTiomanLocal } = require('../support/tioman-local.cjs')

test('first verification survives repeat sign-in but cannot follow a different email', async () => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  const id = randomUUID()
  const email = id + '@example.com'
  const first = '2026-01-31T16:00:00.000Z'
  const later = '2026-03-01T00:00:00.000Z'
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL TIME ZONE 'Asia/Kuala_Lumpur'")
    const inserted = await client.query(`INSERT INTO users(id,email,"emailVerified")
      VALUES ($1,$2,$3) RETURNING first_email_verified_at`, [id, email, first])
    assert.equal(inserted.rows[0].first_email_verified_at?.toISOString(), first)

    const repeat = await client.query(`UPDATE users SET email=$2, "emailVerified"=$3
      WHERE id=$1 RETURNING first_email_verified_at`, [id, email.toUpperCase(), later])
    assert.equal(repeat.rows[0].first_email_verified_at.toISOString(), first)

    const changed = await client.query(`UPDATE users SET email=$2 WHERE id=$1
      RETURNING "emailVerified", first_email_verified_at`, [id, 'new-' + email])
    assert.deepEqual(changed.rows[0], { emailVerified: null, first_email_verified_at: null })
    const verified = await client.query(`UPDATE users SET "emailVerified"=$2 WHERE id=$1
      RETURNING first_email_verified_at`, [id, later])
    assert.equal(verified.rows[0].first_email_verified_at.toISOString(), later)
  } finally {
    await client.query('ROLLBACK')
    client.release()
    await pool.end()
  }
})
