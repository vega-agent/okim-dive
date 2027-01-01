import { test, expect } from '@playwright/test'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'
// Use the same Playwright loader as the TypeScript booking specs during joint discovery.
const { acceptBookingPolicy, acceptBookingPrivacy } = createRequire(import.meta.url)('../support/accept-booking-policy.mjs')

// Browser traces would contain the private fragment and server action payloads.
test.use({ trace: 'off' })

async function fixture(page, run) {
  const pool = await openTiomanBrowserDb()
  const tx = await pool.connect()
  const trip = 'turn-' + randomUUID()
  const email = trip + '@example.com'
  const turn = { id: trip, turnId: randomUUID(), start: Math.floor(Date.now()/60000)*60000 }
  console.log('Trip, deposit, inquiry, allocation and policy root', trip, 'turn', turn.turnId)
  const token = createHmac('sha256', process.env.TIOMAN_TEST_AUTH_SECRET)
    .update('okim-trip-waitlist:v1:' + JSON.stringify([trip, turn.id, turn.turnId, turn.start])).digest('base64url')
  const policies = ['refund', 'terms', 'privacy'].map(kind => trip+kind)
  let leaked = false
  page.context().on('request', request => {
    if (request.url().includes(token) || request.headers().referer?.includes(token)) leaked = true
  })
  let member
  try {
    await tx.query('begin')
    await tx.query(`insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,
      balance_due_date,travel_start,travel_end,capacity,currency,req_insurance,req_medical)
      values ($1,$1,'Island departure','海岛行程',true,'open',1000,300,current_date+20,current_date+40,current_date+43,1,'MYR',true,false)`, [trip])
    await tx.query('insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,30)', [trip])
    for (const kind of ['refund','terms','privacy']) {
      await tx.query("insert into policy_versions(id,kind,version,body_en,body_zh) values ($1,$2,999,'Test policy','测试条款')", [trip+kind,kind])
    }
    await tx.query(`insert into inquiries(id,trip_id,name,email,interest,interest_detail,message,consent_at)
      values ($1,$1,'Private Diver',$2,'trip','waitlist','Waitlist',now())`, [trip,email])
    await tx.query(`insert into audit_log(id,entity,entity_id,action,meta)
      values ($1,'trip',$1,'waitlist_allocated',$2)`, [trip,{ turns:[turn], waiting:[], finished:[] }])
    await tx.query('commit')
    const visit = async () => {
      await page.goto('/trips/'+trip)
      await page.evaluate(path => location.assign(path), '/book/'+trip+'#waitlist='+token)
      await page.waitForURL(url => url.pathname === '/book/'+trip)
    }
    const signIn = async () => {
      member = await openTiomanSession(page,'customer')
      console.log('Member', member.customerId)
      await tx.query("update customers set name='Mei Tan' where id=$1",[member.customerId])
      return member
    }
    await run({ trip, email, visit, tx, turn, signIn })
    expect(leaked).toBe(false)
    expect((await page.context().cookies()).some(c => c.value.includes(token))).toBe(false)
  } finally {
    try {
      await tx.query('rollback')
      await tx.query('begin')
      const where = ' in (select id from bookings where product_id=$1)'
      const remove = async (table, condition, params = [trip]) => {
        const { rows } = await tx.query('delete from '+table+' where '+condition+' returning id', params)
        if (rows.length) console.log(table, rows.map(r => r.id))
      }
      if (member) {
        await tx.query('delete from verification_tokens where identifier=$1',[member.email])
        await remove('audit_log', "action='invitation_mail_attempt' and entity_id=$1", [createHash('sha256').update(member.email).digest('hex')])
      }
      await remove('audit_log', 'entity_id=$1 or entity_id'+where)
      for (const table of ['invoices','booking_stages']) await remove(table,'booking_id'+where)
      await remove('bookings','product_id=$1')
      await remove('inquiries','trip_id=$1')
      await remove('trip_deposits','trip_id=$1')
      await remove('trips','id=$1')
      await remove('policy_versions','id=any($1)',[policies])
      await tx.query('commit')
    } finally {
      tx.release()
      await Promise.all([pool.end(),member?.cleanup()])
    }
  }
}

