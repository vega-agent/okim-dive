import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'
// Use the same Playwright loader as the TypeScript booking specs during joint discovery.
const { acceptBookingPolicy, acceptBookingPrivacy } = createRequire(import.meta.url)('../support/accept-booking-policy.mjs')

// The private URL belongs only on the clipboard and in the guest's browser.
test.use({ trace: 'off', permissions: ['clipboard-read', 'clipboard-write'] })

async function fixture(page, run) {
  const pool = await openTiomanBrowserDb()
  const tx = await pool.connect()
  const trip = 'line-' + randomUUID()
  const policies = ['refund', 'terms', 'privacy'].map(kind => trip + kind)
  let instructor
  try {
    instructor = await openTiomanSession(page)
    console.log('Trip and instructor', trip, instructor.userId)
    await tx.query('begin')
    await tx.query(`insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,
      balance_due_date,travel_start,travel_end,capacity,currency,req_insurance,req_medical)
      values ($1,$1,'Island departure','海岛行程',true,'open',1000,300,current_date+20,current_date+40,current_date+43,1,'MYR',true,false)`, [trip])
    await tx.query('insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,30)', [trip])
    for (const kind of ['refund','terms','privacy']) {
      await tx.query("insert into policy_versions(id,kind,version,body_en,body_zh) values ($1,$2,999,'Test policy','测试条款')", [trip+kind,kind])
    }
    await tx.query(`insert into inquiries(id,trip_id,name,email,interest,interest_detail,message,consent_at,status,created_at,whatsapp)
      values ($1||'0',$1,'Pat Lim','pat@example.com','trip','waitlist','Waitlist',now(),'handled',now()-interval '6 days',null),
      ($1||'1',$1,'Jun Tan','jun@example.com','trip','waitlist','Waitlist',now(),'new',now()-interval '5 days','+6000000000'),
      ($1||'2',$1,'May Lee','may@example.com','trip','waitlist','Waitlist',now(),'new',now()-interval '4 days',null),
      ($1||'3',$1,'Bo Tan','bo@example.com','trip',null,'What should I bring?',now(),'new',now(),null)`, [trip])
    await tx.query('commit')
    await run({ tx, trip })
  } finally {
    try {
      await tx.query('rollback')
      await tx.query('begin')
      const remove = async (table, condition, params = [trip]) => {
        const { rows } = await tx.query('delete from '+table+' where '+condition+' returning id', params)
        if (rows.length) console.log(table, rows.map(r => r.id))
      }
      const bookings = ' in (select id from bookings where product_id=$1)'
      await remove('audit_log', 'entity_id=$1 or entity_id in (select id from inquiries where trip_id=$1) or entity_id'+bookings)
      for (const table of ['invoices','booking_stages']) await remove(table,'booking_id'+bookings)
      await remove('bookings','product_id=$1')
      await remove('inquiries','trip_id=$1')
      await remove('trip_deposits','trip_id=$1')
      await remove('trips','id=$1')
      await remove('policy_versions','id=any($1)',[policies])
      await tx.query('commit')
    } finally {
      tx.release()
      await Promise.all([pool.end(),instructor?.cleanup()])
    }
  }
}

async function checkout(guest, email, zh) {
  const form = guest.locator('.checkout-form')
  await form.locator('#guest-email').fill(email)
  await form.locator('#b-name').fill(email.startsWith('may') ? 'May Lee' : 'Kai Tan')
  await form.locator('[name=cert_agency]').selectOption('PADI')
  await form.locator('[name=cert_level]').selectOption('Open Water')
  await form.locator('#b-dives').fill('40')
  await form.locator('#b-emergency-name').fill('Contact')
  await form.locator('#b-emergency-phone').fill('12345678')
  await form.locator('#b-dob').fill('1990-01-01')
  await form.getByRole('radio',{name:zh ? '全部自带' : 'Bring all',exact:true}).click()
  await form.locator('[name=insurance]').check()
  await acceptBookingPolicy(guest)
  await acceptBookingPrivacy(guest)
  await form.locator('[name=accept_deposits]').check()
  await form.locator('button[type=submit]').click()
  await expect(guest.locator('.booking-id')).toBeVisible()
  return guest.locator('.booking-id').innerText()
}

