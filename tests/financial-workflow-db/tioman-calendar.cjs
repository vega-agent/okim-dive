const assert = require('node:assert/strict')
const { test, before, after } = require('node:test')
const { randomUUID } = require('node:crypto')
const { AsyncLocalStorage } = require('node:async_hooks')
const { drizzle } = require('drizzle-orm/neon-serverless')
const { eq, sql } = require('drizzle-orm')
const { openTiomanLocal } = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')
const { IRIS_INSTRUCTOR_ID: iris } = require('../../src/lib/tioman-bookings.ts')
const prefix = 'calendar-' + randomUUID()
const actor = prefix + '-actor'
const delegate = prefix + '-delegate'
const scoped = new AsyncLocalStorage()
let pool, db, actions

function inject(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id], undefined)
  require.cache[id] = { id, filename:id, loaded:true, exports }
}
before(async () => {
  pool = await openTiomanLocal()
  console.log('Calendar fixture prefix', prefix)
  db = drizzle(pool, {schema})
  inject('@/db', {db, transactionDb: { transaction: cb => (scoped.getStore() || db).transaction(cb) }})
  inject('@/auth', {auth: async () => ({user:{id:actor, role:'instructor'}})})
  inject('next/cache', {revalidatePath() {}})
  actions = require('../../src/lib/trip-actions.ts')
  await db.insert(schema.users).values({id:actor, email:actor+'@example.com'})
  await db.insert(schema.tiomanInstructors).values({id:delegate, name:'Calendar delegate'})
})
after(async () => {
  if (!db) return
  try {
    await db.transaction(async tx => {
      for (const table of ['audit_log','tioman_participants','tioman_parties','tioman_activities','trip_deposits','trips','tioman_instructors','users']) {
        const key = table === 'audit_log' ? 'actor_user_id' : 'id'
        await tx.execute(sql`delete from ${sql.identifier(table)} where ${sql.identifier(key)} like ${prefix+'%'}`)
      }
    })
  } finally { await pool.end() }
})

const form = data => Object.entries(data).reduce((f,[key,value]) => { f.set(key,value); return f }, new FormData())
const day = (month, n) => '2095-' + String(month).padStart(2,'0') + '-' + String(n).padStart(2,'0')
const revision = async tripId => (await getTrip(tripId)).updatedAt.toISOString()
const launch = async (tripId, state='open', more={}) =>
  actions.setLaunchState(form({tripId,state,expectedUpdatedAt:await revision(tripId),...more}))

async function seedTrip(label, month, extra = {}) {
  const id = prefix + '-' + label
  const facts = {id,slug:id,priceAmount:'300',depositValue:'150',balanceDueDate:day(month,4),
    travelStart:new Date(day(month,10)+'T00:00:00Z'),travelEnd:new Date(day(month,14)+'T00:00:00Z'),...extra}
  for (const lang of ['En','Zh']) {
    for (const field of ['title','location','summary']) facts[field+lang] = 'Calendar fixture'
    for (const field of ['highlights','itinerary','included']) facts[field+lang] = ['Calendar fixture']
  }
  await db.insert(schema.trips).values(facts)
  await db.insert(schema.tripDeposits).values({id:id+'-d', tripId:id,sort:0,amount:'150',dueDate:day(month,2),dueDays:8})
  return id
}

async function addParty(tx, id, activityId, values={}) {
  await tx.insert(schema.tiomanParties).values({id,activityId,organiserName:'Diver',organiserEmail:'calendar@example.com',intakeChannel:'walk_in',...values})
}
async function addActivity(tx, id, assignment, confirmations, party={}) {
  const {startDay,endDay,instructorId,shop} = assignment
  await tx.insert(schema.tiomanActivities).values({id,kind:'open_water',capacity:4,startDay,endDay,instructorId,shop,...confirmations})
  await addParty(tx,id,id,party)
}
const assigned = (startDay,endDay,instructorId=iris) => ({startDay,endDay,instructorId,shop:'Calendar shop',instructorConfirmed:true,shopConfirmed:true})
const getTrip = async id => (await db.select().from(schema.trips).where(eq(schema.trips.id,id)))[0]

