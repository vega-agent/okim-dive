const {test} = require('node:test')
const assert = require('node:assert/strict')
const {randomUUID} = require('node:crypto')
const {drizzle} = require('drizzle-orm/neon-serverless')
const {eq} = require('drizzle-orm')
const {openTiomanLocal} = require('../support/tioman-local.cjs')
const schema = require('../../src/db/schema.ts')
const {buildTripStages} = require('../../src/lib/trip-display.ts')
const {reserveTripBooking,offerFingerprint} = require('../../src/lib/booking-reservation.ts')

function inject(name, exports) {
  const id = require.resolve(name)
  assert.equal(require.cache[id],undefined)
  require.cache[id] = {id,filename:id,loaded:true,exports}
}

test('sales mode guards direct booking, sign-in, launch, duplicate and live site edits',async () => {
  const pool = await openTiomanLocal()
  const db = drizzle(pool,{schema})
  const actor = 'public-sales-'+randomUUID()
  console.log('Rollback sales fixture prefix', actor)
  const stop = Error('roll back sales fixtures')
  let unavailable = false
  const signIns = []
  const returnCookies = []
  const configuredUrl = process.env.AUTH_URL
  process.env.AUTH_URL = 'https://127.0.0.1'
  try {
    await assert.rejects(db.transaction(async tx=>{
      inject('@/db',{db:tx,transactionDb:tx})
      inject('@/auth',{auth:async()=>({user:{id:actor,customerId:actor,role:'instructor'}}),maySignIn:async()=>{if(unavailable) throw Error('Synthetic private detail'); return true},signIn:async(provider,options)=>{signIns.push({provider,options});return 'http://127.0.0.1/api/auth/verify-request'}})
      inject('next/cache',{revalidatePath(){}})
      inject('next/headers',{cookies:async()=>({set:(name,value,options)=>returnCookies.push({name,value,options})})})
      const {requestMagicLink} = require('../../src/lib/booking-actions.ts')
      const {setLaunchState,duplicateTrip,updateTripSettings,updateTripContent,cancelTrip} = require('../../src/lib/trip-actions.ts')
      const form = obj=>Object.entries(obj).reduce((f,[k,v])=>(f.set(k,v),f),new FormData())
      const edit = async (tripId, fields) => {
        const [row] = await tx.select({ revision: schema.trips.updatedAt }).from(schema.trips).where(eq(schema.trips.id, tripId))
        return form({ tripId, expectedUpdatedAt: row.revision.toISOString(), ...fields })
      }
      await tx.insert(schema.users).values({id:actor,email:actor+'@example.com'})
      await tx.insert(schema.customers).values({id:actor,userId:actor,email:actor+'@example.com',name:actor})
      for (const kind of ['terms','refund','privacy']) await tx.insert(schema.policyVersions).values({id:actor+kind,kind,version:999,bodyEn:'Fixture',bodyZh:'测试'})
      for (const [scenario,salesMode,site] of [
        ['history','historical_demo',''],['listing','on_demand',''],['alias','scheduled','刁曼岛'],['ordinary','scheduled','Sipadan'],
      ]) {
        const id = actor+scenario
        const [trip] = await tx.insert(schema.trips).values({id,slug:id,salesMode,diveSiteZh:site,titleEn:scenario,titleZh:scenario,
          status:'open',published:true,depositValue:'360',priceAmount:'1200',capacity:8,currency:'USD',
          travelStart:new Date('2098-06-12T00:00:00Z'),travelEnd:new Date('2098-06-14T00:00:00Z'),balanceDueDate:'2098-06-04'}).returning()
        const [deposit] = await tx.insert(schema.tripDeposits).values({id:id+'-D',tripId:id,sort:0,amount:'360',dueDate:'2098-06-01',dueDays:11}).returning()
        const request = {slug:id,userId:actor,customerId:actor,operationKey:randomUUID(),
          acceptedOffer:offerFingerprint(trip,buildTripStages(trip,[deposit])),refundVersionId:actor+'refund',termsVersionId:actor+'terms',name:actor,equipment:{},
          privacyVersionId:actor+'privacy',privacyAccepted:true,declarations:{medical:true,locale:'en',dob:'2000-02-29',emergencyPhone:'12345678'}}
        if (scenario==='ordinary') {
          assert.equal((await reserveTripBooking(tx,{...request,declarations:{...request.declarations,medical:false}})).status,'invalid')
          await tx.update(schema.trips).set({reqInsurance:true}).where(eq(schema.trips.id,id))
          assert.equal((await reserveTripBooking(tx,request)).status,'offer_changed')
          const currentOffer = offerFingerprint({...trip,reqInsurance:true},buildTripStages(trip,[deposit]))
          assert.equal((await reserveTripBooking(tx,{...request,acceptedOffer:currentOffer})).status,'invalid')
          await tx.update(schema.trips).set({reqInsurance:false}).where(eq(schema.trips.id,id))
        }
        const result = await reserveTripBooking(tx,request)
        if (scenario==='ordinary') {
          assert.equal(result.status,'created')
          assert.equal(result.currency,'USD')
          assert.deepEqual(await requestMagicLink(actor+'@example.com',id),{status:'sent'})
          assert.deepEqual(signIns,[{provider:'resend',options:{email:actor+'@example.com',redirectTo:'/book/'+id,redirect:false}}])
          assert.equal(returnCookies.length,1)
          const cookie=returnCookies[0]
          assert.equal(cookie.name==='__Secure-authjs.callback-url' && cookie.value==='https://127.0.0.1/book/'+id,true)
          assert.deepEqual(cookie.options,{httpOnly:true,sameSite:'lax',secure:true,path:'/'})
          unavailable=true
          const errors=[]
          const log=console.error
          try {
            console.error=(...args)=>errors.push(args)
            assert.deepEqual(await requestMagicLink(actor+'@example.com',id),{status:'sent'})
            assert.equal(errors.length,1)
            assert.equal(errors[0].length===1 && !String(errors[0][0]).includes('Synthetic private detail') && !String(errors[0][0]).includes(actor),true)
            assert.equal(returnCookies.length,2)
            assert.equal(signIns.length,1)
          } finally { console.error=log; unavailable=false }
          // The old URL may already be shared. Do not let a live save turn it into a scheduled Tioman trip.
          const change=await updateTripSettings(await edit(id,{diveSiteEn:'Tioman',priceAmount:'1200',currency:'USD'}))
          assert.equal(change.status,'tioman_enquiry')
          continue
        }
        assert.equal(result.status,'trip_unavailable',scenario)
        assert.deepEqual(await requestMagicLink(actor+'@example.com',id,'Synthetic guest'),{status:'error'})
        assert.equal(signIns.length,0)
        assert.equal((await tx.select().from(schema.signupNames).where(eq(schema.signupNames.email,actor+'@example.com'))).length,0)
        assert.equal((await setLaunchState(await edit(id,{state:'open'}))).status,'tioman_enquiry')
        if (salesMode === 'on_demand') {
          await tx.update(schema.trips).set({travelStart:null,travelEnd:null,travelDatesEn:'On request',costDisplayEn:'From RM 55',travelDatesZh:'按需安排',costDisplayZh:'RM 55 起'}).where(eq(schema.trips.id,id))
          await tx.delete(schema.tripDeposits).where(eq(schema.tripDeposits.tripId,id))
          const display = () => tx.select({en:schema.trips.travelDatesEn,zh:schema.trips.travelDatesZh,cost:schema.trips.costDisplayEn,costZh:schema.trips.costDisplayZh}).from(schema.trips).where(eq(schema.trips.id,id))
          const before = await display()
          assert.equal(await updateTripContent(await edit(id,{locale:'en',summary:'Updated enquiry description'})),undefined)
          assert.deepEqual(await display(),before)
          assert.equal(await updateTripSettings(await edit(id,{titleEn:'Updated listing',titleZh:'',priceAmount:'1200'})),undefined)
          assert.deepEqual(await display(),before)
          const [updated] = await tx.select().from(schema.trips).where(eq(schema.trips.id,id))
          assert.equal(updated.summaryEn, 'Updated enquiry description')
          assert.equal(updated.titleEn, 'Updated listing')
          assert.equal(updated.titleZh, trip.titleZh)
          await assert.rejects(cancelTrip(form({tripId:id,reason:'Fixture',confirm:'on',expectedBookings:''})),/on demand/i)
        }
        if (salesMode !== 'scheduled') {
          for (const state of ['closed','draft']) assert.equal((await setLaunchState(await edit(id,{state})))?.status,'tioman_enquiry')
          const [unchanged]=await tx.select().from(schema.trips).where(eq(schema.trips.id,id))
          assert.equal(unchanged.status,'open')
          assert.equal(unchanged.published,true)
        }
        if (scenario==='history') {
          await assert.rejects(duplicateTrip(form({tripId:id})),/NEXT_REDIRECT/)
          const [copy]=await tx.select().from(schema.trips).where(eq(schema.trips.slug,id+'-copy'))
          assert.equal(copy.salesMode,'historical_demo')
          assert.equal(copy.published,false)
          assert.equal((await setLaunchState(await edit(copy.id,{state:'open'}))).status,'tioman_enquiry')
        }
      }
      throw stop
    }),err=>err===stop)
  } finally {
    if(configuredUrl===undefined) delete process.env.AUTH_URL
    else process.env.AUTH_URL=configuredUrl
    await pool.end()
  }
})