for (const locale of ['en','zh']) for (const width of [390,1280]) {
  test(`contact survives reopening and a decline passes the seat to the next guest ${locale} ${width}`, async ({page, browser, baseURL}, info) => {
    const zh = locale === 'zh'
    const t = (en,cn) => zh ? cn : en
    const button = (el,name) => el.getByRole('button',{name,exact:true})
    const capture = async (el,name) => {
      await el.evaluate(node => node.scrollIntoView({block:'center',behavior:'instant'}))
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const text = await page.locator('main').innerText()
      if (!zh) expect(text).not.toMatch(/\p{Script=Han}/u)
      else expect(text).toMatch(/\p{Script=Han}/u)
      await page.screenshot({path:info.outputPath(name+'.png'),animations:'disabled'})
    }
    await fixture(page, async ({trip}) => {
      const guest = await browser.newPage({baseURL})
      try {
        for (const p of [page,guest]) {
          await p.setViewportSize({width,height:844})
          await p.addInitScript(lang => localStorage.setItem('okim-language',lang),locale)
        }
        await guest.goto('/book/'+trip)
        await checkout(guest,'kai@example.com',zh)
        await page.goto('/portal')
        const ordinary = page.locator('.portal-inquiry')
        await expect(ordinary).toHaveCount(1)
        await expect(ordinary).toContainText('bo@example.com')
        await button(ordinary,t('Mark handled','标记已处理')).click()
        await expect(ordinary).toHaveCount(0)
        const count = page.locator('#portal-tab-actions .portal-tab-count')
        await expect(count).toHaveText('3')
        const actions = page.locator('#waitlists')
        await capture(actions,'actions')
        await button(actions,t('View waitlist','查看候补名单')).click()
        const tripCard = page.locator('#trip-'+trip)
        const queue = tripCard.locator('.portal-waitlist')
        const rows = queue.locator('.waitlist-active')
        const first = rows.nth(0), second = rows.nth(1)
        await expect(rows).toHaveCount(2)
        await expect(first).toContainText('jun@example.com')
        await expect(first).toContainText('+6000000000')
        await expect(second).toContainText('may@example.com')
        const copy = t('Copy private link','复制专属链接')
        const log = t('Log contact','记录联系')
        await expect(button(queue,copy)).toHaveCount(0)
        await button(first,log).click()
        await expect(count).toHaveText('2')
        await expect(first).toContainText('Jun Tan')
        await capture(first,'waiting')
        await page.locator('#portal-tab-actions').click()
        const cancel = t('Cancel booking','取消预订')
        await button(page.locator('#requests'),cancel).click()
        const dialog = page.locator('dialog[open]')
        await dialog.locator('[name=cancellationKind]').selectOption('diver_withdrawal')
        await dialog.locator('[name=reason]').fill('Changed plans')
        await button(dialog,cancel).click()
        await expect(dialog).toHaveCount(0)
        await expect(actions).toContainText('Jun Tan')
        await expect(count).toHaveText('2')
        await button(actions,t('View waitlist','查看候补名单')).click()
        await expect(tripCard.locator('.portal-trip-head')).not.toContainText(t('Open for booking','开放预订'))
        await expect(button(queue,copy)).toHaveCount(1)
        await expect(button(first,copy)).toBeVisible()
        const deadline = first.locator('.waitlist-deadline time')
        await expect(deadline).toBeVisible()
        const end = await deadline.getAttribute('datetime')
        await button(first,log).click()
        await expect(count).toHaveText('1')
        await expect(deadline).toHaveAttribute('datetime',end)
        await expect(first.locator('details time')).toHaveCount(2)
        await first.locator('summary').click()
        await expect(first.locator('details')).toContainText(t('While waiting','候补期间'))
        await expect(first.locator('details')).toContainText(t('During priority','优先预订期间'))
        await capture(first,'offered')
        await button(first,t('Record decline','记录放弃')).click()
        await expect(dialog).toContainText('Jun Tan')
        await capture(dialog,'confirm')
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        await button(first,t('Record decline','记录放弃')).click()
        await button(dialog,t('Confirm decline','确认放弃')).click()
        await expect(rows).toHaveCount(1)
        await expect(first).toContainText('May Lee')
        await expect(count).toHaveText('1')
        expect((await page.content()).includes('#waitlist=')).toBe(false)
        await page.bringToFront()
        await button(first,copy).click()
        await expect(first.getByRole('status')).toContainText(t('Copied','已复制'))
        await expect(count).toHaveText('1')
        const link = await page.evaluate(async () => {
          const value = await navigator.clipboard.readText()
          await navigator.clipboard.writeText('')
          return value
        })
        expect(link.startsWith(baseURL+'/book/'+trip+'#waitlist=')).toBe(true)
        await button(first,log).click()
        await expect(count).toHaveText('0')
        await guest.goto('/trips/'+trip)
        await guest.evaluate(url => location.assign(url),link)
        await guest.waitForURL(url => url.pathname === '/book/'+trip)
        await expect(guest.locator('.booking-intro time')).toHaveAttribute('datetime',await deadline.getAttribute('datetime'))
        const reference = await checkout(guest,'may@example.com',zh)
        await page.reload()
        await page.locator('#portal-tab-trips').click()
        await queue.locator(':scope > summary').click()
        await expect(rows).toHaveCount(0)
        await expect(queue).toContainText(reference)
        await expect(queue).toContainText('Pat Lim')
        await expect(queue).toContainText(t('Previously handled','曾标记为已处理'))
        await expect(queue).toContainText(t('Declined','已放弃'))
        await expect(queue).toContainText(t('Booked','已预订'))
        await expect(queue.locator('button')).toHaveCount(0)
        await capture(queue,'history')
      } finally { await guest.close() }
    })
  })
}