test('real departure publication and date edit reject a held Tioman class before writing any fields', async () => {
  const id = await seedTrip('reverse',6)
  const activity = prefix + '-june'
  await addActivity(db,activity,assigned(day(6,8),day(6,11)),{}, {holdStatus:'held',shopHoldGranted:true,holdDeadline:day(6,1)})
  const initial = await getTrip(id)
  const blocked = await launch(id)
  assert.equal(blocked?.status,'conflict')
  assert.deepEqual(blocked.conflicts,[{kind:'activity',id:activity,startDay:day(6,8),endDay:day(6,11)}])
  assert.deepEqual(await getTrip(id), initial)
  const july = await seedTrip('edit',7,{status:'full',published:false})
  const original = await getTrip(july)
  const edit = form({tripId:july,expectedUpdatedAt:original.updatedAt.toISOString(),travelStart:day(6,11),travelEnd:day(6,14),priceAmount:'900',titleEn:'Losing edit'})
  assert.equal((await actions.updateTripSettings(edit)).status,'conflict')
  assert.deepEqual(await getTrip(july),original)
})

test('inclusive local travel dates, sales closure, delegates and terminal states', async () => {
  const {checkInstructorDates} = require('../../src/lib/instructor-availability.ts')
  const id = await seedTrip('tz',8,{travelStart:new Date(day(8,9)+'T18:00:00Z'),travelEnd:new Date(day(8,13)+'T20:00:00Z')})
  const dates = (start,end,who=iris,skip) => db.transaction(tx=>checkInstructorDates(tx,{instructorId:who,startDay:day(8,start),endDay:day(8,end),excludeTripId:skip}))
  assert.deepEqual(await dates(8,11),[])
  const rev = (await getTrip(id)).updatedAt.toISOString()
  await launch(id)
  assert.equal((await launch(id,'draft',{expectedUpdatedAt:rev})).status,'stale')
  await launch(id,'closed')
  const expected = [{kind:'trip',id,startDay:day(8,10),endDay:day(8,14)}]
  assert.deepEqual(await dates(8,11),expected)
  assert.deepEqual(await dates(14,14),expected)
  assert.deepEqual(await dates(15,15),[])
  assert.deepEqual(await dates(9,9),[])
  assert.deepEqual(await dates(10,10,delegate),[])
  assert.deepEqual(await dates(10,10,iris,id),[])
  for (const status of ['full','departed']) {
    await db.update(schema.trips).set({status}).where(eq(schema.trips.id,id))
    assert.deepEqual(await dates(10,10),expected)
  }
  const cancelled = await actions.cancelTrip(form({tripId:id,confirm:'on',reason:'Fixture cancellation',expectedBookings:'[]'}))
  assert.equal(cancelled.status,'saved')
  assert.deepEqual(await dates(10,10),[])
  for (const status of ['on_request','completed']) {
    await db.update(schema.trips).set({status}).where(eq(schema.trips.id,id))
    assert.deepEqual(await dates(10,10),[])
  }
})

