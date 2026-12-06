const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')
const { IRIS_INSTRUCTOR_ID } = require('../../src/lib/instructor-availability.ts')

function stub(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}

test('instructor portal converts, joins, edits and manages holds on the guarded database', async () => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool, { schema })
  const actor = 'tioman-portal-' + randomUUID()
  const inquiry = actor + '-source'
  let role = 'instructor'
  stub('@/db', { db, transactionDb: db })
  stub('@/auth', { auth: async () => (role ? { user: { id: actor, role } } : null) })
  stub('next/cache', { revalidatePath() {} })
  const form = (data) => {
    const result = new FormData()
    for (const [key, value] of Object.entries(data)) result.set(key, value)
    return result
  }
  const defaults = {
    mode: 'create',
    mutationKey: randomUUID(),
    instructorId: IRIS_INSTRUCTOR_ID,
    shop: 'First shop',
    shopConfirmed: 'on',
    instructorConfirmed: 'on',
    kind: 'open_water',
    capacity: '2',
    privateGroup: 'on',
    startDay: '2097-06-10',
    endDay: '2097-06-11',
    deadline: '2097-06-01',
    shopHoldGranted: 'on',
    sourceInquiryId: inquiry,
    intakeChannel: 'website',
    organiserName: 'Organiser',
    organiserPhone: '+60 12 345 6789',
    organiserEmail: actor + '@example.com',
    participants: JSON.stringify([{ name: 'First diver', email: actor + '-diver@example.com', price: '1700.01' }]),
    tiers: JSON.stringify(['1800', '1700', '1400', '1400']),
  }
  const direct = { ...defaults, mutationKey: randomUUID(), sourceInquiryId: '', intakeChannel: 'whatsapp' }
  const count = async (table) => Number((await pool.query('select count(*) as n from ' + table)).rows[0].n)
  try {
    const { saveTiomanBooking: save, changeTiomanHold: hold } = require('../../src/lib/tioman-booking-actions.ts')
    await pool.query("insert into users(id,email) values ($1,$1||'@example.com')", [actor])
    await pool.query(
      "insert into inquiries(id,name,email,message,interest,interest_detail,status) values ($1,'Organiser','reply@example.com','June?','course','course-open-water','handled'),($2,'Other','a@example.com','Waitlist','trip','trip-sipadan-blue-current-week','new')",
      [inquiry, actor + '-other']
    )
    const before = await Promise.all(['users', 'customers'].map(count))
    for (role of ['', 'customer']) {
      await assert.rejects(save(form(defaults)), /Forbidden/)
      await assert.rejects(hold(form({})), /Forbidden/)
    }
    role = 'instructor'
    assert.equal((await save(form({ ...defaults, sourceInquiryId: actor + '-other' }))).field, 'sourceInquiryId')
    for (const phone of ['', '0123456789'])
      assert.equal((await save(form({ ...defaults, organiserPhone: phone }))).field, 'organiserPhone')
    const attendee = JSON.parse(defaults.participants)[0]
    for (const [address, field] of [['', 'participantEmail'], [attendee.email.toUpperCase(), 'duplicateEmail']])
      assert.equal((await save(form({ ...defaults, participants: JSON.stringify([attendee, { ...attendee, email: address }]) }))).field, field)
    const [first, retry] = await Promise.all([save(form(defaults)), save(form(defaults))])
    assert.equal(first.status, 'saved')
    assert.deepEqual(retry, first)
    assert.equal((await save(form({ ...defaults, organiserName: 'Changed' }))).field, 'mutationKey')
    const converted = await save(form({ ...defaults, mutationKey: randomUUID() }))
    assert.equal(converted.status, 'converted')
    assert.equal(converted.partyId, first.partyId)
    assert.deepEqual(await Promise.all(['users', 'customers'].map(count)), before)
    const getActivity = async () => (await pool.query('select * from tioman_activities where id=$1', [first.activityId])).rows[0]
    const initial = await getActivity()
    assert.deepEqual(initial.course_tiers_minor, { 1: 180000, 2: 170000, 3: 140000, 4: 140000 })
    assert.equal(
      (await pool.query('select deposit_minor from tioman_participants where party_id=$1', [first.partyId])).rows[0]
        .deposit_minor,
      85001
    )
    assert.equal((await save(form(direct))).status, 'conflict')
    const join = {
      ...direct,
      mutationKey: randomUUID(),
      mode: 'join',
      shopHoldGranted: '',
      activityId: first.activityId,
      expectedVersion: '1',
      kind: 'fun_dive',
      capacity: '100',
      instructorId: 'invalid',
      startDay: '2098-09-02',
      shop: 'Invalid overwrite',
    }
    assert.equal((await save(form(join))).field, 'extraSpace')
    join.extraSpace = 'on'
    assert.equal((await save(form(join))).field, 'privateConsent')
    join.privateConsent = 'on'
    assert.equal((await save(form(join))).field, 'price')
    assert.equal((await save(form({ ...join, participants: JSON.stringify([{ ...attendee, email: attendee.email.toUpperCase(), price: '1700' }]) }))).field, 'duplicateEmail')
    join.participants = JSON.stringify([{name:'Second diver',email:'second@example.com',price:'1700'}])
    const [joined, loser] = await Promise.all([save(form(join)), save(form({ ...join, mutationKey: randomUUID() }))])
    const winner = [joined, loser].find((r) => r.status === 'saved')
    assert.equal([joined, loser].filter((r) => r.status === 'stale').length, 1)
    assert.equal(winner.activityId, first.activityId)
    assert.deepEqual({ ...(await getActivity()), version: 1 }, initial)
    assert.equal((await save(form({ ...join, expectedVersion: 2, mutationKey: randomUUID() }))).field, 'capacity')
    const edit = {
      mode: 'reschedule',
      activityId: first.activityId,
      partyId: first.partyId,
      mutationKey: randomUUID(),
      expectedVersion: 1,
      instructorId: 'new',
      delegateName: actor,
      shop: 'Second shop',
      startDay: '2097-06-15',
      endDay: '2097-06-16',
    }
    assert.equal((await save(form(edit))).status, 'stale')
    edit.expectedVersion = 2
    assert.equal((await save(form(edit))).field, 'instructorConfirmed')
    assert.equal((await pool.query('select id from tioman_instructors where name=$1', [actor])).rowCount, 0)
    assert.equal((await save(form({ ...edit, instructorConfirmed: 'on', shopConfirmed: 'on', capacity: 1 }))).field, 'capacity')
    edit.capacity = 3
    const moved = await save(form({ ...edit, instructorConfirmed: 'on', shopConfirmed: 'on' }))
    assert.equal(moved.status, 'saved')
    assert.deepEqual(await save(form({ ...edit, instructorConfirmed: 'on', shopConfirmed: 'on' })), moved)
    assert.notEqual((await getActivity()).instructor_id, IRIS_INSTRUCTOR_ID)
    assert.equal(
      (
        await hold(
          form({
            mutationKey: randomUUID(),
            partyId: winner.partyId,
            expectedActivityVersion: 3,
            expectedVersion: 1,
            action: 'extend',
            deadline: '2097-06-03',
            shopHoldConfirmed: 'on',
          })
        )
      ).status,
      'stale'
    )
    const third = await save(form({ ...join, mutationKey: randomUUID(), expectedVersion: 3,
      participants: JSON.stringify([{name:'Third diver',email:'third@example.com',price:'1400'}]) }))
    assert.equal(third.status, 'saved')
    assert.equal(third.activityId, first.activityId)
    assert.equal((await getActivity()).capacity, 3)
    assert.equal(
      (await pool.query('select price_minor from tioman_participants where party_id=$1', [first.partyId])).rows[0].price_minor,
      170001
    )
    const wa = await save(
      form({
        ...direct,
        kind: 'fun_dive',
        tiers: '',
        participants: JSON.stringify([{ name: 'WA diver', email: 'wa@example.com', price: '200', deposit: '60' }]),
      })
    )
    assert.equal(wa.status, 'saved')
    assert.notEqual(wa.activityId, first.activityId)
    const quoted = await save(
      form({
        ...direct,
        mutationKey: randomUUID(),
        kind: 'fun_dive',
        tiers: '',
        startDay: '2097-06-20',
        endDay: '2097-06-20',
        shopHoldGranted: '',
      })
    )
    assert.equal(quoted.status, 'saved')
    const firstHold = {
      mutationKey: randomUUID(),
      action: 'extend',
      expectedActivityVersion: 1,
      expectedVersion: 1,
      partyId: quoted.partyId,
      deadline: direct.deadline,
      shopHoldConfirmed: 'on',
    }
    const schedule = {
      ...edit, mutationKey: randomUUID(), activityId: quoted.activityId, partyId: quoted.partyId,
      expectedVersion: quoted.version, instructorId: IRIS_INSTRUCTOR_ID, instructorConfirmed: 'on', shopConfirmed: 'on',
      startDay: '2097-06-21', endDay: '2097-06-21',
    }
    const granted = await hold(form(firstHold))
    assert.equal(granted.status, 'saved')
    assert.deepEqual(await hold(form(firstHold)), granted)
    assert.deepEqual(await save(form(schedule)), { status: 'stale' })
    const holdState = async () => (await pool.query(
      'select p.hold_status,p.hold_deadline::text,p.version as party_version,a.version as activity_version,a.start_day::text ' +
      'from tioman_parties p join tioman_activities a on a.id=p.activity_id where p.id=$1', [quoted.partyId]
    )).rows[0]
    assert.deepEqual(await holdState(), {
      hold_status: 'held', hold_deadline: direct.deadline, party_version: granted.version,
      activity_version: 2, start_day: '2097-06-20',
    })
    const scheduleWrites = async () => (await pool.query(
      'select (select count(*)::int from tioman_mutations where key=$1) as mutations, ' +
      " (select count(*)::int from audit_log where entity_id=$2 and action='tioman_rescheduled') as audits",
      [schedule.mutationKey, quoted.activityId]
    )).rows[0]
    assert.deepEqual(await scheduleWrites(), { mutations: 0, audits: 0 })
    const fresh = { ...schedule, expectedVersion: 2 }
    const rescheduled = await save(form(fresh))
    assert.equal(rescheduled.status, 'saved')
    assert.deepEqual(await save(form(fresh)), rescheduled)
    assert.deepEqual(await scheduleWrites(), { mutations: 1, audits: 1 })
    assert.deepEqual(await holdState(), {
      hold_status: 'quoted', hold_deadline: null, party_version: granted.version + 1,
      activity_version: 3, start_day: fresh.startDay,
    })
    const extend = {
      mutationKey: randomUUID(),
      partyId: first.partyId,
      expectedActivityVersion: 4,
      expectedVersion: 2,
      action: 'extend',
      deadline: '2097-06-03',
      shopHoldConfirmed: 'on',
    }
    assert.equal((await hold(form({ ...extend, expectedActivityVersion: 3 }))).status, 'stale')
    const extended = await hold(form(extend))
    assert.equal(extended.status, 'saved')
    assert.deepEqual(await hold(form(extend)), extended)
    assert.equal((await hold(form({ ...extend, mutationKey: randomUUID(), action: 'release' }))).status, 'stale')
    assert.equal(
      (await hold(form({ ...extend, mutationKey: randomUUID(), expectedActivityVersion: 5, expectedVersion: 3, action: 'release' }))).status,
      'saved'
    )
    assert.equal(extended.version, 3)
    assert.equal((await getActivity()).version, 6)
    const states = await pool.query('select id,hold_status from tioman_parties where activity_id=$1', [first.activityId])
    assert.deepEqual(Object.fromEntries(states.rows.map((row) => [row.id, row.hold_status])), {
      [first.partyId]: 'released',
      [winner.partyId]: 'quoted',
      [third.partyId]: 'quoted',
    })
    assert.equal((await pool.query('select * from audit_log where actor_user_id=$1', [actor])).rowCount, 10)
    assert.equal((await pool.query('select status from inquiries where id=$1', [inquiry])).rows[0].status, 'handled')
  } finally {
    const conn = await pool.connect()
    try {
      await conn.query('begin')
      for (const table of ['tioman_mutations', 'tioman_participants', 'tioman_parties']) {
        await conn.query(
          'delete from ' + table + ' where activity_id in (select id from tioman_activities where instructor_confirmed_by=$1)',
          [actor]
        )
      }
      await conn.query('delete from tioman_activities where instructor_confirmed_by=$1', [actor])
      await conn.query('delete from audit_log where actor_user_id=$1', [actor])
      await conn.query('delete from inquiries where id in ($1,$2)', [inquiry, actor + '-other'])
      await conn.query('delete from tioman_instructors where name=$1', [actor])
      await conn.query('delete from users where id=$1', [actor])
      await conn.query('commit')
    } finally {
      conn.release()
      await pool.end()
    }
  }
})