test('an open portal follows expiry and refuses a stale copy after withdrawal', async ({page}) => {
  await fixture(page, async ({tx,trip}) => {
    const turn = { id: trip+'1', turnId: randomUUID(), start: Date.now()-72*3600000+5000 }
    await tx.query(`insert into audit_log(id,entity,entity_id,action,meta)
      values ($1,'trip',$1,'waitlist_allocated',$2)`, [trip,{turns:[turn],waiting:[trip+'2'],finished:[]}])
    await page.goto('/portal')
    await page.locator('#waitlists').getByRole('button',{name:'View waitlist'}).click()
    const queue = page.locator('.portal-waitlist')
    const offered = queue.locator('.waitlist-active').filter({has:page.locator('.waitlist-deadline')})
    await expect(offered).toContainText('Jun Tan')
    await expect(offered).toContainText('May Lee',{timeout:10000})
    await expect(queue).toContainText('Expired')
    await tx.query("update trips set published=false where id=$1",[trip])
    await page.evaluate(() => navigator.clipboard.writeText(''))
    await offered.getByRole('button',{name:'Copy private link'}).click()
    await expect(queue.getByRole('alert')).toBeVisible()
    await expect(offered).toHaveCount(0)
    expect(await page.evaluate(async () => (await navigator.clipboard.readText()) === '')).toBe(true)
  })
})

test('manual copy fallback is dismissed when the waitlist closes', async ({page}) => {
  await fixture(page, async ({tx,trip}) => {
    const turn = { id: trip+'1', turnId: randomUUID(), start: Date.now() }
    await tx.query(`insert into audit_log(id,entity,entity_id,action,meta)
      values ($1,'trip',$1,'waitlist_allocated',$2)`, [trip,{turns:[turn],waiting:[trip+'2'],finished:[]}])
    await page.addInitScript(() => Object.defineProperty(navigator,'clipboard',{value:undefined}))
    await page.goto('/portal')
    await page.locator('#waitlists').getByRole('button',{name:'View waitlist'}).click()
    const queue = page.locator('.portal-waitlist')
    await queue.getByRole('button',{name:'Copy private link'}).click()
    const manual = queue.locator('input[readonly]')
    await manual.waitFor({state:'visible'})
    const valid = await manual.evaluate(el => el.value.startsWith(location.origin+'/book/') && el.value.includes('#waitlist='))
    await queue.locator(':scope > summary').click()
    expect(valid).toBe(true)
    await expect(manual).toHaveCount(0)
  })
})

