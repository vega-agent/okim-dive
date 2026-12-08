import { expect, test } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'

for (const locale of ['en', 'zh']) for (const width of [390, 1280]) {
  test(`overseas guest to individual points claim ${locale} ${width}`, async ({ page, browser }, info) => {
    const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
    const { verifyByCallback } = await import('../support/tioman-rewards-browser.mjs')
    const pool = await openTiomanBrowserDb()
    const id = 'overseas-' + randomUUID()
    const email = id + '@example.com'
    const transfer = { en: 'Fixture transfer directions', zh: '测试付款说明', sample: width === 390 }
    const irisPage = await browser.newPage({baseURL:process.env.TIOMAN_BASE_URL})
    const iris = await openTiomanSession(irisPage)
    const tx = await pool.connect()
    let seeded = false
    try {
      await tx.query('begin')
      await tx.query(`insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,balance_due_date,travel_start,travel_end,capacity,currency,req_cert_level,req_min_dives,req_insurance,req_medical)
        values ($1,$1,'Island departure','海岛行程',true,'open',1000,300,current_date+20,current_date+40,current_date+43,2,'MYR','advanced',40,true,false)`,[id])
      await tx.query('insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,30)',[id])
      for (const kind of ['refund','terms']) await tx.query('insert into policy_versions(id,kind,version,body_en,body_zh) values($1,$2,999,$3,$4)',[id+kind,kind,'Fixture policy','测试条款'])
      await tx.query("insert into settings(key,value) values ('overseas_guest_rewards',$1)",[{ activeFrom:new Date().toISOString() }])
      await tx.query("insert into settings(key,value) values ('payment_instructions',$1)",[transfer])
      await tx.query('commit')
      seeded = true
      await page.setViewportSize({width,height:844})
      await page.goto('/trips/'+id)
      if (locale === 'zh') await page.locator('[data-lang-toggle]').click()
      const level = locale === 'en' ? 'Minimum certification: Advanced Open Water' : '最低证书级别：进阶开放水域潜水员'
      const dives = locale === 'en' ? 'Minimum logged dives: 40' : '最低潜水记录：40 次'
      await expect(page.getByText(level, {exact:true})).toBeVisible()
      await expect(page.getByText(dives, {exact:true})).toBeVisible()
      const publicBooking = await page.goto('/book/'+id)
      const publicPayload = await publicBooking!.text()
      expect(publicPayload).not.toContain(transfer.en)
      expect(publicPayload).not.toContain(transfer.zh)
      await page.getByRole('button',{name:locale === 'en' ? 'Book as a guest' : '以访客身份预订'}).click()
      const form = page.locator('.booking-card form')
      if (locale === 'en') expect(await form.innerText()).not.toMatch(/[\u3400-\u9fff]/)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await form.locator('[name=guestEmail]').fill(email.toUpperCase())
      await form.locator('[name=name]').fill('Guest Diver')
      await form.locator('[name=cert_agency]').selectOption('PADI')
      await form.locator('[name=cert_level]').selectOption('Open Water')
      await form.getByRole('button',{name:locale === 'en' ? 'Bring all' : '全部自带',exact:true}).click()
      await form.locator('[name=logged_dives]').fill('20')
      await form.locator('[name=emergency_name]').fill('Contact')
      await form.locator('[name=emergency_phone]').fill('12345678')
      await form.locator('[name=dob]').fill('1990-01-01')
      await expect(form.getByText(level, {exact:true})).toBeVisible()
      await expect(form.getByText(dives, {exact:true})).toBeVisible()
      await expect(form.locator('[name=medical]')).toHaveCount(0)
      for (const key of ['insurance','accept_policy','accept_deposits']) await form.locator('[name='+key+']').check()
      await form.locator('button[type=submit]').click()
      await expect(page.locator('.booking-id')).toBeVisible()
      await expect(page.getByText(transfer.sample
        ? (locale === 'en' ? 'Contact Iris for the receiving account details before transferring.' : '转账前请向 Iris 确认收款资料。')
        : (locale === 'en' ? transfer.en : transfer.zh), {exact:true})).toBeVisible()
      if (transfer.sample) await expect(page.getByText(transfer.en,{exact:true})).toHaveCount(0)
      const bookingId = (await page.locator('.booking-id').innerText()).trim()
      const booking = async () => (await tx.query('select * from bookings where id=$1',[bookingId])).rows[0]
      const messages = async () => (await tx.query('select * from overseas_guest_mail where booking_id=$1 order by id',[bookingId])).rows
      const saved = await booking()
      expect(saved.customer_id).toBeNull()
      expect(saved.declarations).toMatchObject({insurance: true, loggedDives: 20, certLevel: 'Open Water'})
      expect(saved.declarations).not.toHaveProperty('medical')
      await irisPage.goto('/invoice/'+bookingId)
      await expect(irisPage.locator('.invoice-policy time')).toHaveAttribute('datetime', /Z$/)
      await expect(irisPage.locator('.invoice-doc')).toContainText(/Booking details and amounts as of|预订资料与金额截至/)
      await expect(irisPage.getByText(transfer.sample ? 'Contact Iris for the receiving account details before transferring.' : transfer.en,{exact:true})).toBeVisible()
      expect((await messages())).toHaveLength(0)
      // Before completion an ordinary My Okim link cannot create a token or an account.
      await page.goto('/myokim')
      await page.locator('input[name=email]').fill(email)
      await page.locator('form button[type=submit]').click()
      await expect(page.locator('[data-state=sent]')).toBeVisible()
      for (const table of ['users','customers','signup_names']) expect((await tx.query('select 1 from '+table+' where email=$1',[email])).rowCount).toBe(0)
      expect((await tx.query('select 1 from verification_tokens where identifier=$1',[email])).rowCount).toBe(0)

      await irisPage.goto('/portal')
      for (const amount of [300,700]) {
        await irisPage.locator('#requests').getByRole('button',{name:'Record payment'}).click()
        const dialog = irisPage.locator('dialog[open]')
        await dialog.locator('[name=amount]').fill(String(amount))
        await dialog.getByRole('button',{name:'Confirm payment'}).click()
        await expect(dialog).toHaveCount(0)
        await expect(irisPage.locator('.portal-payment-confirmation a')).toBeVisible()
        const mails = await messages()
        expect(mails).toHaveLength(amount === 300 ? 1 : 2)
        expect(mails.every(m => m.kind === 'receipt' && m.recipient === iris.email && m.status === 'suppressed')).toBe(true)
        expect(mails.some(m => m.body.includes('MYR '+amount+'.00') && m.body.includes(bookingId))).toBe(true)
        expect((await booking()).status).toBe('confirmed')
      }
      expect((await tx.query('select 1 from points_ledger where booking_id=$1',[bookingId])).rowCount).toBe(0)
      await tx.query('update trips set travel_start=current_date-5, travel_end=current_date-1 where id=$1',[id])
      await irisPage.reload()
      await irisPage.locator('#completions').getByRole('button',{name:'Mark completed'}).click()
      const dialog = irisPage.locator('dialog[open]')
      await dialog.locator('[name=participated]').check()
      await dialog.getByRole('button',{name:'Mark completed'}).click()
      await expect(dialog).toHaveCount(0)
      const mail = await messages()
      expect(mail).toHaveLength(4)
      expect(mail.find(m => m.kind === 'invoice')).toMatchObject({recipient:iris.email,status:'suppressed'})
      expect(mail.find(m => m.kind === 'invitation')).toMatchObject({recipient:email,status:'suppressed'})
      expect(mail.find(m => m.kind === 'invitation').body).toContain('/myokim')
      const dates = (await tx.query(`select deadline, expires_at, deadline = (((completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kuala_Lumpur') + interval '1 month') AT TIME ZONE 'Asia/Kuala_Lumpur' as correct
        from overseas_guest_claims join bookings on bookings.id=booking_id where booking_id=$1`,[bookingId])).rows[0]
      expect(dates.correct).toBe(true)
      await irisPage.setViewportSize({width,height:844})
      await irisPage.locator('#portal-tab-trips').click()
      await irisPage.locator('#bookings > summary').click()
      await irisPage.locator('#bookings').getByRole('radio',{name:'Past',exact:true}).check()
      const record = irisPage.locator('#booking-'+bookingId)
      await record.getByText('Guest emails',{exact:true}).click()
      if (locale === 'zh') await irisPage.locator('[data-lang-toggle]').click()
      const invitation = record.locator('form').filter({hasText:locale === 'en' ? 'Points invitation' : '积分邀请'})
      await expect(invitation).toContainText(email)
      await expect(invitation).toContainText(locale === 'en' ? 'Email suppressed' : '邮件发送已关闭')
      if (locale === 'en') expect(await record.innerText()).not.toMatch(/[㐀-鿿]/)
      expect(await irisPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await invitation.scrollIntoViewIfNeeded()
      await irisPage.screenshot({path:info.outputPath('guest-mail.png')})
      // Advance only this fixture's send cooldown; completion and its deadline are immutable.
      const hash = createHash('sha256').update(email).digest('hex')
      await tx.query("update overseas_guest_mail set attempted_at=now()-interval '2 minutes' where booking_id=$1 and kind='invitation'",[bookingId])
      await tx.query("update audit_log set at=(now() at time zone 'UTC')-interval '2 minutes' where entity_id=$1 and action='invitation_mail_attempt'",[hash])
      await invitation.getByRole('button').click()
      await expect.poll(async () => (await messages()).find(m => m.kind === 'invitation').attempt).toBe(2)
      expect((await messages()).find(m => m.kind === 'invitation').body).toBe(mail.find(m => m.kind === 'invitation').body)
      expect((await tx.query('select deadline from overseas_guest_claims where booking_id=$1',[bookingId])).rows[0].deadline).toEqual(dates.deadline)
      const invoiceLink = '/invoice/'+bookingId
      expect((await irisPage.goto(invoiceLink))?.status()).toBe(200)
      await expect(irisPage.locator('main')).toContainText('Guest Diver')
      await expect(irisPage.getByText(transfer.en,{exact:true})).toHaveCount(0)
      await expect(irisPage.getByText(transfer.zh,{exact:true})).toHaveCount(0)

      // Use the production verification callback with a locally inserted one-use token.
      await page.goto('/myokim')
      await page.locator('input[name=email]').fill(email)
      await page.locator('form button[type=submit]').click()
      await expect(page.locator('[data-state=sent]')).toBeVisible()
      expect((await tx.query('select 1 from verification_tokens where identifier=$1',[email])).rowCount).toBe(1)
      await verifyByCallback(page,pool,email)
      await page.goto('/myokim')
      await page.reload()
      const entries = (await tx.query('select * from points_ledger where booking_id=$1',[bookingId])).rows
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({points:1000,type:'earned',customer_id:(await booking()).customer_id})
      expect((await tx.query(`select l.expires_at AT TIME ZONE 'UTC' = c.expires_at as same from points_ledger l
        join overseas_guest_claims c using(booking_id) where l.booking_id=$1`,[bookingId])).rows[0].same).toBe(true)
      await page.locator('#my-tab-points').click()
      await expect(page.locator('#my-panel-points .my-stat-value').filter({hasText:'1000'})).toHaveCount(2)
    } finally {
      await tx.query('rollback')
      try {
        if (seeded) {
          await tx.query('begin')
          const where = ' in (select id from bookings where product_id=$1)'
          await tx.query('delete from payment_allocations where payment_id in (select id from payments where booking_id'+where+')',[id])
          for (const table of ['points_ledger','overseas_guest_mail','overseas_guest_claims','payments','payment_claims','invoices','booking_stages'])
            await tx.query('delete from '+table+' where booking_id'+where,[id])
          await tx.query('delete from audit_log where entity_id'+where,[id])
          await tx.query('delete from bookings where product_id=$1',[id])
          await tx.query('delete from trip_deposits where trip_id=$1',[id])
          await tx.query('delete from trips where id=$1',[id])
          await tx.query('delete from policy_versions where id=any($1)',[[id+'terms',id+'refund']])
          await tx.query("delete from settings where key in ('overseas_guest_rewards','payment_instructions')")
          await tx.query("delete from audit_log where action='invitation_mail_attempt' and entity_id=$1",[createHash('sha256').update(email).digest('hex')])
          await tx.query('delete from verification_tokens where identifier=$1',[email])
          await tx.query('delete from sessions where "userId" in (select id from users where email=$1)',[email])
          await tx.query('delete from customers where email=$1',[email])
          await tx.query('delete from users where email=$1',[email])
          await tx.query('commit')
        }
      } finally {tx.release();await pool.end();await iris.cleanup();await irisPage.close()}
    }
  })
}
