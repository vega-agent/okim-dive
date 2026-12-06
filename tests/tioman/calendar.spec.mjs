import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'

test('trip editor shows the conflicting assignment and dates in the active language', async ({page},testInfo) => {
  const viewer = await openTiomanSession(page)
  const pool = await openTiomanBrowserDb()
  const id = 'calendar-browser-' + randomUUID()
  try {
    await pool.query(`insert into trips (id,slug,status,published,price_amount,deposit_value,balance_due_date,
      travel_start,travel_end,title_en,title_zh,location_en,location_zh,summary_en,summary_zh,
      highlights_en,highlights_zh,itinerary_en,itinerary_zh,included_en,included_zh)
      values ($1,$1,'draft',false,300,150,'2095-05-04','2095-05-09T18:00:00','2095-05-13T20:00:00','Sipadan','诗巴丹',
      'Sipadan','诗巴丹','Trip','行程','["Reef"]','["珊瑚礁"]','["Dive"]','["潜水"]','["Boat"]','["船"]')`,[id])
    await pool.query("insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values($1,$1,0,150,'2095-05-02',8)",[id])
    await pool.query(`insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity)
      select $1,'fun_dive',id,'Test shop','2095-05-14','2095-05-15',2 from tioman_instructors where is_iris`,[id])
    await pool.query(`insert into tioman_parties(id,activity_id,organiser_name,organiser_phone,intake_channel)
      values($1,$1,'Test diver','000','walk_in')`,[id])
    await page.goto('/portal/trips/'+id)
    await expect(page.locator('input[name=travelStart]')).toHaveValue('2095-05-10')
    await expect(page.locator('input[name=travelEnd]')).toHaveValue('2095-05-14')
    await page.getByRole('button',{name:'Open for booking',exact:true}).click()
    const message = page.locator('main').getByRole('alert')
    await expect(message).toContainText('Tioman activity')
    await expect(message).toContainText('2095-05-14')
    expect(await message.innerText()).not.toMatch(/[\u3400-\u9fff]/)
    await expect(message).toBeFocused()
    await page.screenshot({path:testInfo.outputPath('trip-calendar-desktop.png')})
    await page.setViewportSize({width:390,height:844})
    await page.getByRole('button',{name:'Open for booking',exact:true}).press('Enter')
    await expect(message).toBeFocused()
    await expect(message).toBeInViewport()
    await page.screenshot({path:testInfo.outputPath('trip-calendar-mobile-en.png')})
    await page.setViewportSize({width:1280,height:800})
    await page.locator('[data-lang-toggle]').click()
    await expect(message).toContainText('刁曼岛活动')
    await page.screenshot({path:testInfo.outputPath('trip-calendar-desktop-zh.png')})
    await page.setViewportSize({width:390,height:844})
    await page.getByRole('button',{name:'开放预订',exact:true}).press('Enter')
    await expect(message).toContainText('刁曼岛活动')
    await expect(message).toBeFocused()
    await page.screenshot({path:testInfo.outputPath('trip-calendar-mobile.png')})
    expect((await pool.query('select published from trips where id=$1',[id])).rows[0].published).toBe(false)
  } finally {
    await pool.query('delete from audit_log where actor_user_id=$1',[viewer.userId])
    for (const table of ['tioman_parties','tioman_activities','trip_deposits','trips']) {
      await pool.query('delete from '+table+' where id=$1',[id])
    }
    await pool.end()
    await viewer.cleanup()
  }
})