test('separate physical transactions serialize a competing real launch; the untouched draft can launch after reassignment', async () => {
  const {confirmTiomanAssignment} = require('../../src/lib/tioman-bookings.ts')
  const {lockInstructorCalendar} = require('../../src/lib/instructor-availability.ts')
  const id = await seedTrip('race',9)
  const before = await getTrip(id)
  const activity = prefix + '-race-class'
  const facts = assigned(day(9,13),day(9,14))
  const [a,b] = await Promise.all([pool.connect(),pool.connect()])
  try {
    const firstPid = (await a.query('select pg_backend_pid() as pid')).rows[0].pid
    const secondPid = (await b.query('select pg_backend_pid() as pid')).rows[0].pid
    assert.notEqual(firstPid,secondPid)
    let publication
    await drizzle(a,{schema}).transaction(async tx => {
      await lockInstructorCalendar(tx)
      publication = scoped.run(drizzle(b,{schema}), ()=>launch(id))
      // Observe the live PostgreSQL wait on a third connection before allowing A to commit.
      const until = Date.now() + 2500
      let blocked = false
      while (!blocked && Date.now() < until) {
        blocked = (await pool.query('select $1 = any(pg_blocking_pids($2)) as blocked',[firstPid,secondPid])).rows[0].blocked
        if (!blocked) await new Promise(resolve=>setTimeout(resolve,10))
      }
      assert.ok(blocked,'The trip launch must wait on the activity transaction')
      const result = await confirmTiomanAssignment(tx,facts,actor)
      assert.equal(result.status,'ready')
      await addActivity(tx,activity,facts,result.confirmations)
    })
    assert.equal((await publication).status,'conflict')
    assert.deepEqual(await getTrip(id),before)
    await db.transaction(async tx => {
      const result = await confirmTiomanAssignment(tx,{...facts,instructorId:delegate,excludeActivityId:activity},actor)
      assert.equal(result.status,'ready')
      await tx.update(schema.tiomanActivities).set({instructorId:delegate,...result.confirmations}).where(eq(schema.tiomanActivities.id,activity))
    })
    await launch(id)
    assert.equal((await getTrip(id)).published,true)
    const clash = await db.transaction(tx=>confirmTiomanAssignment(tx,{...facts,instructorId:delegate},actor))
    assert.equal(clash.status,'conflict')
    assert.equal(clash.conflicts[0].id,activity)
  } finally { a.release(); b.release() }
})

test('shop and instructor confirmation, quote reconfirmation, overdue shared holds and explicit release', async () => {
  const {confirmTiomanAssignment,updateTiomanPartyHold,checkTiomanReceiptAvailability} = require('../../src/lib/tioman-bookings.ts')
  const {checkInstructorDates} = require('../../src/lib/instructor-availability.ts')
  const id = prefix+'-holds'
  const facts = assigned(day(10,5),day(10,7))
  for (const field of ['shopConfirmed','instructorConfirmed']) {
    assert.deepEqual(await db.transaction(tx=>confirmTiomanAssignment(tx,{...facts,[field]:false},actor)),{status:'invalid',field})
  }
  const lookup = () => db.transaction(tx=>checkInstructorDates(tx,facts))
  const change = (partyId,expectedVersion,action,more={}) => db.transaction(tx=>updateTiomanPartyHold(tx,{partyId,expectedVersion,action,...more},actor))
  const receipt = (partyId,flag) => db.transaction(tx=>checkTiomanReceiptAvailability(tx,partyId,flag))
  const second = id+'-second'
  await db.transaction(async tx=>{
    const result = await confirmTiomanAssignment(tx,facts,actor)
    assert.equal(result.status,'ready')
    assert.equal(result.confirmations.instructorConfirmedBy,actor)
    assert.equal(result.confirmations.shopConfirmedBy,actor)
    await addActivity(tx,id,facts,result.confirmations)
    await addParty(tx,second,id,{holdStatus:'held',shopHoldGranted:true,holdDeadline:'2000-01-05'})
  })
  assert.equal((await receipt(id,false)).status,'reconfirm')
  assert.equal((await receipt(second,false)).status,'reconfirm')
  assert.equal((await receipt(id,true)).status,'ready')
  assert.equal((await change(second,1,'extend',{deadline:day(10,4),shopHoldConfirmed:true})).status,'saved')
  assert.equal((await receipt(second,false)).status,'ready')
  assert.equal((await change(second,1,'release')).status,'stale')
  assert.equal((await change(id,1,'release')).status,'saved')
  assert.equal((await lookup()).length,1)
  assert.equal((await change(second,2,'release')).status,'saved')
  assert.deepEqual(await lookup(),[])
  assert.equal((await receipt(id,false)).status,'reconfirm')
  const trip = await seedTrip('late',10,{travelStart:new Date(day(10,6)+'T00:00:00Z')})
  await launch(trip)
  assert.equal((await receipt(id,true)).status,'conflict')
})