test('copying for two trips leaves only the latest confirmation and serialises writes', async ({page}) => {
  await fixture(page, async ({tx, trip}) => {
    const other = trip+'-other'
    console.log('Second trip, deposit, inquiry and allocation',other)
    try {
      await tx.query(`insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,
        balance_due_date,travel_start,travel_end,capacity)
        values ($1,$1,'Another departure','另一行程',true,'open',1000,300,current_date+20,current_date+48,current_date+50,1)`,[other])
      await tx.query('insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,38)',[other])
      await tx.query(`insert into inquiries(id,trip_id,name,email,interest,interest_detail,message,consent_at)
        values ($1,$1,'Kai Tan','kai@example.com','trip','waitlist','Waitlist',now())`,[other])
      for (const id of [trip,other]) {
        const turn = { id: id === trip ? trip+'1' : other, turnId: randomUUID(), start: Date.now() }
        await tx.query(`insert into audit_log(id,entity,entity_id,action,meta)
          values ($1,'trip',$1,'waitlist_allocated',$2)`, [id,{turns:[turn],waiting:id === trip ? [trip+'2'] : [],finished:[]}])
      }
      await page.goto('/portal')
      await page.locator('#portal-tab-trips').click()
      const first = page.locator('#waitlist-'+trip)
      const second = page.locator('#waitlist-'+other)
      for (const list of [first,second]) await list.locator(':scope > summary').click()
      const copy = list => list.getByRole('button',{name:'Copy private link'})
      await copy(first).click()
      await expect(first.getByRole('status')).toContainText('Copied')
      let release
      const blocked = new Promise(resolve => { release = resolve })
      await page.route('**/portal',async route => { await blocked; await route.continue() },{times:1})
      try {
        await copy(second).click()
        await expect(copy(second)).toBeDisabled()
        expect.soft(await copy(first).isDisabled()).toBe(true)
        expect.soft(await first.getByRole('status').count()).toBe(0)
      } finally { release() }
      await expect(second.getByRole('status')).toContainText('Copied')
      expect(await page.evaluate(async id => (await navigator.clipboard.readText()).startsWith(location.origin+'/book/'+id+'#waitlist='),other)).toBe(true)
      await expect(first.getByRole('status')).toHaveCount(0)
      await expect(copy(first)).toBeEnabled()
    } finally {
      await tx.query("delete from audit_log where entity='trip' and entity_id=$1",[other])
      await tx.query('delete from inquiries where trip_id=$1',[other])
      await tx.query('delete from trip_deposits where trip_id=$1',[other])
      await tx.query('delete from trips where id=$1',[other])
      await page.evaluate(() => navigator.clipboard.writeText(''))
    }
  })
})

test('waiting-only follow-ups stop at departure midnight even beyond the browser timer limit', async ({page}) => {
  await fixture(page, async ({tx,trip}) => {
    const day = 86400000
    const cutoff = Math.floor(Date.now()/day)*day + 40*day - 8*3600000
    await tx.query("update trips set status='full',departure_timezone='Asia/Kuala_Lumpur',travel_start=$2 where id=$1",
      [trip,new Date(cutoff + 8*3600000).toISOString()])
    await page.clock.install()
    await page.goto('/portal')
    await expect(page.locator('#waitlists')).toContainText('Jun Tan')
    await page.locator('#waitlists').getByRole('button',{name:'View waitlist'}).click()
    const active = page.locator('.waitlist-active')
    await expect(active).toHaveCount(2)
    // Simulate the server now also being past the cutoff on the next refresh.
    await tx.query("update trips set travel_start=current_date-1 where id=$1",[trip])
    await page.clock.fastForward(20*day)
    await page.clock.fastForward(5*day)
    const untilCutoff = cutoff - await page.evaluate(() => Date.now())
    await page.clock.fastForward(untilCutoff-60000)
    await expect(active).toHaveCount(2)
    await page.clock.fastForward(120000)
    await expect(active).toHaveCount(0)
    await expect(page.locator('.portal-waitlist')).toContainText('Closed')
    await expect(page.locator('#waitlists')).toHaveCount(0)
  })
})
