const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { sql } = require('drizzle-orm')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')

let session, db
for (const [name, exports] of [
  ['@/auth', { auth: async () => session }],
  [
    '@/db',
    {
      get transactionDb() {
        return db
      },
      get db() {
        return db
      },
    },
  ],
  ['next/cache', { revalidatePath() {} }],
]) {
  const id = require.resolve(name)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
const {
  searchAwardMembers,
  awardManualPoints,
  readManualAwardReceipt,
} = require('../../src/lib/manual-points-actions.ts')

test('manual points server actions on the guarded database', async (t) => {
  const pool = await openTiomanLocal()
  db = drizzle(pool)
  const transaction = db.transaction.bind(db)
  db.transaction = (run) =>
    transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL TIME ZONE 'Asia/Kuala_Lumpur'`)
      return run(tx)
    })
  const prefix = randomUUID()
  const owner = prefix + '-iris'
  const id = (n) => prefix + '-' + String(n).padStart(2, '0')
  const mailbox = (identity) => identity + '@example.com'
  const input = {
    key: randomUUID(),
    memberIds: [id(0), id(21)],
    points: 100,
    expiryDate: '2098-04-03',
    reason: 'Private dive award',
  }
  const countAwards = async () =>
    (
      await pool.query("select count(*)::int as n from points_ledger where customer_id like $1 and type='manual'", [
        prefix + '%',
      ])
    ).rows[0].n
  const instructor = { id: owner, role: 'instructor' }
  process.env.OKIM_REGISTRATION_OWNER_USER_ID = owner
  process.env.AUTH_INSTRUCTOR_EMAILS = mailbox(id(25))
  try {
    await pool.query('insert into users(id,email,role,"emailVerified") values($1,$2,\'instructor\',now())', [
      owner,
      mailbox(owner),
    ])
    // 22 eligible, followed by an unverified, merged, instructor, allowlisted and unlinked customer.
    await pool.query(
      `insert into users(id,email,"emailVerified",role)
      select username,username || '@example.com',case when n<>22 then now() end,
             case when n=24 then 'instructor' else 'customer' end
      from generate_series(0,26) n cross join lateral (select $1 || '-' || lpad(n::text,2,'0') as username) u`,
      [prefix],
    )
    await pool.query(
      `insert into customers(id,user_id,email,name,merged_into)
      select id, case when id<>$2 then id end, email, 'Diver ' || id, case when id=$3 then $4 end
      from users where id like $1 and id<>$5`,
      [prefix + '%', id(26), id(23), id(0), owner],
    )

    await t.test(
      'rejects anonymous, diver, peer instructor and unverified owner on search, award and receipt lookup',
      async () => {
        for (const user of [null, { id: owner, role: 'customer' }, { id: id(24), role: 'instructor' }]) {
          session = user ? { user } : null
          assert.deepEqual(await awardManualPoints(input), { status: 'unauthorized' })
          await assert.rejects(searchAwardMembers('', 0), /Access unavailable/)
          await assert.rejects(readManualAwardReceipt(input.key), /Access unavailable/)
        }
        session = { user: instructor }
        await pool.query('update users set "emailVerified"=null where id=$1', [owner])
        assert.deepEqual(await awardManualPoints(input), { status: 'unauthorized' })
        await assert.rejects(searchAwardMembers('', 0), /Access unavailable/)
        await assert.rejects(readManualAwardReceipt(input.key), /Access unavailable/)
        await pool.query('update users set "emailVerified"=now() where id=$1', [owner])
      },
    )

    await t.test('the owner can distinguish a missing receipt from an invalid key', async () => {
      assert.equal(await readManualAwardReceipt(input.key), null)
      await assert.rejects(readManualAwardReceipt('invalid'), /Invalid award key/)
    })

    await t.test('pages and searches all eligible accounts by literal name or verified email', async () => {
      const first = await searchAwardMembers('Diver ' + prefix, 0)
      const second = await searchAwardMembers('Diver ' + prefix, 20)
      assert.equal(first.more, true)
      assert.equal(first.members.length, 20)
      assert.equal(second.more, false)
      assert.deepEqual(
        [...first.members, ...second.members].map((member) => member.id),
        Array.from({ length: 22 }, (_, n) => id(n)),
      )
      assert.deepEqual((await searchAwardMembers(mailbox(id(21)).toUpperCase(), 0)).members, [
        { id: id(21), name: 'Diver ' + id(21), email: mailbox(id(21)) },
      ])
      assert.deepEqual(await searchAwardMembers('%' + prefix, 0), { members: [], more: false })
    })

    await t.test('invalid payloads and changed membership create zero awards', async () => {
      for (const fields of [
        { points: 0 },
        { points: 2.5 },
        { points: 2147483648 },
        { reason: '  ' },
        { reason: 'x'.repeat(501) },
        { expiryDate: '2098-02-30' },
        { expiryDate: '2000-01-01' },
        { key: 'bad' },
        { memberIds: [] },
        { memberIds: [id(0), id(0)] },
        { memberIds: [null] },
      ])
        assert.deepEqual(await awardManualPoints({ ...input, ...fields }), { status: 'invalid' })
      const denied = [22, 23, 24, 25, 26, 99].map(id)
      assert.deepEqual(await awardManualPoints({ ...input, memberIds: [id(0), ...denied] }), {
        status: 'ineligible',
        ids: denied,
      })
      assert.equal(await countAwards(), 0)
    })

    await t.test(
      'concurrent replay gives each selected member one award and remembers the result past midnight',
      async (t) => {
        const cutoff = Date.parse('2098-04-03T16:00:00.000Z')
        const clock = t.mock.method(Date, 'now', () => cutoff - 1)
        const success = { status: 'awarded', count: 2, total: 200 }
        assert.deepEqual(
          await Promise.all([
            awardManualPoints(input),
            awardManualPoints({ ...input, memberIds: [...input.memberIds].reverse() }),
          ]),
          [success, success],
        )
        const rows = (
          await pool.query(
            `select customer_id,points,note,to_char(created_at,'YYYY-MM-DD HH24:MI:SS.MS') as issued,
        to_char(expires_at,'YYYY-MM-DD HH24:MI:SS') as cutoff,
        booking_id,payment_id,operation_key from points_ledger where customer_id like $1 order by customer_id`,
            [prefix + '%'],
          )
        ).rows
        const receiptId = 'manual-points:' + input.key
        assert.deepEqual(
          rows,
          input.memberIds.map((customer_id) => ({
            customer_id,
            points: 100,
            note: input.reason,
            issued: '2098-04-03 15:59:59.999',
            cutoff: '2098-04-03 16:00:00',
            booking_id: null,
            payment_id: null,
            operation_key: receiptId + ':' + customer_id,
          })),
        )
        const receipts = await pool.query('select actor_user_id,entity_id,meta from audit_log where id=$1', [receiptId])
        assert.equal(receipts.rowCount, 1)
        const { actor_user_id, entity_id, meta } = receipts.rows[0]
        assert.equal(actor_user_id, owner)
        assert.equal(entity_id, input.key)
        assert.deepEqual(Object.keys(meta).sort(), ['count', 'digest', 'total'])
        assert.equal(meta.count, 2)
        assert.equal(meta.total, 200)
        assert.match(meta.digest, /^[0-9a-f]{64}$/)
        clock.mock.mockImplementation(() => cutoff)
        assert.deepEqual(await awardManualPoints({ ...input, key: randomUUID() }), { status: 'invalid' })
        await pool.query('update customers set merged_into=$1 where id=$2', [id(0), id(21)])
        assert.deepEqual(await readManualAwardReceipt(input.key), { count: 2, total: 200 })
        assert.deepEqual(await awardManualPoints(input), success)
        for (const changed of [
          { points: 101 },
          { expiryDate: '2098-04-04' },
          { reason: 'Different' },
          { memberIds: [id(0)] },
        ]) {
          assert.deepEqual(await awardManualPoints({ ...input, ...changed }), { status: 'conflict' })
        }
        assert.equal(await countAwards(), 2)
      },
    )

    await t.test('a conflicting ledger write rolls back the entire batch and permits a clean retry', async () => {
      const members = [id(1), id(2)]
      const key = randomUUID()
      const receiptId = 'manual-points:' + key
      const blocker = randomUUID()
      await pool.query(
        `insert into points_ledger(id,customer_id,type,points,operation_key)
        values($1,$2,'earned',1,$3)`,
        [blocker, id(2), receiptId + ':' + id(2)],
      )
      const batch = { ...input, key, memberIds: members }
      await assert.rejects(awardManualPoints(batch), (error) => error.cause?.code === '23505')
      assert.equal(await countAwards(), 2)
      assert.equal((await pool.query('select id from audit_log where id=$1', [receiptId])).rowCount, 0)
      await pool.query('delete from points_ledger where id=$1', [blocker])
      assert.deepEqual(await awardManualPoints(batch), { status: 'awarded', count: 2, total: 200 })
    })
  } finally {
    await pool.query('delete from points_ledger where customer_id like $1', [prefix + '%'])
    await pool.query('delete from audit_log where actor_user_id=$1', [owner])
    await pool.query('delete from customers where id like $1', [prefix + '%'])
    await pool.query('delete from users where id like $1', [prefix + '%'])
    await pool.end()
  }
})
