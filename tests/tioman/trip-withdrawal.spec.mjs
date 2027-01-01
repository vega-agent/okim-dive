import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'

for (const width of [390, 1280]) for (const locale of ['en', 'zh']) {
  const zh = locale === 'zh'
  const cancel = (width === 390) === zh
  const status = cancel ? 'cancelled' : 'completed'
  test(status + ' trip disappears from shared links and stays in private history ' + locale + ' ' + width, async ({ page, browser, baseURL }) => {
    const pool = await openTiomanBrowserDb()
    const tx = await pool.connect()
    const id = 'withdraw-' + randomUUID()
    const viewport = { width, height: 844 }
    const portal = await browser.newPage({ baseURL, viewport })
    const member = await browser.newPage({ baseURL, viewport })
    const sessions = []
    try {
      await page.setViewportSize(viewport)
      for (const p of [page, portal, member]) await p.addInitScript(lang => localStorage.setItem('okim-language', lang), locale)
      sessions.push(await openTiomanSession(portal))
      const diver = await openTiomanSession(member, 'customer')
      sessions.push(diver)
      console.log('Trip, booking, payment and invoice', id, 'sessions', sessions.map(s => s.userId))
      await tx.query('begin')
      await tx.query("update customers set name='May Tan' where id=$1", [diver.customerId])
      await tx.query(`insert into trips (id,slug,title_en,title_zh,published,status,price_amount,deposit_value,travel_start,travel_end)
        values ($1,$1,'Sunlit Reef','阳光礁',true,'departed',100,100,current_date-5,current_date-1)`, [id])
      await tx.query(`insert into bookings (id,customer_id,product_id,currency,original_price_amount,departure_timezone,status,declarations)
        values ($1,$2,$1,'MYR',100,'Asia/Kuala_Lumpur',$3,'{}')`, [id, diver.customerId, cancel ? 'confirmed' : 'completed'])
      await tx.query("insert into invoices(id,booking_id,number) values($1,$1,$1)", [id])
      await tx.query(`insert into booking_stages(id,booking_id,position,kind,amount,due_date)
        values ($1,$1,1,'deposit',100,current_date-10),($2,$1,3,'final',0,null)`, [id, id + '-final'])
      const snapshot = {
        schemaVersion: 1, bookingId: id, amountMinor: 10000, grossReceivedMinor: 10000, netReceivedMinor: 10000,
        refundedMinor: 0, outstandingMinor: 0, kind: 'received', currency: 'MYR', recordedAt: new Date().toISOString(),
        paidOn: '2026-01-01', allocations: [{ position: 1, kind: 'deposit', amountMinor: 10000 }],
      }
      await tx.query(`insert into payments(id,booking_id,kind,currency,amount,verified_at,receipt_no,receipt_snapshot)
        values ($1,$1,'deposit','MYR',100,now(),$1,$2)`, [id, snapshot])
      await tx.query('insert into payment_allocations(payment_id,stage_id,amount) values ($1,$1,100)', [id])
      await tx.query('commit')

      const title = zh ? '阳光礁' : 'Sunlit Reef'
      await page.goto('/trips/' + id)
      await expect(page.locator('h1')).toHaveText(title)
      await portal.goto('/portal')
      await portal.locator('#portal-tab-trips').click()
      await portal.locator('.portal-past-trips > summary').click()
      const card = portal.locator('#trip-' + id)
      const action = cancel ? (zh ? '取消行程' : 'Cancel trip') : (zh ? '结束行程' : 'Close trip')
      await card.getByRole('button', { name: action, exact: true }).click()
      const dialog = portal.locator('dialog[open]')
      if (cancel) {
        await dialog.locator('[name=reason]').fill('Weather')
        await dialog.locator('[name=confirm]').check()
      }
      await dialog.getByRole('button', { name: cancel ? (zh ? '取消此行程' : 'Cancel this trip') : action, exact: true }).click()
      await expect(dialog).toHaveCount(0)
      const state = (await tx.query('select status,published from trips where id=$1', [id])).rows[0]
      expect(state).toEqual({ status, published: false })
      await expect(card.locator('.portal-trip-head h3')).toHaveText(title)
      await expect(card.getByRole('button', { name: zh ? '取消行程' : 'Cancel trip', exact: true })).toHaveCount(0)
      await expect(card.getByRole('button', { name: zh ? '复制' : 'Duplicate' })).toBeVisible()
      await member.goto('/myokim')
      await member.locator('#my-tab-past').click()
      const history = member.locator('.my-past-row').filter({ hasText: id })
      await expect(history).toContainText(title)
      const documentPath = (cancel ? '/receipt/' : '/invoice/') + id
      await history.locator('a[href="' + documentPath + '"]').click()
      await expect(member.locator('.invoice-doc')).toContainText(id)
      await portal.goto(documentPath)
      await expect(portal.locator('.invoice-doc')).toContainText(id)
      await page.goto(documentPath)
      await expect(page.locator('.invoice-doc')).toHaveCount(0)

      for (const path of ['/trips/' + id, '/book/' + id, '/trips/unknown-' + id, '/book/unknown-' + id]) {
        const response = await page.goto(path)
        expect(response.status()).toBe(404)
        expect(await response.text()).not.toMatch(/Sunlit Reef|阳光礁/)
        await expect(page.locator('h1')).toHaveText(zh ? /行程.*无法查看/ : /trip.*unavailable/i)
        const link = page.locator('main a')
        await expect(link).toHaveAttribute('href', '/trips')
        await expect(link).toHaveText(zh ? /行程/ : /trips/i)
        await expect(link).toBeInViewport()
        await expect(page.locator('main form, main button')).toHaveCount(0)
        if (!zh) expect(await page.locator('main').innerText()).not.toMatch(/\p{Script=Han}/u)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
        expect(await page.locator('footer').evaluate(el => el.getBoundingClientRect().bottom >= innerHeight)).toBe(true)
        if (!path.includes('unknown')) await page.screenshot({ path: test.info().outputPath(path.split('/')[1] + '.png') })
      }
      await page.locator('main a').click()
      await expect(page).toHaveURL(baseURL + '/trips')
      await expect(page.locator('main')).not.toContainText(title)
    } finally {
      try {
        await tx.query('rollback')
        await tx.query('begin')
        await tx.query("delete from audit_log where entity_id=$1 and entity in ('trip','booking')", [id])
        await tx.query('delete from payment_allocations where payment_id=$1', [id])
        for (const table of ['invoices','payments','booking_stages']) await tx.query('delete from '+table+' where booking_id=$1', [id])
        await tx.query('delete from bookings where id=$1', [id])
        await tx.query('delete from trips where id=$1', [id])
        await tx.query('commit')
      } finally {
        tx.release()
        await Promise.all([...sessions.map(s => s.cleanup()), pool.end(), portal.close(), member.close()])
      }
    }
  })
}
