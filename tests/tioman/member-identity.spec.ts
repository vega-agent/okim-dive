import { randomUUID } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { acceptBookingPolicy, acceptBookingPrivacy } from '../support/accept-booking-policy.mjs'

type BrowserHelpers = typeof import('../support/tioman-browser.mjs')
type Member = Awaited<ReturnType<BrowserHelpers['openTiomanSession']>>
type Context = {pool: Awaited<ReturnType<BrowserHelpers['openTiomanBrowserDb']>>; trip:string; member:Member; signIn:()=>Promise<Member>}

async function withMember(page: Page, run: (context: Context)=>Promise<void>) {
  const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
  const pool = await openTiomanBrowserDb()
  const trip = 'member-check-' + randomUUID()
  const sessions: Member[] = []
  async function signIn() {
    const member = await openTiomanSession(page, 'customer')
    sessions.push(member)
    test.info().annotations.push({ type: 'customer', description: member.customerId })
    return member
  }
  test.info().annotations.push({ type: 'trip', description: trip })
  try {
    const member = await signIn()
    await pool.query(`insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,
      balance_due_date,travel_start,travel_end,capacity,currency,req_insurance,req_medical)
      values ($1,$1,'Island trip','海岛行程',true,'open',1000,300,current_date+20,current_date+40,current_date+43,3,'MYR',false,false)`, [trip])
    await pool.query('insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,30)', [trip])
    for (const kind of ['terms','refund', 'privacy']) {
      await pool.query("insert into policy_versions(id,kind,version,body_en,body_zh) values ($1,$2,999,'Test policy','测试条款')", [trip+kind,kind])
    }
    await run({ pool, trip, member, signIn })
  } finally {
    const ids = '(select id from bookings where product_id=$1)'
    try {
      await pool.query('delete from message_reads where message_id in (select id from trip_messages where trip_id=$1)',[trip])
      await pool.query('delete from audit_log where entity_id in (select id from trip_messages where trip_id=$1)',[trip])
      await pool.query('delete from trip_messages where trip_id=$1',[trip])
      for (const table of ['invoices','booking_stages']) await pool.query('delete from '+table+' where booking_id in '+ids, [trip])
      await pool.query('delete from audit_log where entity_id in '+ids+' or actor_user_id=any($2)', [trip, sessions.map(s => s.userId)])
      await pool.query('delete from bookings where product_id=$1', [trip])
      await pool.query('delete from trip_deposits where trip_id=$1', [trip])
      await pool.query('delete from trips where id=$1', [trip])
      await pool.query('delete from policy_versions where id=any($1)', [[trip+'terms',trip+'refund',trip+'privacy',trip+'revision',trip+'latest']])
    } finally {
      await pool.end()
      for (const s of sessions) await s.cleanup()
    }
  }
}