test('a reconfirmed released party needs enough remaining seats for every returning diver', async () => {
  const {confirmTiomanAssignment,checkTiomanReceiptAvailability,updateTiomanPartyHold} = require('../../src/lib/tioman-bookings.ts')
  const id = prefix+'-capacity'
  const held = id+'-held'
  const quoted = id+'-quoted'
  const facts = assigned(day(2,5),day(2,7))
  const receipt = (partyId,confirmed) => db.transaction(tx=>checkTiomanReceiptAvailability(tx,partyId,confirmed))
  await db.transaction(async tx => {
    const result = await confirmTiomanAssignment(tx,facts,actor)
    assert.equal(result.status,'ready')
    await addActivity(tx,id,facts,result.confirmations,{holdStatus:'released'})
    await addParty(tx,held,id,{holdStatus:'held',shopHoldGranted:true,holdDeadline:day(2,4)})
    await addParty(tx,quoted,id)
    await tx.insert(schema.tiomanParticipants).values([id,id,held,held,quoted].map((partyId,index)=>({
      id:id+'-diver-'+index,activityId:id,partyId,name:'Diver '+index,priceMinor:20000,depositMinor:10000,
    })))
  })
  assert.deepEqual(await receipt(id,false),{status:'reconfirm'})
  assert.deepEqual(await receipt(id,true),{status:'invalid',field:'capacity'})
  assert.deepEqual(await receipt(held,false),{status:'ready'})
  assert.deepEqual(await receipt(quoted,true),{status:'ready'})
  const released = await db.transaction(tx=>updateTiomanPartyHold(tx,{partyId:quoted,expectedVersion:1,action:'release'},actor))
  assert.equal(released.status,'saved')
  assert.deepEqual(await receipt(id,true),{status:'ready'})
  const [party] = await db.select().from(schema.tiomanParties).where(eq(schema.tiomanParties.id,id))
  assert.equal(party.holdStatus,'released')
})

test('catalog and review provenance exclude only the identified inventory', async () => {
  const {checkInstructorDates} = require('../../src/lib/instructor-availability.ts')
  const stop = Error('fixture rollback')
  await assert.rejects(db.transaction(async tx => {
    for (const id of ['TRP-001','TRP-004','TRP-REVIEW-'+prefix]) {
      await tx.insert(schema.trips).values({id,slug:prefix+id,salesMode:id.startsWith('TRP-REVIEW-') ? 'historical_demo' : 'scheduled',priceAmount:'300',depositValue:'150',
        titleEn:'Operational fixture',titleZh:'Operational fixture',status:'open',
        travelStart:new Date(day(11,2)+'T00:00:00Z'), travelEnd:new Date(day(11,3)+'T00:00:00Z')})
    }
    const lookup = async () => (await checkInstructorDates(tx,assigned(day(11,2),day(11,2)))).map(row=>row.id)
    assert.deepEqual(await lookup(),['TRP-001','TRP-004'])
    await tx.update(schema.trips).set({slug:'tioman-on-request',status:'on_request',salesMode:'on_demand'}).where(eq(schema.trips.id,'TRP-001'))
    await tx.update(schema.trips).set({slug:'tioman-reef-weekend',sample:true,salesMode:'historical_demo'}).where(eq(schema.trips.id,'TRP-004'))
    assert.deepEqual(await lookup(),[])
    throw stop
  }),err=>err===stop)
})

