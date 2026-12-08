import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'

for (const locale of ['en', 'zh']) {
  for (const width of [390, 1280]) {
    test(`Iris allocates places and an organiser submits privately ${locale} ${width}`, async ({ page, browser, baseURL }, info) => {
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const viewer = await openTiomanSession(page, 'instructor', true)
      const pool = await openTiomanBrowserDb()
      const guest = await browser.newContext({ baseURL, viewport: { width, height: 844 } })
      const organiser = await guest.newPage()
      const t = (en: string, zh: string) => locale === 'en' ? en : zh
      const group = 'Roster fixture ' + randomUUID()
      try {
        await page.setViewportSize({ width, height: 844 })
        await page.goto('/portal')
        if (locale === 'zh') await page.locator('[data-lang-toggle]').click()
        const panel = page.locator('#tioman-bookings')
        await page.getByRole('button', { name: t('New Tioman booking', '新增刁曼岛预订'), exact: true }).click()
        const dialog = page.getByRole('dialog')
        await dialog.locator('[name=organiserName]').fill(group)
        await dialog.locator('[name=organiserPhone]').fill('+60123456789')
        await dialog.locator('[name=entryMode]').selectOption('organiser')
        await dialog.locator('[name=capacity]').fill('5')
        await dialog.locator('[name=startDay]').fill('2092-03-12')
        await dialog.locator('[name=endDay]').fill('2092-03-13')
        await dialog.locator('[name=shop]').fill('Fixture shop')
        await dialog.locator('[name=participantName]').fill('First guest')
        await dialog.locator('[name=participantPrice]').fill('200')
        await dialog.getByRole('button', { name: t('Add another place', '再加一个名额') }).click()
        await dialog.locator('[name=participantPrice]').nth(1).fill('300')
        await dialog.locator('[name=participantDeposit]').nth(1).fill('80')
        await dialog.locator('[name=instructorConfirmed]').check()
        await dialog.locator('[name=shopConfirmed]').check()
        await dialog.locator('[name=deadline]').fill('2092-03-01')
        await dialog.locator('[name=shopHoldGranted]').check()
        await dialog.getByRole('button', { name: t('Save booking', '保存预订'), exact: true }).click()
        await expect(dialog).toHaveCount(0)
        const party = panel.locator('.tioman-party').filter({ hasText: group }).first()
        const share = party.locator('input[readonly]').first()
        await party.locator('summary').filter({ hasText: t('Organiser roster link', '联系人专用名单链接') }).click()
        await expect(share).toBeVisible()
        const link = new URL(await share.inputValue(), baseURL)
        expect(link.pathname).toBe('/tioman/roster')
        expect(link.hash.length).toBeGreaterThan(40)
        await share.scrollIntoViewIfNeeded()
        await page.screenshot({ path: info.outputPath('portal.png'), mask: [share] })
        const urls: string[] = []
        organiser.on('request', req => urls.push(req.url()))
        const response = await organiser.goto(link.toString())
        expect(response?.headers()['referrer-policy']).toBe('no-referrer')
        if (locale === 'zh') await organiser.locator('[data-lang-toggle]').click()
        const form = organiser.locator('[data-roster-status="open"]')
        const places = form.locator('fieldset[data-place]')
        await expect(places).toHaveCount(2)
        await expect(places.first()).toContainText('200.00')
        await expect(places.nth(1)).toContainText('300.00')
        await expect(places.nth(1)).toContainText('80.00')
        await expect(places.first().locator('input[name=name]')).toHaveValue('First guest')
        await places.first().locator('input[name=email]').fill('first-roster@example.com')
        await places.nth(1).locator('input[name=name]').fill('Second guest')
        await places.nth(1).locator('input[name=email]').fill('second-roster@example.com')
        if (locale === 'en') expect(await form.innerText()).not.toMatch(/[\u3400-\u9fff]/)
        expect(await organiser.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await organiser.screenshot({ path: info.outputPath('organiser.png'), fullPage: true })
        await form.locator('button[type=submit]').click()
        await expect(organiser.locator('[data-roster-status="submitted"]')).toBeVisible()
        expect(urls.some(url => url.includes(link.hash.slice(1)))).toBe(false)
        await page.reload()
        if (!(await panel.evaluate(node => (node as HTMLDetailsElement).open))) await panel.locator(':scope > summary').click()
        await expect(party).toContainText('first-roster@example.com')
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

        if (locale === 'en' && width === 1280) {
          await party.getByRole('button', { name: 'Add places', exact: true }).click()
          await dialog.locator('[name=participantPrice]').fill('200')
          await dialog.locator('[name=deadline]').fill('2092-03-02')
          await dialog.locator('[name=extraSpace]').check()
          await dialog.getByRole('button', { name: 'Add places', exact: true }).click()
          await expect(dialog).toHaveCount(0)
          await expect(share).not.toHaveValue(link.toString())
          await organiser.reload()
          await expect(organiser.locator('[data-roster-status="unavailable"]')).toBeVisible()
          await organiser.goto(new URL(await share.inputValue(), baseURL).toString())
          await expect(form.locator('li[data-confirmed-diver]')).toHaveCount(2)
          await expect(form.locator('li[data-confirmed-diver]').first()).toContainText('First guest')
          await expect(form.locator('input[name=name]')).toHaveCount(1)
          // Zero-point completions have no claim editor. Iris can still correct the booking contact.
          await pool.query(`INSERT INTO tioman_entitlements(id,participant_id,completed_at,basis,award_points)
            SELECT $1,d.id,now(),'{}',0 FROM tioman_participants d JOIN tioman_activities a ON a.id=d.activity_id
            WHERE d.email='first-roster@example.com' AND a.instructor_confirmed_by=$2`, [randomUUID(), viewer.userId])
          await page.reload()
          if (!(await panel.evaluate(node => (node as HTMLDetailsElement).open))) await panel.locator(':scope > summary').click()
          const diver = party.locator('li').filter({ hasText: 'first-roster@example.com' })
          await diver.getByRole('button', { name: 'Correct diver details' }).click()
          await expect(dialog.locator('[name=email]')).toBeEditable()
          await dialog.locator('[name=email]').fill('corrected-roster@example.com')
          await dialog.getByRole('button', { name: /save/i }).click()
          await expect(dialog).toHaveCount(0)
          await expect(party).toContainText('corrected-roster@example.com')
        }
      } finally {
        await guest.close()
        const conn = await pool.connect()
        try {
          await conn.query('begin')
          const activities = await conn.query('select id from tioman_activities where instructor_confirmed_by=$1', [viewer.userId])
          const ids = activities.rows.map((row: { id: string }) => row.id)
          await conn.query('delete from tioman_roster_places where party_id in (select id from tioman_parties where activity_id=any($1))', [ids])
          await conn.query('delete from tioman_entitlements where participant_id in (select id from tioman_participants where activity_id=any($1))', [ids])
          for (const table of ['tioman_mutations', 'tioman_participants', 'tioman_parties', 'tioman_rosters']) {
            await conn.query('delete from ' + table + ' where activity_id=any($1)', [ids])
          }
          await conn.query('delete from tioman_activities where id=any($1)', [ids])
          await conn.query('delete from audit_log where actor_user_id=$1 or meta->>\'activityId\'=any($2)', [viewer.userId, ids])
          await conn.query('commit')
        } catch (error) {
          await conn.query('rollback')
          throw error
        } finally {
          conn.release()
          await pool.end()
          await viewer.cleanup()
        }
      }
    })
  }
}
