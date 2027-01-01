import { acceptBookingPolicy, acceptBookingPrivacy } from '../support/accept-booking-policy.mjs'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'

for (const locale of ['en','zh']) for (const width of [390,1280]) {
  test('public enquiries '+locale+' '+width, async ({page}, info) => {
    const {openTiomanBrowserDb} = await import('../support/tioman-browser.mjs')
    const pool = await openTiomanBrowserDb()
    const email = 'tioman-public-'+randomUUID()+'@example.com'
    let insertedListing = false
    try {
      await pool.query(`insert into trips(id,slug,sales_mode,title_en,title_zh,price_amount,deposit_value,status,published,inquiry_label_en)
        values ('TRP-001','tioman-on-request','on_demand','Tioman Island Diving','刁曼岛潜水',0,0,'full',true,'Plan a Tioman dive')`)
      insertedListing = true
      await page.setViewportSize({width,height:844})
      await page.goto('/')
      if (locale==='zh') await page.locator('[data-lang-toggle]').click()
      await expect(page.locator('.pilot-tioman')).toHaveCount(0)
      await page.locator('.pilot-path[href="/trips"]').click()
      await expect(page.locator('[data-trip-id="tioman-on-request"]')).toBeVisible()
      await page.goto('/courses')
      if (locale==='en') expect(await page.locator('main').innerText()).not.toMatch(/[\u3400-\u9fff]/)
      else await expect(page.locator('.course-card a').first()).toContainText(/[\u3400-\u9fff]/)
      const refresher = page.locator('.course-card').nth(2)
      await refresher.locator('summary').click()
      await expect(refresher).toContainText(locale === 'en' ? 'Dive equipment rental costs extra' : '潜水装备租赁需另付费')
      await expect(page.locator('.course-pricing').first().locator('strong').first()).toHaveText(locale === 'en' ? 'From RM 1,400' : 'RM 1,400 起')
      const choices = ['course-open-water','course-advanced-open-water','course-scuba-refresher','course-other']
      for (let index=0; index<choices.length; index++) {
        const choice = choices[index]
        if (index) await page.goto('/courses')
        const link = page.locator('.course-card a.btn,.courses-inquiry-panel a.btn').nth(index)
        await link.focus()
        await page.keyboard.press('Enter')
        await expect(page.locator('#interest')).toHaveValue(choice)
      }
      await page.goto('/trips')
      if (locale==='en') expect(await page.locator('.trips-grid').innerText()).not.toMatch(/[\u3400-\u9fff]/)
      await expect(page.locator('.trip-card .trip-badge')).toHaveText(locale==='en'?'On request':'按需安排')
      await page.locator('[data-trip-id="tioman-on-request"]').click()
      const dialog = page.locator('.trip-dialog[open]')
      const enquire = dialog.locator('.trip-dialog-footer a')
      await enquire.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('#interest')).toHaveValue('trip-tioman-island')
      await page.goto('/book/tioman-on-request')
      await expect(page.locator('#interest')).toHaveValue('trip-tioman-island')
      await expect(page.locator('#booking-email')).toHaveCount(0)
      await page.goto('/trips/tioman-on-request')
      await expect(page.locator('.trip-badge')).toHaveText(locale==='en'?'On request':'按需安排')
      await page.locator('.trip-dialog-footer a').click()
      await expect(page.locator('#interest')).toHaveValue('trip-tioman-island')
      await page.locator('#interest').focus()
      await expect(page.locator('#interest')).toBeFocused()
      const content = page.locator('.contact-form')
      if (locale==='en') expect(await content.innerText()).not.toMatch(/[\u3400-\u9fff]/)
      else await expect(page.locator('label[for=interest]')).toContainText(/[\u3400-\u9fff]/)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
      await page.locator('.form-group').filter({has:page.locator('#interest')}).screenshot({path:info.outputPath('enquiry-choice.png')})
      await page.goto('/contact?interest=bogus')
      await expect(page.locator('#interest')).toHaveValue('')
      await page.goto('/contact')
      await expect(page.locator('#interest')).toHaveValue('')
      await page.locator('#name').fill('Guest diver')
      await page.locator('#email').fill(email)
      await page.locator('#interest').selectOption('general-question')
      await page.locator('#message').fill('Is there a suitable course?')
      const tripsLink = page.locator(width === 390 ? '.mobile-nav a[href="/trips"]' : '.nav-menu a[href="/trips"]')
      await page.locator('[name=consent]').check()
      await tripsLink.click()
      await page.waitForURL('**/trips')
      // Following a separate enquiry link must not import the original draft.
      await page.locator('[data-trip-id="tioman-on-request"]').click()
      await page.locator('.trip-dialog-footer a').click()
      await expect(page.locator('#interest')).toHaveValue('trip-tioman-island')
      await expect(page.locator('#message')).toHaveValue('')
      await page.goBack()
      await page.waitForURL('**/trips')
      await page.goBack()
      await expect(page.locator('#message')).toHaveValue('Is there a suitable course?')
      await expect(page.locator('#name')).toHaveValue('Guest diver')
      await expect(page.locator('#email')).toHaveValue(email)
      await expect(page.locator('#interest')).toHaveValue('general-question')
      await expect(page.locator('[name=consent]')).not.toBeChecked()
      await page.locator('[name=consent]').check()
      await page.locator('.contact-form button[type=submit]').click()
      await expect(page.locator('.form-success')).toBeVisible()
      await tripsLink.click()
      await page.waitForURL('**/trips')
      await page.goBack()
      await expect(page.locator('#message')).toHaveValue('')
      await expect(page.locator('#email')).toHaveValue('')
      const row = (await pool.query('select interest_detail,locale from inquiries where email=$1',[email])).rows
      expect(row).toEqual([{interest_detail:'general-question',locale}])
    } finally {
      await pool.query('delete from inquiries where email=$1',[email])
      if (insertedListing) await pool.query("delete from trips where id='TRP-001' and slug='tioman-on-request' and title_en='Tioman Island Diving' and price_amount=0")
      await pool.end()
    }
  })
}