test('a revised briefing needs a new read and each guest needs separate contact', async ({page,browser})=>{
  await withMember(page, async ({pool,trip,member})=>{
    await fillCheckout(page,trip,member)
    await page.locator('.checkout-form button[type=submit]').click()
    await expect(page.locator('.booking-id')).toBeVisible()
    await pool.query("update bookings set status='confirmed' where product_id=$1",[trip])
    await pool.query(`insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations)
      select $1 || suffix,$1,$1 || suffix || '@example.com','confirmed','MYR',1000,'Asia/Kuala_Lumpur','{}'
      from unnest(array['-one','-two']) suffix`,[trip])
    await pool.query(`insert into trip_messages(id,trip_id,label,subject_en,subject_zh,body_en,body_zh)
      values ($1,$1,'Boat','Boat time','船期','Meet at 9','九点集合')`,[trip])
    const instructor = await browser.newPage({baseURL:process.env.TIOMAN_BASE_URL,viewport:{width:390,height:844}})
    const { openTiomanSession } = await import('../support/tioman-browser.mjs')
    const iris = await openTiomanSession(instructor)
    try {
      await page.goto('/myokim')
      const briefing = page.locator('.msg-feed summary')
      await briefing.click()
      await expect.poll(async()=> (await pool.query('select 1 from message_reads where message_id=$1',[trip])).rowCount).toBe(1)
      await page.reload()
      await instructor.goto('/portal/trips/'+trip+'/messages')
      const outbox = instructor.locator('.msg-outbox')
      await expect(outbox).toContainText('Seen by 1 of 1')
      await expect(outbox).toContainText(trip+'-one')
      await expect(outbox).toContainText(trip+'-two')
      await outbox.getByRole('button',{name:'Edit'}).click()
      await instructor.locator('#msg-body-en').fill('Meet at 8')
      await instructor.getByRole('button',{name:'Save changes'}).click()
      await expect(outbox).toContainText('Seen by 0 of 1')
      await page.reload()
      await expect(page.locator('.msg-unread-dot')).toHaveCount(1)
      await briefing.click()
      await expect(page.locator('.msg-feed-body')).toHaveText('Meet at 8')
      await expect.poll(async()=> (await pool.query('select 1 from message_reads r join trip_messages m on m.id=r.message_id where m.id=$1 and r.seen_at>=m.updated_at',[trip])).rowCount).toBe(1)
      await instructor.reload()
      await expect(outbox).toContainText('Seen by 1 of 1')
      await pool.query("update bookings set status='awaiting_deposit' where id=$1",[trip+'-two'])
      await instructor.reload()
      await expect(outbox).not.toContainText(trip+'-two')
      await outbox.getByRole('button',{name:'Edit'}).click()
      await instructor.locator('[name=audience][value=all_active]').check()
      await instructor.getByRole('button',{name:'Save changes'}).click()
      await expect(outbox).toContainText(trip+'-two')
      await expect(outbox).toContainText('Seen by 0 of 1')
      await instructor.locator('[data-lang-toggle]').click()
      await expect(outbox).toContainText('单独联系')
      expect(await instructor.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    } finally {
      await instructor.close()
      await iris.cleanup()
    }
  })
})

async function fillCheckout(page: Page, trip: string, member: Member) {
  await page.goto('/book/'+trip)
  await expect(page.locator('.booking-signed-in')).toContainText(member.email)
  await fillDetails(page)
  await acceptBookingPrivacy(page)
}

async function fillDetails(page: Page) {
  await page.locator('#b-name').fill('Certificate name')
  await page.locator('[name=cert_agency]').selectOption('PADI')
  await page.locator('[name=cert_level]').selectOption('Advanced Open Water')
  await page.locator('#b-dives').fill('80')
  await page.locator('#b-emergency-name').fill('Emergency contact')
  await page.locator('#b-emergency-phone').fill('12345678')
  await page.locator('#b-dob').fill('1990-01-01')
  await page.locator('[name=gearPlan]').first().check()
  await acceptBookingPolicy(page)
  await page.locator('[name=accept_deposits]').check()
}

test('a different member signing in cannot receive the open checkout or profile', async ({ page }) => {
  await withMember(page, async ({pool, trip, member, signIn}) => {
    await fillCheckout(page,trip,member)
    const otherTab = await page.context().newPage()
    await otherTab.goto('/myokim#profile')
    await otherTab.locator('#profile-name').fill('Changed '+trip)
    await otherTab.locator('#profile-phone').fill('012345678')
    const second = await signIn()
    await page.locator('.checkout-form button[type=submit]').click()
    await expect(page.locator('.booking-id, .booking-card [role=alert], .booking-card a[href="/myokim"]')).toBeVisible()
    expect((await pool.query('select id from bookings where product_id=$1',[trip])).rowCount).toBe(0)
    await expect(page.locator('#b-emergency-phone')).toHaveCount(0)
    await expect(page.locator('.booking-card [role=alert]')).toBeFocused()
    await otherTab.locator('.my-save-row button').click()
    await expect(otherTab.locator('.my-save-row [role=status]')).not.toBeEmpty()
    expect((await pool.query('select name,phone from customers where id=$1',[second.customerId])).rows)
      .toEqual([{name:second.customerId,phone:null}])
    await page.reload()
    await expect(page.locator('.booking-signed-in')).toContainText(second.email)
    await expect(page.locator('#b-emergency-phone')).toHaveValue('')
    await expect(page.locator('[name=accept_privacy]')).not.toBeChecked()
  })
})

test('a first phone update leaves booking qualifications intact and later edits change only the edited fields', async ({page}) => {
  await withMember(page, async ({pool,trip,member}) => {
    await fillCheckout(page,trip,member)
    await page.locator('.checkout-form button[type=submit]').click()
    await expect(page.locator('.booking-id')).toBeVisible()
    const read = async () => (await pool.query('select declarations from bookings where product_id=$1',[trip])).rows[0].declarations
    const original = await read()
    expect(original).toMatchObject({certAgency:'PADI',certLevel:'Advanced Open Water',loggedDives:80})
    await page.goto('/myokim#profile')
    const save = async () => {
      await page.locator('#profile .my-save-row button').click()
      await expect(page.locator('#profile .my-save-row [role=status]')).not.toBeEmpty()
      await expect(page.locator('#profile .my-save-row button')).toBeEnabled()
    }
    await page.locator('#profile-phone').fill('012345678')
    await save()
    expect((await pool.query('select phone from customers where id=$1',[member.customerId])).rows[0].phone).toBe('012345678')
    expect(await read()).toEqual(original)
    const older = await page.context().newPage()
    await older.goto('/myokim#profile')
    await older.locator('#profile-phone').fill('000000000')
    await page.locator('#profile [name=dives]').fill('82')
    await save()
    expect(await read()).toEqual({...original,loggedDives:82})
    await older.locator('#profile .my-save-row button').click()
    await expect(older.locator('#profile .my-save-row [role=status]')).not.toBeEmpty()
    expect(await read()).toEqual({...original,loggedDives:82})
    expect((await pool.query('select phone from customers where id=$1',[member.customerId])).rows[0].phone).toBe('012345678')
    await page.locator('#profile [name=agency]').selectOption('Other')
    await page.locator('#profile [name=agency_other]').fill('Custom agency')
    await page.locator('#profile [name=level]').selectOption('Other')
    await page.locator('#profile [name=level_other]').fill('Custom level')
    await save()
    await page.reload()
    await expect(page.locator('#profile [name=agency_other]')).toHaveValue('Custom agency')
    await expect(page.locator('#profile [name=level_other]')).toHaveValue('Custom level')
    await page.locator('#profile [name=level_other]').fill('Corrected level')
    await save()
    expect(await read()).toEqual({...original,loggedDives:82,certAgency:'Other',agencyOther:'Custom agency',certLevel:'Other',levelOther:'Corrected level'})
    const audits = (await pool.query("select meta from audit_log where entity_id in (select id from bookings where product_id=$1) and action='diver_declarations_changed'",[trip])).rows
    expect(audits).toHaveLength(3)
    expect(audits.map((row:{meta:unknown})=>row.meta)).toContainEqual(expect.objectContaining({
      old:expect.objectContaining({levelOther:'Custom level'}),new:expect.objectContaining({levelOther:'Corrected level'}),notifyIris:true
    }))
  })
})

test('privacy unavailable or incomplete blocks only new checkout and offers recovery', async ({page}) => {
  await withMember(page, async ({pool, trip}) => {
    await pool.query('delete from policy_versions where id=$1',[trip+'privacy'])
    await page.goto('/book/'+trip)
    const card = page.locator('.booking-card')
    await expect(card).toContainText(/unavailable/i)
    await expect(card.locator('[name=dob]')).toHaveCount(0)
    await pool.query("insert into policy_versions(id,kind,version,body_en,body_zh) values($1,'privacy',1000,'Incomplete','  ')",[trip+'revision'])
    await page.locator('[data-lang-toggle]').click()
    await page.reload()
    await expect(card).toContainText('暂时无法')
    await expect(card.locator('[name=dob]')).toHaveCount(0)
    await pool.query("insert into policy_versions(id,kind,version,body_en,body_zh) values($1,'privacy',1001,'Complete','已更新')",[trip+'latest'])
    await card.getByRole('button',{name:'重试'}).click()
    await expect(card.locator('[name=privacy_version_id]')).toHaveValue(trip+'latest')
  })
})

for (const width of [390,1280]) for (const locale of ['en','zh']) {
  const zh = locale === 'zh'
  const guest = (width === 390) !== zh
  test('privacy review and acceptance history '+width+' '+locale+' '+(guest ? 'guest' : 'member'), async ({page,browser}) => {
    const viewport = {width,height:844}
    await page.setViewportSize(viewport)
    await withMember(page, async ({pool,trip,member}) => {
      if (guest) await page.context().clearCookies()
      await page.goto('/book/'+trip)
      if (zh) await page.locator('[data-lang-toggle]').click()
      if (guest) await page.locator('#guest-email').fill(trip+'@example.com')
      else await expect(page.locator('.booking-signed-in')).toContainText(member.email)
      const choice = page.locator('[name=accept_privacy]')
      const submit = page.locator('.checkout-form button[type=submit]')
      const opener = page.getByRole('button',{name:zh ? /隐私政策/ : /privacy policy/i})
      await expect(opener).toBeVisible()
      await opener.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      await page.screenshot({animations:'disabled',path:test.info().outputPath('details.png')})
      await expect(choice).not.toBeChecked()
      await expect(choice).toHaveJSProperty('required',true)
      const dialog = page.getByRole('dialog')
      await opener.press('Enter')
      await expect(dialog.getByRole('region')).toBeFocused()
      await expect(dialog.getByRole('region')).toHaveText(zh ? '测试条款' : 'Test policy')
      await expect(dialog).toContainText('999')
      await page.keyboard.press('Escape')
      await expect(opener).toBeFocused()
      await expect(choice).not.toBeChecked()
      await fillDetails(page)
      await expect(choice).not.toBeChecked()
      await submit.click()
      await expect(choice).toBeFocused()
      await expect(choice).toBeInViewport({ratio:1})
      await choice.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      await page.screenshot({animations:'disabled',path:test.info().outputPath('choice.png')})
      await choice.check()
      await page.locator(guest ? '#guest-email' : '#b-name').fill(guest ? 'changed-'+trip+'@example.com' : 'Revised name')
      const consentFields = ['accept_privacy','accept_policy','accept_deposits']
      for (const name of consentFields) await expect(page.locator('[name='+name+']')).not.toBeChecked()
      const acceptAll = async () => {
        await acceptBookingPrivacy(page)
        await acceptBookingPolicy(page)
        await page.locator('[name=accept_deposits]').check()
      }
      await acceptAll()
      const dob = page.locator('#b-dob')
      const phone = page.locator('#b-emergency-phone')
      await dob.fill('')
      await phone.fill('')
      await submit.click()
      await expect(dob).toBeFocused()
      await expect(dob).toHaveAccessibleDescription(zh ? /出生日期/ : /date of birth/i)
      await expect(page.locator('#dob-error')).toBeInViewport({ratio:1})
      await dob.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      await page.screenshot({animations:'disabled',path:test.info().outputPath('blank.png')})
      await dob.fill('2000-02-29')
      await expect(dob).toHaveAttribute('aria-invalid','false')
      await expect(phone).toHaveAccessibleDescription(zh ? /电话号码/ : /phone number/i)
      await submit.click()
      await expect(phone).toBeFocused()
      await expect(phone).toHaveAccessibleDescription(zh ? /电话号码/ : /phone number/i)
      await dob.fill('2999-02-28')
      await phone.fill('all-zero')
      await submit.click()
      await expect(dob).toBeFocused()
      await expect(dob).toHaveAccessibleDescription(zh ? /出生日期/ : /date of birth/i)
      await page.screenshot({animations:'disabled',path:test.info().outputPath('dob.png')})
      await dob.fill('2000-02-29')
      await submit.click()
      await expect(phone).toBeFocused()
      await expect(phone).toHaveAccessibleDescription(/7.*15/)
      await page.screenshot({animations:'disabled',path:test.info().outputPath('phone.png')})
      await phone.fill('+60 (12) 345-6789')
      const revised = zh ? '新版测试文本。\n\n第二段。' : 'Revised fixture.\n\nSecond paragraph.'
      await pool.query("insert into policy_versions(id,kind,version,body_en,body_zh) values($1,'privacy',1000,$2,$3)",
        [trip+'revision','Revised fixture.\n\nSecond paragraph.','新版测试文本。\n\n第二段。'])
      await submit.click()
      const alert = page.locator('.checkout-form [role=alert]')
      await expect(alert).toBeFocused()
      await expect(alert).toContainText(zh ? '更新' : /changed/i)
      await expect(page.locator('[name=privacy_version_id]')).toHaveValue(trip+'revision')
      for (const name of consentFields) await expect(page.locator('[name='+name+']')).not.toBeChecked()
      expect((await pool.query('select 1 from bookings where product_id=$1',[trip])).rowCount).toBe(0)
      await expect(phone).toHaveValue('+60 (12) 345-6789')
      await expect(page.locator('[name=gearPlan]').first()).toBeChecked()
      await page.screenshot({animations:'disabled',path:test.info().outputPath('stale.png')})
      await opener.click()
      await expect(dialog).toContainText('1000')
      expect(await dialog.getByRole('region').textContent()).toBe(revised)
      if (!zh) expect(await page.locator('.checkout-form').innerText()).not.toMatch(/[㐀-鿿]/)
      await expect(dialog).toHaveCSS('opacity','1')
      await page.screenshot({animations:'disabled',path:test.info().outputPath('privacy.png')})
      await dialog.getByRole('button',{name:zh ? '关闭' : 'Close',exact:true}).click()
      await expect(opener).toBeFocused()
      await expect(choice).not.toBeChecked()
      await acceptAll()
      await submit.click()
      await expect(page.locator('.booking-id')).toBeVisible()
      const id = await page.locator('.booking-id').innerText()
      // accepted_at is an unzoned UTC column. Read the instant independently of the test runner's time zone.
      const row = (await pool.query(`select b.accepted_at at time zone 'UTC' as accepted_at, b.declarations, a.meta->>'acceptedAt' as event_time
        from bookings b join audit_log a on a.entity_id=b.id and a.action='booking_policy_accepted' where b.id=$1`,[id])).rows[0]
      expect(row.accepted_at.toISOString()).toBe(row.event_time)
      expect(row.declarations).toMatchObject({privacyVersionId:trip+'revision',privacyAccepted:true,locale})
      await test.info().attach('fixtures',{body:JSON.stringify({trip,id,member:member.customerId})})
      await pool.query("insert into policy_versions(id,kind,version,body_en,body_zh) values($1,'privacy',1001,'Later','后续版本')",[trip+'latest'])
      const publicPage = await browser.newPage({baseURL:process.env.TIOMAN_BASE_URL,viewport})
      const { openTiomanSession } = await import('../support/tioman-browser.mjs')
      try {
        const markup = await (await publicPage.goto('/book/'+trip))!.text()
        for (const secret of ['345-6789','2000-02-29',id,trip+'revision','privacyAccepted']) expect(markup).not.toContain(secret)
        const partial = trip+'-partial'
        await pool.query(`insert into bookings(id,product_id,guest_email,status,currency,original_price_amount,departure_timezone,declarations,accepted_at)
          values ($1,$1,$1 || '@example.com','confirmed','MYR',1000,'Asia/Kuala_Lumpur','{"name":"Earlier diver"}',now()),
                 ($2,$1,$2 || '@example.com','confirmed','MYR',1000,'Asia/Kuala_Lumpur',$3,now())`,
          [trip,partial,{name:'Partial record',privacyAccepted:true,privacyVersionId:trip+'revision',locale:guest ? undefined : 'unknown'}])
        await pool.query(`insert into booking_stages(id,booking_id,kind,position,amount,due_date)
          select ref || '-' || position,ref,kind,position,amount,due_date from booking_stages
          cross join unnest($1::text[]) ref where booking_id=$2`,[[trip,partial],id])
        const iris = await openTiomanSession(publicPage)
        test.info().annotations.push({type:'instructor',description:iris.userId})
        try {
          expect((await publicPage.goto('/portal'))!.ok()).toBe(true)
          await expect(publicPage.locator('#portal-tab-trips')).toBeVisible()
          if (zh) await publicPage.locator('[data-lang-toggle]').click()
          await publicPage.locator('#portal-tab-trips').click()
          await publicPage.locator('#bookings > summary').click()
          await publicPage.locator('#booking-'+id).getByRole('button',{name:zh ? '资料' : 'Info',exact:true}).click()
          const grid = publicPage.locator('.portal-declarations-grid')
          await expect(grid).toContainText(zh ? '隐私政策' : 'Privacy policy')
          await expect(grid).toContainText('1000')
          await expect(grid).not.toContainText(/privacyAccepted|privacyVersionId|1001/)
          await expect(grid).toContainText(zh ? '简体中文' : 'English')
          await expect(grid.locator('time')).toHaveAttribute('datetime',row.accepted_at.toISOString())
          if (!zh) expect(await grid.innerText()).not.toMatch(/[㐀-鿿]/)
          await grid.locator('time').scrollIntoViewIfNeeded()
          await publicPage.screenshot({animations:'disabled',path:test.info().outputPath('iris.png')})
          expect(await publicPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
          for (const ref of [trip,partial]) {
            await publicPage.keyboard.press('Escape')
            await publicPage.locator('#booking-'+ref).getByRole('button',{name:zh ? '资料' : 'Info',exact:true}).click()
            await expect(grid).toContainText(ref === partial ? 'Partial record' : 'Earlier diver')
            await expect(grid).toContainText(zh ? '无完整同意记录' : 'No complete acceptance record')
            await expect(grid.locator('time')).toHaveCount(0)
          }
          await publicPage.screenshot({animations:'disabled',path:test.info().outputPath('partial.png')})
        } finally { await iris.cleanup() }
      } finally { await publicPage.close() }
    })
  })
}

test('checkout, contact and first sign-in without hydration keep personal details out of the address bar', async ({page,browser}) => {
  await withMember(page, async ({trip,pool,member}) => {
    const unopened = await browser.newPage({baseURL:process.env.TIOMAN_BASE_URL,javaScriptEnabled:false})
    try {
      await unopened.goto('/book/'+trip)
      await expect(unopened.locator('.checkout-form')).toHaveJSProperty('method','post')
      await unopened.goto('/contact')
      await expect.soft(unopened.locator('.contact-form')).toHaveJSProperty('method','post')
      await pool.query("update customers set name='' where id=$1",[member.customerId])
      await unopened.context().addCookies(await page.context().cookies())
      await unopened.goto('/book/'+trip)
      await expect(unopened.locator('.customer-setup form')).toHaveJSProperty('method','post')
    } finally { await unopened.close() }
  })
})

const declarations = ['insurance', 'medical', 'accept_privacy', 'accept_policy', 'accept_deposits']

async function confirmDeclarations(page: Page) {
  for (const name of declarations) {
    if (name === 'accept_policy') await acceptBookingPolicy(page)
    else await page.locator('[name='+name+']').check()
  }
}

async function expectFreshDeclarations(page: Page) {
  for (const name of declarations) await expect(page.locator('[name='+name+']')).not.toBeChecked()
}

test('optional sign-in cannot change a guest booking email behind checked declarations', async ({page}) => {
  await withMember(page, async ({pool,trip}) => {
    await pool.query('update trips set req_insurance=true, req_medical=true where id=$1',[trip])
    await page.context().clearCookies()
    await page.goto('/book/'+trip)
    await page.locator('.checkout-login summary').click()
    const login = page.locator('#booking-email')
    const guest = page.locator('#guest-email')
    await login.fill('first@example.com')
    await fillDetails(page)
    await page.locator('[name=accept_privacy]').check()
    await page.locator('[name=insurance]').check()
    await page.locator('[name=medical]').check()
    const before = await guest.inputValue()
    await login.fill('second@example.com')
    for (const name of declarations) await expect(page.locator('[name='+name+']')).toBeChecked()
    expect([before,await guest.inputValue()]).toEqual(['',''])
    await guest.fill('diver@example.com')
    await expectFreshDeclarations(page)
    await confirmDeclarations(page)
    await login.fill('third@example.com')
    await expect(guest).toHaveValue('diver@example.com')
    for (const name of declarations) await expect(page.locator('[name='+name+']')).toBeChecked()
    await expect(page.locator('#b-emergency-name')).toHaveValue('Emergency contact')
  })
})

test('guest identity changes and a persisted page restore clear both trip declarations and consent', async ({page}) => {
  await withMember(page, async ({pool,trip}) => {
    await pool.query('update trips set req_insurance=true, req_medical=true where id=$1',[trip])
    await page.context().clearCookies()
    await page.goto('/book/'+trip)
    await page.locator('#guest-email').fill(trip+'@example.com')
    await page.locator('#b-name').fill('First guest')
    await confirmDeclarations(page)
    await page.locator('#guest-email').fill('other-'+trip+'@example.com')
    await expectFreshDeclarations(page)
    await confirmDeclarations(page)
    await page.locator('#b-name').fill('Other guest')
    await expectFreshDeclarations(page)
    await confirmDeclarations(page)
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    await expectFreshDeclarations(page)
    await expect(page.locator('#b-name')).toHaveValue('Other guest')
  })
})

for (const restored of [false,true]) {
  test('incomplete policy retry preserves current changes to a '+(restored ? 'restored member' : 'new guest')+' draft', async ({page}) => {
    await withMember(page, async ({pool,trip}) => {
      await pool.query('update trips set req_insurance=true, req_medical=true where id=$1',[trip])
      if (!restored) await page.context().clearCookies()
      await page.goto('/book/'+trip)
      if (!restored) await page.locator('#guest-email').fill(trip+'@example.com')
      const contact = page.locator('#b-emergency-name')
      if (restored) {
        await contact.fill('Original contact')
        await page.locator('[name=gearPlan][value=none]').check()
        await page.locator('.nav-menu a[href="/trips"]').click()
        await page.waitForURL('**/trips')
        await page.goBack()
        await expect(contact).toHaveValue('Original contact')
      }
      await fillDetails(page)
      await acceptBookingPrivacy(page)
      await page.locator('[name=insurance]').check()
      await page.locator('[name=medical]').check()
      await contact.fill('Current contact')
      await page.locator('[name=gearPlan][value=rent]').check()
      await page.getByRole('combobox',{name:'Approximate BCD size'}).selectOption('M')
      await page.locator('.checkout-gear textarea').fill('Current equipment note')
      await pool.query("insert into policy_versions(id,kind,version,body_en,body_zh) values($1,'privacy',1000,'Incomplete','  ')",[trip+'revision'])
      const submit = page.locator('.checkout-form button[type=submit]')
      await submit.click()
      await expect(page.locator('.booking-card [role=alert]')).toContainText(/unavailable/i)
      await expect(contact).toHaveCount(0)
      await pool.query("insert into policy_versions(id,kind,version,body_en,body_zh) values($1,'privacy',1001,'Complete','已更新')",[trip+'latest'])
      await page.getByRole('button',{name:'Try again'}).click()
      await expect(page.locator('[name=privacy_version_id]')).toHaveValue(trip+'latest')
      await expect(contact).toHaveValue('Current contact')
      if (!restored) await expect(page.locator('#guest-email')).toHaveValue(trip+'@example.com')
      await expect(page.locator('#b-dob')).toHaveValue('1990-01-01')
      await expect(page.locator('[name=gearPlan][value=rent]')).toBeChecked()
      await expect(page.getByRole('combobox',{name:'Approximate BCD size'})).toHaveValue('M')
      await expect(page.locator('.checkout-gear textarea')).toHaveValue('Current equipment note')
      await expectFreshDeclarations(page)
      const stored = await page.evaluate(()=>JSON.stringify([history.state,localStorage,sessionStorage,location.href]))
      expect(stored).not.toMatch(/Current contact|Current equipment note|1990-01-01/)
      await contact.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
      await page.screenshot({animations:'disabled',path:test.info().outputPath('recovered.png')})
      await confirmDeclarations(page)
      await submit.click()
      await expect(page.locator('.booking-id')).toBeVisible()
      const rows = (await pool.query('select id,declarations,equipment from bookings where product_id=$1',[trip])).rows
      expect(rows).toHaveLength(1)
      expect(rows[0].declarations).toMatchObject({insurance:true,medical:true,privacyVersionId:trip+'latest',emergencyName:'Current contact'})
      expect(rows[0].equipment).toMatchObject({bcd:'M',otherNote:'Current equipment note'})
      test.info().annotations.push({type:'booking',description:rows[0].id})
    })
  })
}
