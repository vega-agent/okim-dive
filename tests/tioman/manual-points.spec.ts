import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

for (const width of [390, 1280]) {
  for (const locale of ['en', 'zh']) {
    test(`Iris awards selected members and the diver sees a private receipt ${locale} ${width}`, async ({
      page,
      browser,
    }, info) => {
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const pool = await openTiomanBrowserDb()
      const iris = await openTiomanSession(page, 'instructor', true)
      const diverPage = await browser.newPage({
        baseURL: process.env.TIOMAN_BASE_URL,
        viewport: { width, height: 850 },
      })
      const diver = await openTiomanSession(diverPage, 'customer')
      const prefix = 'award-test-' + randomUUID()
      const reason = 'Private adjustment ' + randomUUID()
      const peerPage =
        width === 1280 && locale === 'en'
          ? await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
          : null
      const peer = peerPage ? await openTiomanSession(peerPage, 'customer') : null
      const names = Array.from({ length: 22 }, (_, i) => 'Reef member ' + String(i + 1).padStart(2, '0'))
      const ids = names.map((_, i) => prefix + '-' + i)
      const emails = ids.map((id) => id + '@example.com')
      const zh = locale === 'zh'
      const singleRecipient = zh && width === 390
      const expectedTotal = singleRecipient ? '100' : '200'
      try {
        await pool.query(
          'insert into users(id,name,email,"emailVerified") select id,name,email,now() from unnest($1::text[],$2::text[],$3::text[]) as v(id,name,email)',
          [ids, names, emails],
        )
        await pool.query(
          'insert into customers(id,user_id,name,email) select id,id,name,email from users where id=any($1)',
          [ids],
        )
        if (peer)
          await pool.query("insert into settings(key,value) values('instructor_emails',$1)", [
            { emails: [peer.email] },
          ])
        await pool.query('update customers set name=$1 where id=$2', ['Annie Leong', diver.customerId])
        for (const tab of [page, diverPage])
          await tab.addInitScript((l) => localStorage.setItem('okim-language', l), locale)
        await page.setViewportSize({ width, height: 850 })
        await page.goto('/portal')
        await page.getByRole('tab', { name: zh ? '潜水员' : 'Divers', exact: true }).click()
        const open = page.getByRole('button', { name: zh ? '发放积分' : 'Award points', exact: true })
        await expect(open).toHaveCount(1)
        await open.click()
        const dialog = page.getByRole('dialog')
        const first = dialog.getByRole('checkbox', { name: /Annie Leong/ })
        await first.focus()
        await page.keyboard.press('Space')
        await expect(first).toBeChecked()
        const listScrolls = await first.evaluate((el) => {
          for (
            let parent = el.parentElement;
            parent && parent.tagName !== 'DIALOG';
            parent = parent.parentElement
          ) {
            if (
              ['auto', 'scroll'].includes(getComputedStyle(parent).overflowY) &&
              parent.scrollHeight > parent.clientHeight
            )
              return true
          }
          return false
        })
        expect(listScrolls).toBe(true)
        const lastVisibleMember = dialog.getByRole('checkbox').last()
        await lastVisibleMember.scrollIntoViewIfNeeded()
        await first.scrollIntoViewIfNeeded()
        await expect(first).toBeChecked()
        const search = dialog.locator('input[type="search"]')
        if (width === 390 && !zh) {
          await dialog.getByRole('button', { name: 'Load more members' }).click()
        } else {
          await search.fill(names.at(-1)!)
        }
        await dialog.getByRole('checkbox', { name: /Reef member 22/ }).check()
        await search.fill(diver.email)
        await expect(first).toBeChecked()
        if (singleRecipient) {
          await dialog.getByRole('button', { name: /已选 2 位会员/ }).click()
          await dialog.getByRole('button', { name: '移除 ' + emails.at(-1), exact: true }).click()
          await dialog.getByRole('button', { name: /已选 1 位会员/ }).click()
        }
        await search.fill('')
        await expect(dialog.getByRole('checkbox', { name: /Reef member 01/ })).toBeVisible()
        await dialog.locator('input[type="number"]').fill('100')
        await dialog.locator('input[type="date"]').fill('2099-01-15')
        await dialog.locator('textarea').fill(reason)
        const submit = dialog.getByRole('button', { name: /100/ })
        await expect(submit).toBeEnabled()
        await expect(dialog).toContainText(expectedTotal)
        expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
        if (!zh) expect(await dialog.innerText()).not.toMatch(/[\u3400-\u9fff]/)
        await page.screenshot({ path: info.outputPath('award-dialog.png') })
        // Drop only the reply, after the transaction has actually reached PostgreSQL.
        if (peerPage) {
          let dropped = false
          await page.route('**/portal', async (route) => {
            if (
              dropped ||
              route.request().method() !== 'POST' ||
              !route.request().postData()?.includes(reason)
            )
              return route.continue()
            dropped = true
            const committed = await route.fetch()
            expect(committed.ok()).toBe(true)
            await route.abort('failed')
          })
          await submit.click()
          await expect(dialog.getByRole('alert')).toBeVisible()
          await expect
            .poll(
              async () => (await pool.query('select id from points_ledger where note=$1', [reason])).rowCount,
            )
            .toBe(2)
          const browserStorage = await page.evaluate(() => JSON.stringify(sessionStorage))
          expect(browserStorage).not.toContain(reason)
          expect(browserStorage).not.toContain(diver.customerId)
          // The original selection can no longer be reconstructed from the picker.
          await pool.query('update users set "emailVerified"=null where id=$1', [ids.at(-1)])
          await page.reload()
          await page.getByRole('tab', { name: 'Divers', exact: true }).click()
          await open.click()
        } else {
          await submit.click()
        }
        await expect(page.getByRole('status').filter({ hasText: expectedTotal }).first()).toBeVisible()
        const awards = await pool.query(
          "select customer_id,points,note,expires_at from points_ledger where type='manual' and customer_id=any($1)",
          [[...ids, diver.customerId]],
        )
        expect(awards.rows.map((row) => row.customer_id).sort()).toEqual(
          singleRecipient ? [diver.customerId] : [ids.at(-1), diver.customerId].sort(),
        )
        for (const award of awards.rows) {
          expect(award.points).toBe(100)
          expect(award.note).toBe(reason)
        }
        const memberResponse = await diverPage.goto('/myokim')
        const memberPayload = await memberResponse!.text()
        expect(memberPayload).not.toContain(reason)
        expect(memberPayload).not.toContain(emails.at(-1)!)
        expect(memberPayload).not.toContain(names.at(-1)!)
        expect(memberPayload).not.toContain('manual-points:')
        await diverPage.locator('#my-tab-points').click()
        const panel = diverPage.locator('#my-panel-points')
        await expect(panel.locator('.my-stat-value').last()).toHaveText('100')
        const awardRow = panel.getByRole('row').filter({ hasText: '+100' })
        await expect(awardRow).toContainText(zh ? '手动发放' : 'Manual award')
        await expect(awardRow.locator('.my-expiry')).toContainText(zh ? '2099年1月15日' : '15 Jan 2099')
        if (!zh) expect(await panel.innerText()).not.toMatch(/[\u3400-\u9fff]/)
        await diverPage.screenshot({ path: info.outputPath('member-award.png') })
        if (peerPage) {
          const peerResponse = await peerPage.goto('/portal')
          await expect(peerPage.locator('#portal-tab-money')).toBeVisible()
          await expect(peerPage.getByRole('tab', { name: 'Divers', exact: true })).toHaveCount(0)
          expect(await peerResponse!.text()).not.toContain(reason)
        }
        await page.reload()
        await page.locator('#portal-tab-money').click()
        const ledger = page.locator('details#points')
        if (!(await ledger.evaluate((el) => el.hasAttribute('open')))) await ledger.locator('summary').click()
        await expect(ledger.getByText(reason, { exact: false }).first()).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      } finally {
        await pool.query('delete from points_ledger where customer_id=any($1)', [[...ids, diver.customerId]])
        await pool.query('delete from audit_log where actor_user_id=$1', [iris.userId])
        await pool.query('delete from customers where id=any($1)', [ids])
        await pool.query('delete from users where id=any($1)', [ids])
        if (peer) {
          await pool.query(
            "delete from settings where key='instructor_emails' and value::jsonb->'emails' @> $1::jsonb",
            [JSON.stringify([peer.email])],
          )
          await peer.cleanup()
          await peerPage!.close()
        }
        await pool.end()
        await diver.cleanup()
        await diverPage.close()
        await iris.cleanup()
      }
    })
  }
}