test('legacy checkout is closed, its receipt survives and an ordinary departure reserves a place', async ({page}) => {
  const {openTiomanBrowserDb,openTiomanSession} = await import('../support/tioman-browser.mjs')
  const pool = await openTiomanBrowserDb()
  const id = 'sipadan-departure-'+randomUUID()
  const retired = 'tioman-reef-weekend'
  let viewer: Awaited<ReturnType<typeof openTiomanSession>> | undefined
  let fixturesCreated = false
  const tx = await pool.connect()
  try {
    await tx.query('begin')
    await tx.query(`insert into trips(id,slug,title_en,title_zh,sales_mode,sample,published,status,price_amount,deposit_value,balance_due_date,travel_start,travel_end,capacity,currency)
      values ('TRP-004',$2,'Past Tioman sample','往期刁曼岛示例','historical_demo',true,true,'open',1200,360,current_date+20,current_date+40,current_date+43,4,'MYR'),
      ($1,$1,'Sipadan scheduled departure','西巴丹定期行程','scheduled',false,true,'open',1200,360,current_date+20,current_date+40,current_date+43,4,'SGD')`,[id,retired])
    await tx.query("insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,'TRP-004',0,360,current_date+10,30),($2,$3,0,360,current_date+10,30)",[id+'-old',id+'-new',id])
    for (const kind of ['refund','terms', 'privacy']) await tx.query('insert into policy_versions(id,kind,version,body_en,body_zh) values($1,$2,999,$3,$4)',[id+kind,kind,'Fixture policy','测试条款'])
    await tx.query('commit')
    fixturesCreated = true
    await page.goto('/trips')
    await expect(page.getByText('Past Tioman sample',{exact:true})).toHaveCount(0)
    expect((await page.goto('/trips/'+retired))?.status()).toBe(404)
    expect((await page.goto('/book/'+retired))?.status()).toBe(404)
    await page.goto('/trips/'+id)
    await page.getByRole('link',{name:'Book this trip'}).click()
    await expect(page.locator('#guest-email')).toBeVisible()
    await page.locator('.checkout-login summary').click()

    // The guest opened the form before Iris retired the offer.
    const guestEmail = id+'@example.com'
    await page.locator('#booking-email').fill(guestEmail)
    await tx.query("update trips set sales_mode='on_demand' where id=$1",[id])
    await page.locator('.checkout-login button[type=submit]').click()
    await expect(page.locator('.booking-card [role=alert]')).toBeVisible()
    expect((await tx.query('select email from signup_names where email=$1',[guestEmail])).rowCount).toBe(0)
    expect((await tx.query('select identifier from verification_tokens where identifier=$1',[guestEmail])).rowCount).toBe(0)
    await tx.query("update trips set sales_mode='scheduled' where id=$1",[id])

    viewer = await openTiomanSession(page,'diver')
    await tx.query(`insert into bookings(id,customer_id,product_id,currency,declarations,original_price_amount,departure_timezone,deposit_amount,balance_amount,payment_revision,status)
      values($1,$2,'TRP-004','MYR','{}',1200,'Asia/Kuala_Lumpur',360,840,1,'confirmed')`,[id,viewer.customerId])
    const receipt = {schemaVersion:1,bookingId:id,kind:'received',currency:'MYR',amountMinor:36000,grossReceivedMinor:36000,
      netReceivedMinor:36000,refundedMinor:0,outstandingMinor:84000,paidOn:'2026-11-15',recordedAt:'2026-11-15T00:00:00Z',
      allocations:[{kind:'deposit',position:1,amountMinor:36000}]}
    await tx.query("insert into payments(id,booking_id,kind,amount,currency,verified_at,receipt_no,receipt_snapshot) values($1,$1,'deposit',360,'MYR',now(),'RCT-HISTORICAL',$2)",[id,JSON.stringify(receipt)])
    await tx.query("insert into booking_stages(id,booking_id,kind,position,amount,due_date) values ($1,$3,'deposit',1,360,'2026-11-15'),($2,$3,'final',3,840,'2026-12-01')",[id+'-D',id+'-F',id])
    await tx.query("insert into payment_allocations(payment_id,stage_id,amount) values ($1,$2,360)",[id,id+'-D'])
    await page.goto('/receipt/'+id)
    await expect(page.getByRole('heading',{name:'Receipt RCT-HISTORICAL'})).toBeVisible()
    await expect(page.getByText('MYR 840.00',{exact:true})).toBeVisible()
    await page.goto('/book/'+id)
    await page.locator('[name=cert_agency]').selectOption('PADI')
    await page.locator('[name=cert_level]').selectOption('Open Water')
    await page.getByRole('radio',{name:'Bring all',exact:true}).click()
    await page.locator('#b-dives').fill('30')
    await page.locator('#b-emergency-name').fill('Emergency contact')
    await page.locator('#b-emergency-phone').fill('12345678')
    await page.locator('#b-dob').fill('1990-01-01')
    await page.locator('.nav-menu a[href="/trips"]').click()
    await page.waitForURL('**/trips')
    await page.goBack()
    await expect(page.locator('#b-emergency-name')).toHaveValue('Emergency contact')
    await expect(page.locator('#b-dives')).toHaveValue('30')
    await expect(page.locator('[name=insurance]')).toHaveCount(0)
    await page.locator('[name=medical]').check()
    await acceptBookingPolicy(page)
    await acceptBookingPrivacy(page)
    await page.locator('[name=accept_deposits]').check()
    // A fully valid booking form can outlive its offer. Recheck inside the reservation transaction.
    await tx.query("update trips set sales_mode='historical_demo' where id=$1",[id])
    const reserve = page.locator('.booking-card button[type=submit]')
    await reserve.click()
    await expect(page.locator('.booking-card [role=alert]')).toHaveText('This trip is not open for booking right now.')
    expect((await tx.query('select id from bookings where product_id=$1',[id])).rowCount).toBe(0)
    await tx.query("update trips set sales_mode='scheduled' where id=$1",[id])
    await reserve.click()
    const myOkim = page.getByRole('link',{name:'View My Okim',exact:true})
    await expect(myOkim).toBeVisible()
    const booked = (await tx.query('select id,currency,original_price_amount from bookings where product_id=$1 and customer_id=$2',[id,viewer.customerId])).rows
    expect(booked).toHaveLength(1)
    expect(booked[0]).toMatchObject({currency:'SGD',original_price_amount:'1200.00'})
    await myOkim.click()
    await expect(page.locator('#my-panel-upcoming')).toContainText(booked[0].id)
    const memberBooking = page.locator('.my-booking-group').filter({hasText:booked[0].id})
    await expect(memberBooking.getByText('Contact Okim Dive for the receiving account details before transferring.',{exact:true})).toBeVisible()
  } finally {
    await tx.query('rollback')
    try {
      if (fixturesCreated) {
        await tx.query('begin')
        const ids = [id,'TRP-004']
        await tx.query('delete from verification_tokens where identifier=$1',[id+'@example.com'])
        await tx.query('delete from signup_names where email=$1',[id+'@example.com'])
        if (viewer) {
          await tx.query('delete from audit_log where actor_user_id=$1',[viewer.userId])
          await tx.query('delete from payment_allocations where payment_id=$1',[id])
          for (const table of ['payments','booking_stages','invoices']) await tx.query('delete from '+table+' where booking_id in (select id from bookings where customer_id=$1)',[viewer.customerId])
          await tx.query('delete from bookings where customer_id=$1',[viewer.customerId])
        }
        await tx.query('delete from trip_deposits where trip_id=any($1)',[ids])
        await tx.query('delete from trips where id=any($1)',[ids])
        await tx.query('delete from policy_versions where id=any($1)',[[id+'terms',id+'refund',id+'privacy']])
        await tx.query('commit')
      }
    } finally { tx.release();await pool.end();await viewer?.cleanup() }
  }
})
