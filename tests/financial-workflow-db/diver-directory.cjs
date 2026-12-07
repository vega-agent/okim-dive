const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const { readDiverDirectory } = require('../../src/lib/diver-directory.ts')

test('guest directory reconciles both rosters, independent deadlines and verified membership', async () => {
  const pool = await openTiomanLocal()
  const client = await pool.connect()
  try {
    await client.query('begin')
    const db = drizzle(client)
    const id = randomUUID(),
      email = id + '@example.com'
    const directory = async () => (await readDiverDirectory(db, 0)).divers
    const mei = async () => (await directory()).filter((row) => row.email === email)
    await client.query('insert into users(id,email,role,"emailVerified") values($1,$2,\'instructor\',now())', [
      id,
      'iris-' + email,
    ])
    await client.query(
      "insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity) select $1,'fun_dive',id,'Fixture',current_date,current_date,5 from tioman_instructors where is_iris",
      [id],
    )
    await client.query(
      "insert into tioman_parties(id,activity_id,organiser_name,organiser_phone,intake_channel) values ($1,$1,'Organiser','555','walk_in')",
      [id],
    )
    for (const [suffix, mailbox] of [
      ['mei', email.toUpperCase()],
      ['missingA', null],
      ['missingB', null],
      ['sharedA', 'shared-' + email],
      ['sharedB', 'shared-' + email],
    ]) {
      await client.query(
        'insert into tioman_participants(id,activity_id,party_id,name,email,price_minor,deposit_minor) values($1,$2,$2,$3,$4,100,50)',
        [id + suffix, id, suffix, mailbox],
      )
    }
    await client.query(
      "insert into bookings(id,guest_email,product_id,currency,original_price_amount,departure_timezone,status,declarations) values ($1,$2,$1,'MYR',100,'Asia/Kuala_Lumpur','completed',$3)",
      [id, email, { name: 'Mei' }],
    )
    await client.query(
      "insert into overseas_guest_claims(booking_id,deadline,expires_at,points,rm_amount,rule_snapshot) values($1,now()-interval '1 day',now()+interval '1 year',100,100,'{}')",
      [id],
    )
    await client.query(
      "insert into tioman_entitlements(id,participant_id,completed_at,normalized_email,claim_deadline,rule_snapshot,basis,award_points,expires_at) values($1,$2,now(),$3,now()+interval '10 days','{}','[]',30,now()+interval '1 year')",
      [id, id + 'mei', email],
    )
    await client.query('insert into registration_invitations(id,creator,operation_key,cap) values($1,$2,$1,5)', [
      id + 'group',
      id,
    ])
    let [guest] = await mei()
    assert.equal((await mei()).length, 1)
    assert.equal(guest.member, false)
    assert.deepEqual(
      guest.claims.map((d) => d.expired),
      [true, false],
    )
    assert.equal(guest.invitation, null)
    assert.equal((await directory()).filter((r) => r.email === null).length, 2)
    assert.equal((await directory()).filter((r) => r.email === 'shared-' + email && r.shared).length, 2)
    await client.query(
      'insert into registration_invitations(id,creator,operation_key,cap,target_email) values($1,$2,$1,1,$3)',
      [id + 'personal', id, email],
    )
    assert.equal((await mei())[0].invitation.state, 'open')
    await client.query(
      "update registration_invitations set created_at=created_at-interval '8 days',expires_at=expires_at-interval '8 days' where id=$1",
      [id + 'personal'],
    )
    assert.equal((await mei())[0].invitation.state, 'expired')
    await client.query(
      'insert into registration_invitations(id,creator,operation_key,cap,target_email,predecessor) values($1,$2,$1,1,$3,$4)',
      [id + 'new', id, email, id + 'personal'],
    )
    assert.equal((await mei())[0].invitation.state, 'open')
    await client.query('update registration_invitations set closed_at=now() where id=$1', [id + 'new'])
    assert.equal((await mei())[0].invitation.state, 'closed')
    await client.query('insert into users(id,email,"emailVerified") values($1,$2,now())', [id + 'user', email])
    await client.query("insert into customers(id,user_id,email,name) values ($1,$1,$2,'Verified Mei')", [
      id + 'user',
      email,
    ])
    const members = await mei()
    assert.equal(members.length, 1)
    assert.equal(members[0].name, 'Verified Mei')
    assert.equal(members[0].member, true)
  } finally {
    await client.query('rollback')
    client.release()
    await pool.end()
  }
})