test('only a private turn opens checkout on protected inventory', async ({ page }) => {
  await fixture(page, async ({ trip, visit }) => {
    await page.goto('/book/'+trip)
    await expect(page.locator('.checkout-form')).toHaveCount(0)
    await visit()
    await expect(page.locator('.checkout-form')).toBeVisible()
  })
})

// Conservative contrast against the light paper, even over black artwork.
async function readable(locator) {
  const ratio = await locator.evaluate(el => {
    const channels = value => value.match(/[0-9.]+/g).map(Number)
    const light = rgb => rgb.slice(0,3).reduce((y,n,i) => {
      const c = n/255
      return y + [0.2126,0.7152,0.0722][i] * (c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
    },0)
    const text = channels(getComputedStyle(el).color)
    const [r,g,b,a=1] = channels(getComputedStyle(el.closest('.booking-card') ?? el).backgroundColor)
    return (light([r*a,g*a,b*a])+0.05) / (light(text)+0.05)
  })
  console.log('Waitlist minimum contrast on light backing', ratio.toFixed(2))
  expect.soft(ratio).toBeGreaterThanOrEqual(4.5)
}

async function capture(page, name, zh) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  const text = await page.locator('main').innerText()
  if (!zh) expect(text).not.toMatch(/\p{Script=Han}/u)
  else expect(text).toMatch(/\p{Script=Han}/u)
  await page.screenshot({ path: test.info().outputPath(name+'.png') })
}

async function fill(page, zh) {
  const form = page.locator('.checkout-form')
  await form.locator('#b-name').fill('Mei Tan')
  await form.locator('[name=cert_agency]').selectOption('PADI')
  await form.locator('[name=cert_level]').selectOption('Open Water')
  await form.locator('#b-dives').fill('40')
  await form.locator('#b-emergency-name').fill('Contact')
  await form.locator('#b-emergency-phone').fill('12345678')
  await form.locator('#b-dob').fill('1990-01-01')
  await form.getByRole('radio',{name:zh ? '全部自带' : 'Bring all',exact:true}).click()
}
async function confirm(page) {
  await page.locator('[name=insurance]').check()
  await acceptBookingPolicy(page)
  await acceptBookingPrivacy(page)
  await page.locator('[name=accept_deposits]').check()
  await page.locator('.checkout-form button[type=submit]').click()
}