test('ordinary editor save preserves trip instants on unchanged departure-local dates', async () => {
  const originalStart = new Date(day(12,9)+'T18:00:00Z')
  const originalEnd = new Date(day(12,13)+'T20:00:00Z')
  const tripId = await seedTrip('civil-edit',12,{status:'open',travelStart:originalStart,travelEnd:originalEnd})
  await actions.updateTripSettings(form({tripId,expectedUpdatedAt:await revision(tripId),locationKey:'malaysia',titleEn:'Adjusted title',priceAmount:'300',
    travelStart:day(12,10),travelEnd:day(12,14)}))
  const changed = await getTrip(tripId)
  assert.equal(changed.titleEn,'Adjusted title')
  assert.equal(changed.travelDatesEn,'10–14 Dec 2095')
  assert.equal(changed.travelDatesZh,'2095年12月10–14日')
  assert.equal(changed.durationEn,'5 days / 4 nights')
  assert.equal(changed.durationZh,'5天4夜')
  assert.deepEqual(changed.travelStart,originalStart)
  assert.deepEqual(changed.travelEnd,originalEnd)
})

test('trip settings preview and save retain local travel facts until the location changes', async () => {
  const { tripLocationFacts, matchSite } = require('../../src/lib/locations.ts')
  const custom = {
    departureTimezone: 'Asia/Jayapura',
    airportEn: 'Group arrival terminal', airportZh: '团队抵达航站楼',
    jettyEn: 'Private charter pier', jettyZh: '包船码头',
  }
  const tripId = await seedTrip('location-facts', 3, {
    locationKey: 'indonesia', diveSiteEn: ' Raja Ampat ', diveSiteZh: ' 四王群岛 ', ...custom,
  })
  async function previewAndSave(country, en, zh, expected) {
    const before = await getTrip(tripId)
    assert.deepEqual(tripLocationFacts(before, country, en, zh), expected)
    const result = await actions.updateTripSettings(form({
      tripId, expectedUpdatedAt: before.updatedAt.toISOString(), locationKey: country, diveSiteEn: en, diveSiteZh: zh, titleEn: prefix + '-renamed',
      priceAmount: '300', travelStart: day(3,10), travelEnd: day(3,14),
    }))
    assert.equal(result, undefined)
    const saved = await getTrip(tripId)
    for (const [key, value] of Object.entries(expected)) assert.equal(saved[key], value, key)
  }
  function referenceFacts(name, departureTimezone) {
    const { airportEn, airportZh, jettyEn, jettyZh } = matchSite(name)
    return { departureTimezone, airportEn, airportZh, jettyEn, jettyZh }
  }
  await previewAndSave('indonesia', 'Raja Ampat', '四王群岛', custom)
  // Chinese can identify the site even when the English spelling is outside the reference list.
  await previewAndSave('indonesia', 'Local itinerary stop', '蓝梦岛', referenceFacts('蓝梦', custom.departureTimezone))
  await previewAndSave('thailand', 'Phuket', '普吉岛', referenceFacts('Phuket', 'Asia/Bangkok'))
  await previewAndSave('thailand', 'Unlisted reef', '未收录礁区', {
    departureTimezone: 'Asia/Bangkok', airportEn: null, airportZh: null, jettyEn: null, jettyZh: null,
  })
})

test('rescheduling either end can produce one departure-local day without reversing stored instants', async () => {
  const start = new Date(day(4,10)+'T06:00:00Z')
  const end = new Date(day(4,11)+'T18:00:00Z')
  for (const [edge, targetDay, retained] of [['end',day(4,10),start],['start',day(4,12),end]]) {
    const tripId = await seedTrip('one-day-'+edge,4,{travelStart:start,travelEnd:end})
    const result = await actions.updateTripSettings(form({tripId,expectedUpdatedAt:await revision(tripId),locationKey:'malaysia',priceAmount:'300',
      travelStart:targetDay,travelEnd:targetDay}))
    assert.equal(result,undefined)
    const saved = await getTrip(tripId)
    assert.deepEqual(saved.travelStart,retained)
    assert.deepEqual(saved.travelEnd,retained)
  }
})
