import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openTiomanBrowserDb } from '../support/tioman-browser.mjs'

for (const locale of ['en', 'zh']) {
  test('published trips reach the enquiry form and retain the selected ID in ' + locale, async ({ page }) => {
    const pool = await openTiomanBrowserDb()
    const id = randomUUID()
    console.log('Catalogue fixture', id)
    const slug = 'reef-' + id
    const email = id + '@example.com'
    const draft = 'Which dates would suit our group?'
    // The local review catalogue can already contain a published Lantern Reef.
    const titleEn = 'Lantern Reef ' + id.slice(0, 8)
    const titleZh = '灯笼礁之旅 ' + id.slice(0, 8)
    const title = locale === 'en' ? titleEn : titleZh
    const summary = locale === 'en' ? 'Watch the reef at dusk.' : '在黄昏时分探索珊瑚礁。'
    const choice = 'trip:' + id
    const tioman = locale === 'zh'
    const interest = page.locator('#interest')
    const publicOption = interest.locator('option[value="' + choice + '"]')
    const historicalOption = interest.locator('option[value="' + choice + '-historical"]')
    const card = page.locator('.trip-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    const historicalCard = page.locator('.trip-card').filter({ hasText: /Historical reef|历史行程/ })
    try {
      await pool.query(`insert into trips
        (id, slug, sales_mode, published, title_en, title_zh, summary_en, summary_zh, price_amount, deposit_value)
        values ($1,$2,'on_demand',false,$5,$6,'Watch the reef at dusk.','在黄昏时分探索珊瑚礁。',0,0),
               ($3,$4,'historical_demo',true,'Historical reef','历史行程',null,null,0,0)`,
      [id, slug, id + '-historical', slug + '-historical', titleEn, titleZh])
      await page.setViewportSize({ width: locale === 'en' ? 1280 : 390, height: 844 })
      await page.addInitScript(lang => localStorage.setItem('okim-language', lang), locale)
      await page.goto('/trips')
      await expect(page.locator('.trips-grid')).toBeVisible()
      await expect(card).toHaveCount(0)
      await expect(historicalCard).toHaveCount(0)
      await page.goto('/contact?' + new URLSearchParams({ interest: choice }))
      await expect(interest).toHaveValue('')
      await expect(publicOption).toHaveCount(0)
      await expect(publicOption).toHaveCount(0)
      await expect(historicalOption).toHaveCount(0)
      await expect(interest.locator('option[value="trip-other"]')).toHaveCount(1)

      await pool.query('update trips set published=true, dive_site_en=$2 where id=$1', [id, tioman ? 'Tioman' : null])
      const response = await page.goto('/trips')
      expect(await response.text()).toContain(titleEn)
      await expect(historicalCard).toHaveCount(0)
      await expect(card.getByRole('heading')).toHaveText(title)
      await expect(card).toContainText(summary)
      await card.getByRole('button').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
      await expect(dialog).toContainText(summary)
      await dialog.locator('.trip-dialog-footer a').click()
      await expect(interest).toHaveValue(choice)
      await expect(interest.locator('option:checked')).toHaveText(title)
      await expect(historicalOption).toHaveCount(0)
      await page.locator('#name').fill('Catalogue diver')
      await page.locator('#email').fill(email)
      await page.locator('#message').fill(draft)
      await page.locator('[name=consent]').check()
      const submit = page.locator('.contact-form button[type=submit]')
      await submit.click()
      await expect(page.locator('.form-success')).toBeVisible()
      const rows = await pool.query('select interest,interest_detail,trip_id,locale from inquiries where email=$1', [email])
      expect(rows.rows).toEqual([{ interest: 'trip', interest_detail: tioman ? 'trip-tioman-island' : choice, trip_id: id, locale }])

      await page.goto('/contact?' + new URLSearchParams({ interest: choice }))
      await expect(interest).toHaveValue(choice)
      await page.locator('#name').fill('Catalogue diver')
      await page.locator('#email').fill(email)
      await page.locator('#message').fill(draft)
      await page.locator('[name=consent]').check()
      if (locale === 'en') {
        await pool.query('update trips set published=false where id=$1', [id])
      } else {
        await pool.query("update trips set sales_mode='historical_demo' where id=$1", [id])
      }
      await submit.click()
      await expect(page.locator('.contact-form').getByRole('alert')).toBeVisible()
      await expect(interest).toHaveValue('')
      await expect(publicOption).toHaveCount(0)
      await expect(page.locator('#message')).toHaveValue(draft)
      await expect(page.locator('#email')).toHaveValue(email)
      await expect(page.locator('#name')).toHaveValue('Catalogue diver')
      await expect(page.locator('[name=consent]')).toBeChecked()
      expect((await pool.query('select id from inquiries where email=$1', [email])).rowCount).toBe(1)
      await interest.selectOption('trip-other')
      await submit.click()
      await expect(page.locator('.form-success')).toBeVisible()
      const recovered = await pool.query('select trip_id,message from inquiries where email=$1 and interest_detail=$2', [email, 'trip-other'])
      expect(recovered.rows).toEqual([{ trip_id: null, message: draft }])
    } finally {
      try {
        await pool.query('delete from inquiries where email=$1', [email])
        await pool.query('delete from trips where id=any($1)', [[id, id + '-historical']])
      } finally {
        await pool.end()
      }
    }
  })
}

test('a catalogue read failure shows availability feedback without offering bundled trips', async ({ page }) => {
  const pool = await openTiomanBrowserDb()
  const id = randomUUID()
  console.log('Catalogue fixture', id)
  try {
    await pool.query(`insert into trips
      (id,slug,sales_mode,published,title_en,title_zh,price_amount,deposit_value)
      values ($1,$1,'on_demand',true,'Harbour Reef','海港礁',0,0)`, [id])
    await page.goto('/trips')
    await expect(page.getByRole('heading', { name: 'Harbour Reef' })).toBeVisible()
    await page.setExtraHTTPHeaders({ 'x-test-catalogue-failure': '1' })
    await page.reload()
    await expect(page.getByText(/temporarily unavailable/i)).toBeVisible()
    await expect(page.locator('.trip-card')).toHaveCount(0)
    await page.goto('/')
    await expect(page.locator('.pilot-tioman')).toHaveCount(0)
    await expect(page.locator('.pilot-hero')).toBeVisible()
    await page.goto('/contact')
    await expect(page.getByText(/couldn’t load the trip list/)).toBeVisible()
    await expect(page.locator('#interest option[value="trip-other"]')).toHaveCount(1)
    await expect(page.locator('#interest option[value^="trip"]:not([value="trip-other"])')).toHaveCount(0)
  } finally {
    try {
      await pool.query('delete from trips where id=$1', [id])
    } finally {
      await pool.end()
    }
  }
})

test('catalogue, detail and checkout agree as a published departure changes', async ({ page }) => {
  const pool = await openTiomanBrowserDb()
  const id = randomUUID()
  console.log('Departure fixture', id)
  try {
    await pool.query(`insert into trips
      (id,slug,sales_mode,published,status,title_en,title_zh,price_amount,deposit_value,
       travel_start,travel_end,balance_due_date,capacity)
      values ($1,$1,'scheduled',true,'open','Reef departure','珊瑚礁行程',500,100,
              current_date+30,current_date+32,current_date+20,1)`, [id])
    for (const kind of ['refund','terms', 'privacy']) {
      await pool.query('insert into policy_versions(id,kind,version,body_en,body_zh) values($1,$2,999,$3,$4)',
        [id+kind,kind,'Test policy','测试条款'])
    }
    const card = page.locator('.trip-card').filter({ hasText: 'Reef departure' })
    const check = async (badge, checkout) => {
      await page.goto('/trips')
      await expect(card.locator('.trip-badge')).toHaveText(badge)
      await page.goto('/trips/' + id)
      await expect(page.locator('.trip-badge')).toHaveText(badge)
      await expect(page.getByRole('link', {name:'Book this trip'})).toHaveCount(badge === 'Open' ? 1 : 0)
      await page.goto('/book/' + id)
      await expect(page.locator(checkout)).toBeVisible()
    }
    await check('Booking closed', '.booking-intro')
    await pool.query('insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values($1,$1,0,100,current_date+10,20)',[id])
    await check('Open', '#guest-email')
    await pool.query(`insert into bookings(id,guest_email,product_id,currency,declarations,original_price_amount,
      departure_timezone,status) values($1,$2,$1,'MYR','{}',500,'Asia/Kuala_Lumpur','confirmed')`, [id,id+'@example.com'])
    await check('Full', '.booking-intro')
    await expect(page.getByRole('link', {name:'Register interest'})).toBeVisible()
    await pool.query("update bookings set status='cancelled' where id=$1", [id])
    await check('Open', '#guest-email')
    await pool.query("update trips set status='full' where id=$1", [id])
    await check('Full', '.booking-intro')
    await pool.query('update trip_deposits set due_date=current_date-10 where trip_id=$1', [id])
    await pool.query("update trips set status='open', balance_due_date=current_date-5, travel_start=current_date-1, travel_end=current_date where id=$1", [id])
    await check('Booking closed', '.booking-intro')
    await pool.query("update trips set status='departed' where id=$1", [id])
    await check('Departed', '.booking-intro')
    await expect(page.locator('#guest-email')).toHaveCount(0)
    for (const status of ['completed', 'cancelled', 'draft']) {
      await pool.query('update trips set status=$2 where id=$1', [id,status])
      await page.goto('/trips')
      await expect(card).toHaveCount(0)
      await page.goto('/contact?interest=trip:' + id)
      await expect(page.locator('#interest')).toHaveValue('')
      await expect(page.locator('#interest option[value="trip:' + id + '"]')).toHaveCount(0)
      await page.goto('/book/' + id + '?signIn=1')
      await expect(page).toHaveURL(/\/myokim$/)
    }
  } finally {
    try {
      await pool.query('delete from bookings where id=$1',[id])
      await pool.query('delete from trip_deposits where trip_id=$1',[id])
      await pool.query('delete from trips where id=$1',[id])
      await pool.query('delete from policy_versions where id=any($1)',[[id+'terms',id+'refund',id+'privacy']])
    } finally { await pool.end() }
  }
})