for (const locale of ['en','zh']) for (const width of [390,1280]) {
  const zh = locale === 'zh'
  const setup = async page => {
    await page.setViewportSize({width,height:844})
    await page.addInitScript(lang => localStorage.setItem('okim-language',lang),locale)
  }

  test(`private guest, wrong email, retry and spent link ${locale} ${width}`, async ({page}) => {
    await setup(page)
    await fixture(page, async ({trip, email, visit, tx, turn}) => {
      await page.goto('/trips/'+trip)
      const interest = page.locator('.trip-interest')
      await expect(interest).toContainText(zh ? /候补顺序.*72 小时/ : /waitlist order.*72 hours/)
      await interest.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}))
      await expect(interest.locator('.trip-note')).toBeInViewport({ratio:1})
      await readable(interest.locator('.trip-note'))
      await capture(page,'public',zh)
      for (const status of ['registered','error']) {
        await page.goto('/trips/'+trip+'?interest='+status)
        const outcome = page.locator('.trip-dialog-footer > .trip-note[role]')
        await readable(outcome)
        // The outcome should be readable above the form, even in a wide footer.
        expect(await outcome.evaluate(el => el.getBoundingClientRect().bottom <=
          el.parentElement.querySelector('.trip-interest').getBoundingClientRect().top)).toBe(true)
        await outcome.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}))
        await capture(page,status,zh)
      }
      await visit()
      const deadline = page.locator('.booking-intro time')
      await expect(deadline).toHaveAttribute('datetime',new Date(turn.start+72*3600000).toISOString())
      const malaysia = new Date(turn.start+8*3600000).toISOString().slice(11,16)
      await expect(deadline).toContainText(malaysia)
      await expect(page.locator('.booking-card')).toContainText(zh ? '马来西亚时间' : 'Malaysia time')
      await expect(page.locator('#guest-email')).toHaveValue('')
      expect((await page.content()).includes(email)).toBe(false)
      await expect(page.locator('main')).not.toContainText('Private Diver')
      await readable(deadline)
      await capture(page,'private',zh)
      await page.locator('#guest-email').fill('another@example.com')
      await fill(page,zh)
      await confirm(page)
      const alert = page.locator('.checkout-form [role=alert]')
      await expect(alert).toContainText(zh ? /候补时的邮箱/ : /email.*waitlist/)
      await expect(alert).toBeFocused()
      await readable(alert)
      await capture(page,'wrong-email',zh)
      const bookings = async () => (await tx.query('select id,guest_email,status from bookings where product_id=$1',[trip])).rows
      expect(await bookings()).toEqual([])
      await page.locator('#guest-email').fill(email)
      // The server commits the booking, but its first response never reaches the diver.
      await page.route('**/book/'+trip, async route => {
        if (route.request().method()==='POST') {
          await route.fetch()
          await route.abort()
        } else await route.continue()
      },{ times:1 })
      await confirm(page)
      await expect(alert).toContainText(zh ? '请重试' : 'Please try again')
      const saved = await bookings()
      expect(saved).toEqual([{id:expect.stringMatching(/^BKG-/),guest_email:email,status:'awaiting_deposit'}])
      await page.locator('.checkout-form button[type=submit]').click()
      await expect(page.locator('.booking-id')).toHaveText(saved[0].id)
      await expect(deadline).toHaveCount(0)
      expect(await bookings()).toEqual(saved)
      await capture(page,'confirmed',zh)
      await visit()
      await expect(page.locator('.booking-card [role=status]')).toContainText(zh ? '无法验证' : 'couldn’t verify')
      await expect(page.locator('.checkout-form')).toHaveCount(0)
      await readable(page.locator('.booking-card [role=status]'))
      await capture(page,'expired',zh)
      await page.locator('.booking-card a').click()
      await expect(interest).toBeVisible()
    })
  })

  test(`private member and same-browser sign-in return ${locale} ${width}`, async ({page}) => {
    await setup(page)
    await fixture(page, async ({trip, visit, tx, signIn}) => {
      const member = await signIn()
      const saved = await page.context().cookies()
      await page.context().clearCookies()
      await tx.query('update inquiries set email=$1 where id=$2',[member.email,trip])
      await visit()
      await page.locator('.checkout-login summary').click()
      await page.locator('#booking-email').fill(member.email)
      await page.locator('.checkout-login button').click()
      await expect(page.locator('.booking-card [role=status]')).toContainText(zh ? '浏览器' : 'browser')
      const cookies = await page.context().cookies()
      const callback = decodeURIComponent(cookies.find(c => c.name==='authjs.callback-url')?.value ?? '')
      expect(callback === process.env.TIOMAN_BASE_URL+'/book/'+trip+'?priority=1').toBe(true)
      expect((await tx.query('select 1 from verification_tokens where identifier=$1',[member.email])).rowCount).toBe(1)
      await readable(page.locator('.booking-card [role=status] p').filter({hasText:zh ? '浏览器' : 'browser'}))
      await capture(page,'sign-in',zh)
      // Simulate opening a verified session in a second tab, without a real email.
      await page.context().addCookies(saved)
      const next = await page.context().newPage()
      await setup(next)
      await next.goto(callback)
      await expect(next.locator('.booking-signed-in')).toContainText(member.email)
      await expect(next.locator('.booking-intro time')).toBeVisible()
      await capture(next,'member',zh)
      await fill(next,zh)
      await confirm(next)
      await expect(next.locator('.booking-id')).toBeVisible()
      expect((await tx.query('select customer_id,guest_email from bookings where product_id=$1',[trip])).rows)
        .toEqual([{customer_id:member.customerId,guest_email:null}])
      await next.close()
    })
  })
}

