const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { classFixture } = require('../support/tioman-class-fixture.cjs')
const { rosterPath, rosterLinkId } = require('../../src/lib/tioman-roster-link.ts')
const { readPublicRoster, submitPublicRoster } = require('../../src/lib/tioman-public-roster.ts')

test('a roster link is signed for this purpose and travels in the fragment', () => {
  const saved = process.env.AUTH_SECRET
  process.env.AUTH_SECRET = randomUUID()
  try {
    const id = randomUUID()
    const url = new URL(rosterPath(id), 'http://127.0.0.1')
    assert.equal(url.pathname + url.search, '/tioman/roster')
    assert.equal(rosterLinkId(url.hash.slice(1)), id)
    assert.equal(rosterLinkId(id), null)
    assert.equal(rosterLinkId(url.hash.slice(1).replace(id, randomUUID())), null)
  } finally {
    if (saved === undefined) delete process.env.AUTH_SECRET
    else process.env.AUTH_SECRET = saved
  }
})

test('only pending places on the current group link can become participants', async () => {
  await classFixture(async ({ tx, client, activityId, students }) => {
    const roster = randomUUID(),
      link = randomUUID(),
      replacement = randomUUID()
    const place = randomUUID()
    await client.query('insert into tioman_rosters(id,activity_id,link_id) values ($1,$2,$3)', [
      roster,
      activityId,
      link,
    ])
    await client.query('update tioman_parties set roster_id=$1 where id=$2', [roster, students[0]])
    await client.query(
      'insert into tioman_roster_places(id,party_id,name,price_minor,deposit_minor) values ($1,$2,$3,30000,15000)',
      [place, students[0], 'New diver'],
    )
    const before = await readPublicRoster(tx, link)
    assert.equal(before.status, 'open')
    assert.deepEqual(
      before.locked.map((person) => person.name),
      ['Student 0'],
    )
    assert.deepEqual(
      before.places.map((person) => person.name),
      ['New diver'],
    )
    const entry = { id: place, name: 'New diver', email: 'new@example.com' }
    const count = async () =>
      Number(
        (await client.query('select count(*) from tioman_participants where activity_id=$1', [activityId]))
          .rows[0].count,
      )
    assert.equal((await submitPublicRoster(tx, link, [{ ...entry, id: students[1] }])).status, 'invalid')
    await client.query('update tioman_participants set email=$1 where id=$2', [
      'existing@example.com',
      students[1],
    ])
    assert.equal(
      (await submitPublicRoster(tx, link, [{ ...entry, email: 'Existing@example.com' }])).status,
      'review',
    )
    assert.equal(await count(), 3)
    await client.query('update tioman_rosters set link_id=$1 where id=$2', [replacement, roster])
    assert.deepEqual(await readPublicRoster(tx, link), { status: 'unavailable' })
    assert.deepEqual(await submitPublicRoster(tx, link, [entry]), { status: 'unavailable' })
    await client.query("update tioman_parties set hold_deadline='2000-01-01' where id=$1", [students[0]])
    assert.deepEqual(await submitPublicRoster(tx, replacement, [entry]), { status: 'paused' })
    await client.query("update tioman_parties set hold_deadline='2098-01-01' where id=$1", [students[0]])
    assert.equal((await submitPublicRoster(tx, replacement, [entry])).status, 'submitted')
    assert.equal((await submitPublicRoster(tx, replacement, [entry])).status, 'submitted')
    assert.equal(
      (await submitPublicRoster(tx, replacement, [{ ...entry, name: 'Changed' }])).status,
      'alreadySubmitted',
    )
    assert.equal(await count(), 4)
    const actual = (
      await client.query('select id,name,price_minor,deposit_minor from tioman_participants where id=$1', [
        place,
      ])
    ).rows[0]
    assert.deepEqual(actual, { id: place, name: entry.name, price_minor: 30000, deposit_minor: 15000 })
    assert.equal(
      (await client.query('select count(*)::int as n from tioman_roster_places where id=$1', [place])).rows[0]
        .n,
      0,
    )
  })
})

test('differently priced blank places keep their quotes with the matching named diver', async () => {
  await classFixture(
    async ({ tx, client, activityId, students }) => {
      const roster = randomUUID(),
        link = randomUUID(),
        first = randomUUID(),
        second = randomUUID()
      await client.query('update tioman_activities set capacity=5 where id=$1', [activityId])
      await client.query('insert into tioman_rosters(id,activity_id,link_id) values ($1,$2,$3)', [
        roster,
        activityId,
        link,
      ])
      await client.query('update tioman_parties set roster_id=$1 where id=$2', [roster, students[0]])
      await client.query(
        'insert into tioman_roster_places(id,party_id,price_minor,deposit_minor) values ($1,$3,20000,5000),($2,$3,35550,15000)',
        [first, second, students[0]],
      )
      const view = await readPublicRoster(tx, link)
      assert.deepEqual(view.places, [
        { id: first, name: '', email: '', priceMinor: 20000, depositMinor: 5000 },
        { id: second, name: '', email: '', priceMinor: 35550, depositMinor: 15000 },
      ])
      const entries = [
        { id: second, name: 'Diver B', email: 'b@example.com', priceMinor: 1 },
        { id: first, name: 'Diver A', email: 'a@example.com' },
      ]
      assert.equal((await submitPublicRoster(tx, link, entries)).status, 'submitted')
      assert.equal((await submitPublicRoster(tx, link, entries.toReversed())).status, 'submitted')
      assert.equal((await submitPublicRoster(tx, link, [entries[0]])).status, 'alreadySubmitted')
      const rows = (
        await client.query(
          'select name,price_minor,deposit_minor from tioman_participants where id=any($1) order by name',
          [[first, second]],
        )
      ).rows
      assert.deepEqual(rows, [
        { name: 'Diver A', price_minor: 20000, deposit_minor: 5000 },
        { name: 'Diver B', price_minor: 35550, deposit_minor: 15000 },
      ])
    },
    { kind: 'fun_dive' },
  )
})
