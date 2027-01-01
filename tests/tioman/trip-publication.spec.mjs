import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'

async function checkSlowSettingsLoad(page) {
  const scripts = '**/_next/static/**/*.js*'
  const end = page.locator('[name=travelEnd]')
  const publish = page.locator('button[name=state][value=open]')
  let resume
  const paused = new Promise(resolve => { resume = resolve })
  const hold = async route => { await paused; await route.continue() }
  await page.route(scripts, hold)
  try {
    await page.reload({ waitUntil: 'commit' })
    await end.waitFor({ state: 'visible' })
    // A pre-load edit must never become the comparison value for this revision.
    await end.evaluate(input => input.focus())
    await expect(end).not.toBeFocused()
    await expect(publish).toHaveCount(0)
  } finally {
    resume()
    await page.waitForLoadState('load')
    await page.unroute(scripts, hold)
  }
  await expect(publish).toBeEnabled()
  const saved = await end.inputValue()
  await end.fill('2098-05-07')
  await expect(publish).toBeDisabled()
  await end.fill(saved)
  await expect(publish).toBeEnabled()
}

async function checkUnsavedSettings(page, zh, saved, capture) {
  const publish = page.locator('button[name=state][value=open]')
  const title = page.locator('#trip-title-zh')
  const end = page.locator('[name=travelEnd]')
  const price = page.locator('[name=priceAmount]')
  const dialog = page.locator('dialog[open]')
  const unpublish = zh ? '取消发布' : 'Unpublish'
  const draft = zh ? '回到草稿' : 'Back to draft'
  const navButton = name => page.locator('.trip-editor-nav').getByRole('button', { name, exact: true })
  const warning = zh ? /未保存.*丢失|放弃.*未保存/ : /unsaved.*lost|discard.*unsaved/i
  const checkDiscard = async (action, screenshot) => {
    await navButton(action).click()
    await expect(dialog).toBeVisible()
    expect.soft(await dialog.innerText()).toMatch(warning)
    if (!zh) expect(await dialog.innerText()).not.toMatch(/\p{Script=Han}/u)
    await capture(page, screenshot)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  const live = await saved()
  await title.fill('')
  await checkDiscard(unpublish, 'dirty-unpublish')
  await expect(title).toHaveValue('')
  expect(await saved()).toEqual(live)
  await navButton(unpublish).click()
  await dialog.getByRole('button', { name: unpublish, exact: true }).click()
  await expect(publish).toBeEnabled()
  await expect(title).toHaveValue('阳光礁')
  expect(await saved()).toEqual({ ...live, published: false })
  const action = live.status === 'open' ? (zh ? '开放预订' : 'Open for booking') : (zh ? '发布行程' : 'Publish listing')
  await expect(publish).toHaveAccessibleName(action)

  await end.fill('2098-05-03')
  await checkDiscard(draft, 'dirty-draft')
  await expect(end).toHaveValue('2098-05-03')
  await expect(publish).toBeDisabled()
  await end.fill('2098-05-01')
  await expect(publish).toBeEnabled()
  await page.getByRole('button', { name: zh ? '添加第二笔订金' : 'Add second deposit' }).click()
  await expect(publish).toBeDisabled()
  await page.getByRole('button', { name: zh ? '移除第二笔订金' : 'Remove second deposit' }).click()
  await expect(publish).toBeEnabled()
  await page.locator('.translate-field').filter({ has: title }).locator('button').click()
  await expect(title).toHaveValue('新行程')
  await expect(publish).toBeDisabled()
  await title.fill('阳光礁')
  await expect(publish).toBeEnabled()

  // A browser fill without an input event must still be caught on submit.
  await end.evaluate(input => { input.value = '2098-05-03' })
  await publish.click()
  await expect(publish).toBeDisabled()
  await expect(end).toHaveValue('2098-05-03')
  await end.fill('2098-05-01')
  await expect(publish).toBeEnabled()
  await price.evaluate(input => input.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await price.fill('120')
  await expect(publish).toBeDisabled()
  const hint = page.locator('.trip-editor-head').getByRole('status')
  await expect(hint).toContainText(zh ? /保存.*发布/ : /save.*publish/i)
  await expect(hint).toBeInViewport()
  await expect(publish).toHaveAccessibleName(action + ' — ' + await hint.innerText())
  if (!zh) expect(await page.locator('main').innerText()).not.toMatch(/\p{Script=Han}/u)
  await capture(page, 'save-first')
  expect(await saved()).toEqual({ ...live, published: false })
  await page.locator('[name=balanceDueDate]').fill('2098-04-15')
  await page.locator('#dive-site-en').fill('Sunlit Reef')
  await page.locator('button[form="trip-settings-form"]').click()
  await expect(publish).toBeEnabled()
  await expect(hint).toHaveCount(0)
  expect(await saved()).toEqual({ ...live, published: false, price_amount: '120.00' })
  const site = page.locator('#dive-site-zh')
  await page.locator('.translate-field').filter({ has: site }).locator('button').click()
  await expect(site).toHaveValue('新行程')
  await expect(publish).toBeDisabled()
  await site.fill('')
  await expect(publish).toBeEnabled()
  await publish.click()
  await expect(navButton(unpublish)).toBeEnabled()
  expect(await saved()).toEqual({ ...live, price_amount: '120.00' })

  await price.fill('130')
  await navButton(draft).click()
  await expect(dialog).toContainText(warning)
  await dialog.getByRole('button', { name: draft, exact: true }).click()
  await expect(publish).toBeEnabled()
  await expect(price).toHaveValue('120.00')
  expect(await saved()).toEqual({ ...live, published: false, status: 'draft', price_amount: '120.00' })
  await price.fill('150')
  await expect(publish).toBeDisabled()
}

for (const width of [390, 1280]) for (const locale of ['en', 'zh']) {
  test('instructor keeps rejected edits and reloads before overwriting ' + locale + ' ' + width, async ({ page }) => {
    const db = await openTiomanBrowserDb()
    const id = 'publication-' + randomUUID()
    const zh = locale === 'zh'
    const path = '/portal/trips/' + id
    const other = await page.context().newPage()
    const alert = p => p.locator('main').getByRole('alert')
    const save = (p, form) => p.locator('button[form="trip-' + form + '-form"]').click()
    const capture = async (p, name) => {
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      const file = test.info().outputPath(name + '.png')
      await p.mouse.move(0, 0)
      await p.screenshot({ path: file, animations: 'disabled' })
      console.log(file)
    }
    let session
    try {
      for (const p of [page, other]) {
        await p.setViewportSize({ width, height: 844 })
        await p.addInitScript(lang => localStorage.setItem('okim-language', lang), locale)
      }
      session = await openTiomanSession(page)
      console.log('Publication trip and instructor', id, session.userId)
      await db.query(`insert into trips (id,slug,title_en,title_zh,location_en,location_zh,summary_en,summary_zh,
        highlights_en,highlights_zh,itinerary_en,itinerary_zh,included_en,included_zh,
        published,status,price_amount,deposit_value,travel_start,travel_end)
        values ($1,$1,'Sunlit Reef','阳光礁','Malaysia','马来西亚','A reef','珊瑚礁',
        '["Reef"]','["珊瑚礁"]','["Day one"]','["第一天"]','["Guide"]','["向导"]',
        true,$2,100,100,'2098-05-01','2098-05-04')`, [id, width === 390 ? 'full' : 'open'])
      await db.query("insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values($1,$1,0,100,'2098-04-01',30)", [id])
      await page.goto(path + '/content')
      await other.goto(path)
      await expect(other.locator('h1')).toHaveText(zh ? '阳光礁' : 'Sunlit Reef')
      const summary = page.locator('#content-summary')
      if (zh) {
        await expect(summary).toHaveValue('A reef')
        await summary.fill('')
        await save(page, 'content')
        await expect(alert(page)).toContainText('英文')
        await capture(page, 'english-in-chinese')
        expect.soft(await alert(page).innerText()).toMatch(/英文.*简介/)
        await page.locator('.content-lang-pill').last().click()
      }
      await expect(summary).toHaveValue(zh ? '珊瑚礁' : 'A reef')
      await capture(page, 'content')
      await capture(other, 'settings')
      await summary.fill('')
      await page.locator('#content-notes').fill('Keep this')
      await save(page, 'content')
      await expect(alert(page)).toContainText(zh ? /中文.*简介/ : /English.*summary/)
      await expect(alert(page)).toBeInViewport()
      await expect(page.locator('#content-notes')).toHaveValue('Keep this')
      await expect(summary).toHaveValue('')
      await capture(page, 'blocked')
      if (!zh) expect(await page.locator('main').innerText()).not.toMatch(/\p{Script=Han}/u)
      await summary.fill(zh ? '新的珊瑚礁' : 'A new reef')
      await save(page, 'content')
      await expect(alert(page)).toHaveCount(0)
      const saved = async () => (await db.query('select summary_en,summary_zh,title_en,title_zh,price_amount,published,status from trips where id=$1',[id])).rows[0]
      expect((await saved())[zh ? 'summary_zh' : 'summary_en']).toBe(zh ? '新的珊瑚礁' : 'A new reef')
      const unpublish = zh ? '取消发布' : 'Unpublish'
      const dialog = other.locator('dialog[open]')
      await other.locator('#trip-title-en').fill('Retry title')
      await save(other, 'settings')
      await expect(alert(other)).toContainText(zh ? /重新加载/ : /reload/i)
      await expect(other.locator('#trip-title-en')).toHaveValue('Retry title')
      await capture(other, 'stale')
      expect((await saved()).title_en).toBe('Sunlit Reef')
      await other.getByRole('button', { name: unpublish, exact: true }).click()
      const response = other.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith(path))
      await dialog.getByRole('button', { name: unpublish, exact: true }).click()
      await response
      await expect(alert(other)).toContainText(zh ? /重新加载/ : /reload/i)
      expect((await saved()).published).toBe(true)
      await other.reload()
      await other.locator('#trip-title-en').fill('Retry title')
      await other.locator('#trip-title-zh').fill('')
      await save(other, 'settings')
      await expect(alert(other)).toContainText(zh ? /中文.*标题/ : /Chinese.*title/)
      await capture(other, 'settings-blocked')
      await expect(other.locator('#trip-title-en')).toHaveValue('Retry title')
      await other.locator('#trip-title-zh').fill('阳光礁')
      const end = other.locator('input[name=travelEnd]')
      await end.fill('2098-04-30')
      await save(other, 'settings')
      await expect(alert(other)).not.toContainText(zh ? /中文.*标题/ : /Chinese.*title/)
      await capture(other, 'date-order')
      await expect(alert(other)).toContainText(zh ? /结束日期.*出发日期/ : /return.*departure/i)
      await expect(alert(other)).not.toContainText(zh ? /重新加载/ : /reload/i)
      await expect(other.locator('#trip-title-en')).toHaveValue('Retry title')
      await expect(end).toHaveValue('2098-04-30')
      await end.fill('2098-05-01')
      await save(other, 'settings')
      await expect(alert(other)).toHaveCount(0)
      expect((await saved()).title_en).toBe('Retry title')
      await expect(end).toHaveValue('2098-05-01')
      await summary.fill('Stale summary')
      await save(page, 'content')
      await expect(alert(page)).toContainText(zh ? /重新加载/ : /reload/i)
      await expect(summary).toHaveValue('Stale summary')
      await other.getByRole('button', { name: unpublish, exact: true }).click()
      await expect(dialog).not.toContainText(zh ? /未保存/ : /unsaved/i)
      await capture(other, 'unpublish')
      await dialog.getByRole('button', { name: unpublish, exact: true }).click()
      await expect(other.locator('.trip-editor-title')).toContainText(zh ? '未发布' : 'Unpublished')
      expect(await saved()).toMatchObject({ published: false, status: width === 390 ? 'full' : 'open' })
      if (width === 390) await checkSlowSettingsLoad(other)
      await other.locator('button[name=state][value=open]').click()
      await expect(other.locator('.trip-editor-title')).toContainText(width === 390 ? (zh ? '已满员' : 'Full') : (zh ? '开放预订' : 'Open for booking'))
      expect(await saved()).toMatchObject({ published: true, status: width === 390 ? 'full' : 'open' })
      if (width === 390 && zh) await db.query("update trips set status='departed' where id=$1", [id])
      await other.addInitScript(() => {
        Object.defineProperty(window, 'Translator', { value: {
          availability: async () => 'available',
          create: async () => ({ translate: async () => '新行程' }),
        } })
      })
      await other.reload()
      await checkUnsavedSettings(other, zh, saved, capture)
      await db.query('update trips set published=true,status=$2 where id=$1', [id, zh ? 'cancelled' : 'completed'])
      for (const p of [other, page]) {
        await p.reload()
        await expect(p.locator('.trip-editor-title')).toContainText(zh ? '已取消' : 'Completed')
        await expect(p.locator('.trip-editor-actions-nav')).toHaveCount(0)
        await expect(p.locator(p === page ? '#content-summary' : '#trip-title-en')).toBeDisabled()
        await expect(p.locator('a[href$="/messages"]')).toBeVisible()
        if (!zh) expect(await p.locator('main').innerText()).not.toMatch(/\p{Script=Han}/u)
        await capture(p, p === page ? 'history-content' : 'history-settings')
      }
    } finally {
      try {
        await db.query("delete from audit_log where entity_id=$1 and entity='trip'", [id])
        await db.query('delete from trip_deposits where trip_id=$1', [id])
        await db.query('delete from trips where id=$1', [id])
      } finally {
        await Promise.all([session?.cleanup(), db.end(), other.close()])
      }
    }
  })
}