test('a stale turn cannot silently spend a spare public place', async ({page}) => {
  await fixture(page, async ({trip, email, visit, tx}) => {
    await visit()
    await expect(page.locator('.booking-intro time')).toBeVisible()
    await page.locator('#guest-email').fill(email)
    await fill(page,false)
    await tx.query(`insert into audit_log(id,entity,entity_id,action,meta)
      select $2,entity,entity_id,action,jsonb_set(meta::jsonb,'{turns,0,start}','0') from audit_log where id=$1`,[trip,randomUUID()])
    await confirm(page)
    await expect(page.locator('.checkout-form [role=alert]')).toContainText('waitlist')
    expect((await tx.query('select id from bookings where product_id=$1',[trip])).rowCount).toBe(0)
    await visit()
    await expect(page.locator('.booking-card [role=status]')).toContainText('couldn’t verify')
    await expect(page.locator('.checkout-form')).toHaveCount(0)
    await page.goto('/trips/'+trip)
    await page.getByRole('link',{ name:'Book this trip' }).click()
    await page.locator('#guest-email').fill('public@example.com')
    await fill(page,false)
    await confirm(page)
    await expect(page.locator('.booking-id')).toBeVisible()
  })
})

test('a different member cannot claim the turn and the error follows the language switch', async ({page}) => {
  await fixture(page, async ({trip, visit, tx, signIn}) => {
    await signIn()
    await visit()
    await expect(page.locator('.booking-signed-in')).toBeVisible()
    await fill(page,false)
    await confirm(page)
    const alert = page.locator('.checkout-form [role=alert]')
    await expect(alert).toContainText('waitlist')
    expect((await tx.query('select id from bookings where product_id=$1',[trip])).rowCount).toBe(0)
    await page.locator('[data-lang-toggle]').click()
    await expect(alert).toContainText('候补')
  })
})

test('a malformed invitation on a trip with extra places requires an explicit public booking', async ({page}) => {
  await fixture(page, async ({trip, tx}) => {
    await tx.query('update trips set capacity=2 where id=$1',[trip])
    await page.goto('/book/'+trip+'#waitlist=invalid')
    await expect(page.locator('.booking-card [role=status]')).toContainText('couldn’t verify')
    await expect(page.locator('.checkout-form')).toHaveCount(0)
    await page.locator('.booking-card a').click()
    await page.getByRole('link',{name:'Book this trip'}).click()
    await page.locator('#guest-email').fill('public@example.com')
    await fill(page,false)
    await confirm(page)
    await expect(page.locator('.booking-id')).toBeVisible()
    await page.goto('/book/'+trip)
    await expect(page.locator('.booking-card')).toContainText('This trip is full')
    await expect(page.locator('.checkout-form')).toHaveCount(0)
  })
})

test('a wrong guest email with a booking gets the same private response as any other mismatch', async ({page}) => {
  await fixture(page, async ({trip, tx, visit}) => {
    await tx.query('update trips set capacity=2 where id=$1',[trip])
    await page.goto('/book/'+trip)
    await page.locator('#guest-email').fill('booked@example.com')
    await fill(page,false)
    await confirm(page)
    await expect(page.locator('.booking-id')).toBeVisible()
    await visit()
    await page.locator('#guest-email').fill('unbooked@example.com')
    await fill(page,false)
    await confirm(page)
    const alert = page.locator('.checkout-form [role=alert]')
    await expect(alert).toContainText('waitlist')
    const neutral = await alert.innerText()
    await page.locator('#guest-email').fill('booked@example.com')
    await confirm(page)
    await expect(alert).toBeFocused()
    await expect(alert).toHaveText(neutral)
    expect((await tx.query('select id from bookings where product_id=$1',[trip])).rowCount).toBe(1)
  })
})

test('a different signed-in customer in the browser cannot recover the private link', async ({page}) => {
  await fixture(page, async ({trip, visit, email, signIn}) => {
    await visit()
    await page.locator('.checkout-login summary').click()
    await page.locator('#booking-email').fill(email)
    await page.locator('.checkout-login button').click()
    await expect(page.locator('.booking-card [role=status]')).toContainText('browser')
    await signIn()
    await page.goto('/book/'+trip+'?priority=1')
    await expect(page.locator('.booking-card [role=status]')).toContainText('couldn’t verify')
    await expect(page.locator('.checkout-form')).toHaveCount(0)
  })
})
