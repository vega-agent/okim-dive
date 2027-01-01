import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { fingerprints, originalTables } from '../support/tioman-migration.cjs'

const privateData = /ONLY-IRIS|statementLine|statementPeriod|bank-evidence:|cash-evidence:|previewToken|payment-correction:/i
async function visit(page: Page, path: string) {
  const response = await page.goto(path)
  const html = (await response!.text()).replaceAll('\\"', '"')
  expect(html).not.toMatch(privateData)
  expect(html).not.toMatch(/"month":"2025-01"|"line":27|"ending":"IS-A"/)
  return page.locator('main')
}

for (const locale of ['en', 'zh'])
  for (const width of [390, 1280]) {
    test('review, correct and protect both receipts ' + locale + ' ' + width, async ({ page, browser }, info) => {
      expect(process.env.TIOMAN_REHEARSAL).toBe('migrated')
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const pool = await openTiomanBrowserDb()
      const tx = await pool.connect()
      const tables = await originalTables(tx)
      const before = await fingerprints(tx, tables)
      const id = 'correction-' + randomUUID(),
        a = 'BKG-A-' + id.slice(-6),
        b = 'BKG-B-' + id.slice(-6)
      const guest = 'BKG-G-' + id.slice(-6)
      const other = async () => browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL, viewport: { width, height: 844 } })
      const amy = await other(),
        ben = await other(),
        staff = await other()
      const sessions: Awaited<ReturnType<typeof openTiomanSession>>[] = []
      const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
      const title = t('Correct payment', '更正收款')
      const dialog = page.locator('dialog[open]')
      const field = (name: string) => dialog.locator('[name=' + name + ']')
      const button = (name: string) => dialog.getByRole('button', { name, exact: true })
      const review = button(t('Review changes', '核对更改'))
      const save = button(t('Save correction', '保存更正'))
      const record = t('Record payment', '登记收款')
      const close = button(t('Close', '关闭'))
      async function inspect(name: string) {
        const body = dialog.locator('.portal-dialog-body')
        if (name === 'all-matches') await field('distinctFrom').evaluate((e) => e.scrollIntoView({ block: 'center' }))
        else if (name.endsWith('impact'))
          await dialog.locator('.correction-review').evaluate((e) => e.scrollIntoView({ block: 'start' }))
        else await body.evaluate((e) => (e.scrollTop = 0))
        expect(await body.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        if (locale === 'en') expect(await page.locator('main').innerText()).not.toMatch(/[\u3400-\u9fff]/)
        const path = info.outputPath(name + '.png')
        await page.screenshot({ path })
        console.log(path)
      }
      let seeded = false
      try {
        for (const p of [page, amy, ben, staff]) {
          await p.setViewportSize({ width, height: 844 })
          await p.addInitScript((lang) => localStorage.setItem('okim-language', lang), locale)
          sessions.push(await openTiomanSession(p, p === page ? 'instructor' : 'customer', p === page))
        }
        const [iris, first, second, instructor] = sessions
        console.log('Synthetic fixture', id, a, b, guest, ...sessions.map((s) => s.userId))
        await tx.query('begin')
        await tx.query("insert into settings(key,value) values ('instructor_emails',$1)", [{ emails: [instructor.email] }])
        await tx.query(
          `insert into trips(id,slug,title_en,title_zh,status,price_amount,deposit_value,capacity,travel_start,travel_end)
        values ($1,$1,'Island trip','海岛行程','open',1200,500,3,current_date+40,current_date+43)`,
          [id],
        )
        await tx.query(
          `insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at)
        select $1,'fun_dive',id,'Island Divers',current_date+10,current_date+11,4,$2,now(),$2,now() from tioman_instructors where is_iris`,
          [id, iris.userId],
        )
        for (const [booking, name, customer] of [
          [a, 'Amy', first.customerId],
          [b, 'Ben', second.customerId],
        ]) {
          await tx.query('update customers set name=$2 where id=$1', [customer, name])
          await tx.query(
            `insert into bookings(id,product_id,customer_id,original_price_amount,departure_timezone,currency,declarations)
            values ($1,$2,$3,1200,'Asia/Kuala_Lumpur','MYR','{}')`,
            [booking, id, customer],
          )
          await tx.query('insert into invoices(id,booking_id,number) values ($1,$1,$1)', [booking])
          await tx.query(
            `insert into booking_stages(id,booking_id,kind,position,amount,due_date) values
          ($1,$1,'deposit',1,500,current_date+5),($1||'-f',$1,'final',3,700,current_date+20)`,
            [booking],
          )
          await tx.query(
            `insert into tioman_parties(id,activity_id,organiser_name,organiser_phone,intake_channel,hold_status,shop_hold_granted,hold_deadline)
          values ($1,$2,$3,'555','walk_in','held',true,current_date+5)`,
            [booking, id, name],
          )
          await tx.query(
            `insert into tioman_participants(id,activity_id,party_id,name,price_minor,deposit_minor)
          values ($1,$2,$1,$3,100000,25000)`,
            [booking, id, 'Diver ' + name],
          )
        }
        await tx.query(
          `insert into bookings(id,product_id,guest_email,original_price_amount,departure_timezone,currency,declarations)
            values ($1,$2,$3,1200,'Asia/Kuala_Lumpur','MYR','{"name":"Guest"}')`,
          [guest, id, id + '@example.com'],
        )
        await tx.query('insert into invoices(id,booking_id,number) values ($1,$1,$1)', [guest])
        await tx.query(
          `insert into booking_stages(id,booking_id,kind,position,amount,due_date) values
        ($1,$1,'deposit',1,500,current_date+5),($1||'-f',$1,'final',3,700,current_date+20)`,
          [guest],
        )
        await tx.query('commit')
        seeded = true
        await page.goto('/portal')
        await page.locator('#requests article').filter({ hasText: a }).getByRole('button', { name: record }).click()
        await field('amount').fill('450')
        await field('paidOn').fill('2025-01-01')
        await field('receivingAccount').fill('ONLY-IRIS')
        await field('bankId').fill('ONLY-IRIS-A')
        await inspect('record-overseas')
        await button(t('Confirm payment', '确认收款')).click()
        await expect(dialog).toHaveCount(0)
        const panel = page.locator('#tioman-bookings')
        if (!(await panel.evaluate((e) => (e as HTMLDetailsElement).open))) await panel.locator(':scope > summary').click()
        await panel.getByRole('button', { name: record, exact: true }).click()
        await field('payerName').fill('Amy')
        await field('payerEmail').fill(first.email)
        await field('bankDate').fill('2025-01-01')
        await field('reference').fill('Transfer A')
        await field('total').fill('500')
        for (const name of ['Amy', 'Ben']) await dialog.getByLabel('Diver ' + name, { exact: true }).fill('250')
        await field('receivingAccount').fill('ONLY-IRIS')
        await field('bankId').fill('ONLY-IRIS-B')
        await inspect('record-tioman')
        await button(t('Save payment', '保存收款')).click()
        await expect(dialog).toHaveCount(0)
        // Rehearse a legacy receipt from before evidence linking was available.
        await tx.query(
          "delete from audit_log where entity='bank_evidence' and entity_id in (select id from tioman_transfers where activity_id=$1)",
          [id],
        )
        await tx.query(
          "update tioman_parties set hold_status='quoted',shop_hold_granted=false,hold_deadline=null where id=$1",
          [a],
        )
        await page.locator('#portal-tab-money').click()
        await page.locator('#receipts > summary').click()
        await page.locator('#tioman-documents > summary').click()
        const receipts = page.locator('#receipts'),
          docs = page.locator('#tioman-documents')
        const old = await receipts.locator('a').first().getAttribute('href')
        const prior = await docs.locator('a').first().getAttribute('href')
        const trigger = receipts.getByRole('button', { name: title, exact: true })
        await expect(trigger).toBeVisible()
        await trigger.focus()
        await page.keyboard.press('Enter')
        await expect(close).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(trigger).toBeFocused()
        await trigger.click()
        await expect(save).toHaveCount(0)
        await field('bookingId').selectOption(b)
        await field('amount').fill('500')
        await field('reason').fill('ONLY-IRIS ' + 'x'.repeat(475))
        expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
        await field('reason').fill(t('Checked the amount and diver with the payer.', '已与付款人核对金额及潜水员。'))
        await inspect('overseas')
        await review.click()
        await expect(save).toHaveCount(0)
        await field('receivingAccount').fill('ONLY-IRIS')
        await dialog.getByLabel(t('Private bank record', '内部对账凭据')).selectOption('statement')
        await field('statementPeriod').fill('2025-01')
        await field('statementLine').fill('27')
        await button(t('Link bank entry', '关联银行记录')).click()
        await expect(field('statementLine')).toHaveCount(0)
        await review.click()
        await expect(field('confirmDistinct')).toBeVisible()
        await expect(save).toBeDisabled()
        await expect(dialog).toContainText(t('Tioman', '刁曼岛'))
        await field('confirmDistinct').check()
        await field('amount').fill('501')
        await expect(save).toHaveCount(0)
        await field('amount').fill('500')
        await review.click()
        await expect(field('confirmDistinct')).not.toBeChecked()
        await field('confirmDistinct').check()
        await expect(dialog).toContainText('1200.00')
        await expect(dialog).toContainText('700.00')
        await expect(dialog).toContainText(t('Confirmed', '已确认'))
        await inspect('overseas-impact')
        await save.scrollIntoViewIfNeeded()
        expect(
          await save.evaluate((e) => {
            const r = e.getBoundingClientRect()
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === e
          }),
        ).toBe(true)
        await page.screenshot({ path: info.outputPath('overseas-confirm.png') })
        console.log(info.outputPath('overseas-confirm.png'))
        await expect(dialog.locator('a[href="' + prior + '"]')).toContainText('Amy')
        await expect(dialog).toContainText(t('line 27', '第 27 行'))
        await tx.query('update bookings set payment_revision=payment_revision+1 where id=$1', [b])
        await save.click()
        await expect(dialog.getByRole('alert')).toContainText(t('changed', '已更新'))
        await expect(save).toHaveCount(0)
        await review.click()
        await field('confirmDistinct').check()
        // Another tab reviewed Amy's RM450 before it was corrected to Ben's RM500.
        const entryTab = await page.context().newPage()
        await entryTab.setViewportSize({ width, height: 844 })
        await entryTab.goto('/portal')
        await entryTab.locator('#requests article').filter({ hasText: guest }).getByRole('button', { name: record }).click()
        const entry = entryTab.locator('dialog[open]')
        const confirmEntry = entry.getByRole('button', { name: t('Confirm payment', '确认收款') })
        await entry.locator('[name=amount]').fill('450')
        await entry.locator('[name=paidOn]').fill('2025-01-01')
        await entry.locator('[name=receivingAccount]').fill('ONLY-IRIS')
        await entry.locator('[name=bankId]').fill('ONLY-IRIS-STALE')
        await confirmEntry.click()
        await expect(entry.locator('a[href="' + old + '"]')).toBeVisible()
        await entry.locator('[name=distinctFrom]').check()
        if (locale === 'en' && width === 390) {
          // Commit the real server action, then lose its response.
          await page.route(
            '**/portal',
            async (route) => {
              if (route.request().method() !== 'POST') return route.continue()
              await route.fetch()
              await route.abort()
            },
            { times: 1 },
          )
          await save.click()
          await button(t('Retry same correction', '重试同一笔更正')).click()
        } else await save.click()
        const saved = dialog.getByText(t('Correction saved', '更正已保存'), { exact: true })
        await expect(saved).toBeVisible()
        await confirmEntry.click()
        await expect(entry.locator('[name=distinctFrom]')).toHaveCount(0)
        await expect(entry.locator('a[href="' + old + '"]')).toHaveCount(0)
        await expect(entry.getByRole('alert')).toContainText(t('Review', '核对'))
        await expect(entry.locator('[name=bankId]')).toHaveValue('ONLY-IRIS-STALE')
        await expect(confirmEntry).toBeEnabled()
        expect((await tx.query('select id from payments where booking_id=$1', [guest])).rowCount).toBe(0)
        if (locale === 'en') expect(await entry.innerText()).not.toMatch(/[\u3400-\u9fff]/)
        await entry.getByRole('alert').scrollIntoViewIfNeeded()
        await entryTab.screenshot({ path: info.outputPath('stale-match.png') })
        console.log(info.outputPath('stale-match.png'))
        await entryTab.close()
        const replacement = await dialog.locator('a[href^="/receipt/"]').first().getAttribute('href')
        await close.click()
        const correctTransfer = docs.getByRole('button', { name: title, exact: true })
        await correctTransfer.click()
        // A refreshed version must not silently authorize the old shop and roster.
        await tx.query("update tioman_activities set shop='New Divers', version=version+1 where id=$1", [id])
        await tx.query("update tioman_participants set name='Sam',email='shared@example.com' where activity_id=$1", [id])
        await tx.query("update tioman_parties set organiser_name='Same organiser' where activity_id=$1", [id])
        await field('reason').fill('Changed date')
        await field('bankDate').fill('2025-01-02')
        await review.click()
        await expect(dialog.getByRole('alert')).toBeVisible()
        await expect(review).toHaveCount(0)
        await close.click()
        await expect(page.locator('#tioman-bookings')).toContainText('New Divers')
        await correctTransfer.click()
        await expect(dialog.getByRole('alert')).toContainText(t('same name', '同名'))
        await expect(review).toHaveCount(0)
        await close.click()
        // Same-name divers are distinguishable by individual email or organiser.
        if (width === 390)
          await tx.query(
            "update tioman_participants set email=case when id=$1 then 'amy@example.com' else 'ben@example.com' end where activity_id=$2",
            [a, id],
          )
        else {
          await tx.query('update tioman_participants set email=null where activity_id=$1', [id])
          await tx.query(
            "update tioman_parties set organiser_name=case when id=$1 then 'Amy' else 'Ben' end where activity_id=$2",
            [a, id],
          )
        }
        await tx.query('update tioman_activities set version=version+1 where id=$1', [id])
        await page.reload()
        await page.locator('#portal-tab-money').click()
        await page.locator('#tioman-documents > summary').click()
        await page.locator('#receipts > summary').click()
        await correctTransfer.click()
        await expect(dialog).toContainText('New Divers')
        const samA = 'Sam · ' + (width === 390 ? 'amy@example.com' : 'Amy')
        const samB = 'Sam · ' + (width === 390 ? 'ben@example.com' : 'Ben')
        await field('total').fill('450')
        await dialog.getByLabel(samA, { exact: true }).fill('200')
        await expect(dialog.getByLabel(samB, { exact: true })).toHaveValue('250.00')
        await field('bankDate').fill('2025-01-02')
        await field('reason').fill('ONLY-IRIS Correct amount and date')
        await inspect('tioman')
        if (width === 390) {
          await page.setViewportSize({ width: 320, height: 568 })
          await inspect('tioman-small')
          await page.setViewportSize({ width, height: 844 })
        }
        await review.click()
        await field('shopReconfirmed').check()
        await review.click()
        await expect(dialog).toContainText('800.00')
        await expect(dialog).toContainText(t('Not secured', '未锁定'))
        await expect(dialog.locator('.correction-review')).toContainText(samA)
        await expect(dialog.locator('.correction-review')).toContainText(samB)
        await inspect('tioman-impact')
        await save.click()
        await expect(saved).toBeVisible()
        const sponsor = await dialog.locator('a[href^="/receipt/"]').first().getAttribute('href')
        await close.click()
        await expect(page.locator('#portal-panel-actions a[href="' + prior + '"]')).toHaveCount(0)
        await expect(docs.locator('a[href="' + sponsor + '"]')).toContainText('450.00')
        await expect(receipts.locator('a[href="' + replacement + '"]')).toContainText('500.00')
        await page.reload()
        await page.locator('#portal-tab-money').click()
        await page.locator('#corrections > summary').click()
        await expect(page.locator('#corrections')).toContainText('ONLY-IRIS')
        await expect(page.locator('#corrections')).toContainText(t('Withdrawn', '已撤回'))
        await expect(page.locator('#corrections a[href="' + replacement + '"]')).toHaveCount(1)
        await expect(page.locator('#corrections a[href="' + sponsor + '"]')).toHaveCount(1)
        if (locale === 'en') expect(await page.locator('main').innerText()).not.toMatch(/[\u3400-\u9fff]/)
        const recordGuest = async (amount: string, date: string) => {
          await page.locator('#portal-tab-actions').click()
          await page.locator('#requests article').filter({ hasText: guest }).getByRole('button', { name: record }).click()
          await field('amount').fill(amount)
          await field('paidOn').fill(date)
          await field('receivingAccount').fill('ONLY-IRIS')
          await field('bankId').fill('ONLY-IRIS-' + amount)
          const confirm = button(t('Confirm payment', '确认收款'))
          await confirm.click()
          if (amount === '500') {
            await field('distinctFrom').check()
            if (locale === 'en' && width === 390) {
              // A lost response must keep the checked confirmation for an exact retry.
              await page.route('**/portal', async (route) => {
                await route.fetch()
                await route.abort()
              }, { times: 1 })
              await confirm.click()
              await expect(dialog.getByText(/status is unclear/)).toBeVisible()
              await expect(field('distinctFrom')).toBeChecked()
            }
            await confirm.click()
          }
          await expect(dialog).toHaveCount(0)
          const payment = (await tx.query('select id from payments where booking_id=$1 and amount=$2', [guest, amount])).rows[0]
            .id
          await tx.query("delete from audit_log where entity='bank_evidence' and entity_id=$1", [payment])
          await page.reload()
          await page.locator('#portal-tab-money').click()
          await page.locator('#receipts > summary').click()
          return receipts.locator('li').filter({ hasText: guest })
        }
        // A legacy unlinked duplicate must remove only the extra credit.
        const duplicate = await recordGuest('500', '2025-01-01')
        await duplicate.getByRole('button', { name: title, exact: true }).click()
        await dialog.getByRole('combobox', { name: t('Correction', '更正方式') }).selectOption('duplicate')
        await field('survivorId').selectOption(replacement!.split('/').pop()!)
        await field('reason').fill('ONLY-IRIS Duplicate credit')
        await review.click()
        await expect(dialog).toContainText(t('Keep', '保留'))
        await save.click()
        await expect(saved).toBeVisible()
        await expect(dialog.locator('a')).toHaveAttribute('href', replacement!)
        await close.click()
        await expect(duplicate).toHaveCount(0)
        // Reconcile a different guest receipt and check the copy is separately accounted for.
        const guestRow = await recordGuest('150', '2025-02-01')
        const linkLabel = t('Link bank entry', '关联银行记录')
        await guestRow.getByRole('button', { name: linkLabel, exact: true }).click()
        await field('receivingAccount').fill('ONLY-IRIS')
        await field('bankId').fill('ONLY-IRIS-G')
        await button(linkLabel).click()
        await expect(dialog.getByRole('status')).toBeVisible()
        await close.click()
        await guestRow.getByRole('button', { name: title, exact: true }).click()
        await field('reason').fill('ONLY-IRIS Guest bank date')
        await field('paidOn').fill('2025-02-02')
        await review.click()
        await expect(dialog).toContainText(t('Email suppressed', '邮件发送已关闭'))
        await save.click()
        await expect(saved).toBeVisible()
        await expect(dialog).toContainText(t('Email suppressed', '邮件发送已关闭'))
        await inspect('guest-saved')
        const firstGuest = await dialog.locator('a').getAttribute('href')
        await close.click()
        await guestRow.getByRole('button', { name: title, exact: true }).click()
        await field('reason').fill('Check a later instalment')
        await field('amount').fill('140')
        // An instalment recorded in a second tab changes the set of copies to withdraw.
        const secondTab = await page.context().newPage()
        try {
          await secondTab.goto('/portal')
          await secondTab.locator('#requests article').filter({ hasText: guest }).getByRole('button', { name: record }).click()
          const newDialog = secondTab.locator('dialog[open]')
          await newDialog.locator('[name=amount]').fill('150')
          await newDialog.locator('[name=paidOn]').fill('2025-02-02')
          await newDialog.locator('[name=receivingAccount]').fill('ONLY-IRIS')
          await newDialog.locator('[name=bankId]').fill('ONLY-IRIS-SECOND')
          const confirm = newDialog.getByRole('button', { name: t('Confirm payment', '确认收款') })
          await confirm.click()
          await newDialog.locator('[name=distinctFrom]').check()
          await confirm.click()
          await expect(newDialog).toHaveCount(0)
        } finally {
          await secondTab.close()
        }
        await review.click()
        await expect(dialog.getByRole('alert')).toContainText(t('receipt', '收据'))
        await expect(save).toHaveCount(0)
        await close.click()
        // Both equal credits must be visible before a third can be confirmed.
        await page.reload()
        await page.locator('#portal-tab-actions').click()
        await page.locator('#requests article').filter({ hasText: guest }).getByRole('button', { name: record }).click()
        await field('amount').fill('150')
        await field('paidOn').fill('2025-02-02')
        await field('receivingAccount').fill('ONLY-IRIS')
        await field('bankId').fill('ONLY-IRIS-THIRD')
        const confirmThird = button(t('Confirm payment', '确认收款'))
        await confirmThird.click()
        await expect(field('distinctFrom')).not.toBeChecked()
        await expect(confirmThird).toBeDisabled()
        await expect(dialog.locator('a[href^="/receipt/"]')).toHaveCount(2)
        await expect(dialog.locator('a[href="' + firstGuest + '"]')).toBeVisible()
        await expect(dialog).toContainText(t('ending COND', '末尾 COND'))
        await expect(dialog).toContainText(t('ending IS-G', '末尾 IS-G'))
        await inspect('all-matches')
        for (const link of await dialog.locator('a[href^="/receipt/"]').all())
          expect(await link.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
        await close.click()
        // The later credit survives, but its receipt must be replaced as its running total changed.
        const firstId = firstGuest!.split('/').pop()!
        await tx.query("delete from audit_log where entity='bank_evidence' and entity_id=$1", [firstId])
        await page.reload()
        await page.locator('#portal-tab-money').click()
        await page.locator('#receipts > summary').click()
        await expect(guestRow).toHaveCount(2)
        const earlier = guestRow.filter({ has: page.locator('a[href="' + firstGuest + '"]') })
        const later = guestRow.filter({ hasNot: page.locator('a[href="' + firstGuest + '"]') })
        const laterHref = await later.locator('a').getAttribute('href')
        await earlier.getByRole('button', { name: title, exact: true }).click()
        await dialog.getByRole('combobox', { name: t('Correction', '更正方式') }).selectOption('duplicate')
        await field('survivorId').selectOption(laterHref!.split('/').pop()!)
        await field('reason').fill('ONLY-IRIS Same bank credit')
        await review.click()
        await expect(save).toBeEnabled()
        await expect(dialog.locator('.correction-review')).toContainText(t('Replace the receipt', '重新开具收据'))
        await inspect('duplicate-impact')
        await save.click()
        await expect(saved).toBeVisible()
        const surviving = await dialog.locator('a').getAttribute('href')
        expect(surviving).not.toEqual(firstGuest)
        expect(surviving).not.toEqual(laterHref)
        await close.click()
        await expect(guestRow).toHaveCount(1)
        await expect(guestRow.locator('a')).toHaveAttribute('href', surviving!)
        await expect(guestRow).toContainText('150.00')
        // A paused sender still owns the receipt. Do not offer a second send.
        await tx.query("update overseas_guest_mail set status='sending' where id=$1", ['receipt:' + surviving!.split('/').pop()])
        await tx.query(`insert into tioman_document_mail(id,activity_id,subject,body,status,recipient)
          values ($1,$2,'Test','Test','sending','iris@example.com')`, [sponsor!.split('/').pop(), id])
        await page.reload()
        await page.locator('#portal-tab-money').click()
        await page.locator('#tioman-documents > summary').click()
        async function inspectSending(kind: string, mail: typeof docs) {
          await expect(mail).toBeVisible()
          await expect(mail.locator('button')).toHaveCount(0)
          await expect(mail).toContainText(t('Check delivery', '核实发送结果'))
          if (locale === 'en') expect(await mail.innerText()).not.toMatch(/[\u3400-\u9fff]/)
          const path = info.outputPath(kind + '-sending.png')
          await mail.screenshot({ path })
          console.log(path)
        }
        await inspectSending('tioman', docs.locator('.portal-guest-mail'))
        await page.locator('#portal-tab-trips').click()
        await page.locator('#bookings > summary').click()
        await page.locator('#booking-' + guest).getByText(t('Guest emails', '访客预订邮件'), { exact: true }).click()
        await inspectSending('guest', page.locator('#booking-' + guest + ' .portal-guest-mail'))
        await visit(staff, '/portal')
        await staff.locator('#portal-tab-money').click()
        await expect(staff.locator('#corrections')).toHaveCount(0)
        await expect(staff.locator('#portal-panel-money button').filter({ hasText: title })).toHaveCount(0)
        for (const [viewer, own, denied] of [
          [amy, sponsor, replacement],
          [ben, replacement, sponsor],
        ] as const) {
          const my = await visit(viewer, '/myokim')
          await expect(my.locator('a[href="' + own + '"]').first()).toBeAttached()
          for (const path of [denied, old, prior]) await expect(my.locator('a[href="' + path + '"]')).toHaveCount(0)
          if (locale === 'en') expect(await my.innerText()).not.toMatch(/[\u3400-\u9fff]/)
          const ownDoc = await visit(viewer, own!)
          await expect(ownDoc.locator('.invoice-doc')).toContainText(viewer === amy ? '450.00' : '500.00')
          for (const path of [denied, old, prior]) {
            await visit(viewer, path!)
            if (path !== denied && viewer === amy) {
              await expect(viewer.locator('.invoice-doc')).toContainText(t('withdrawn', '已撤回'))
              expect(await viewer.content()).not.toContain(replacement!.split('/').pop()!)
              expect(await viewer.content()).not.toContain(sponsor!.split('/').pop()!)
              await expect(viewer.locator('main')).not.toContainText('Ben')
            } else await expect(viewer.locator('.invoice-doc')).toHaveCount(0)
          }
        }
        expect(
          (await tx.query("select id from audit_log where actor_user_id=$1 and action='payment_corrected'", [iris.userId]))
            .rowCount,
        ).toBe(5)
      } finally {
        await tx.query('rollback')
        try {
          if (seeded) {
            await tx.query('begin')
            console.log(
              'Payment IDs',
              (
                await tx.query(
                  "select id from payments where booking_id=any($1) union all select id from tioman_transfers where activity_id=$2 union all select r.id from tioman_receipts r join tioman_transfers t on t.id=r.transfer_id where t.activity_id=$2 union all select id from audit_log where action='payment_corrected' and actor_user_id=$3",
                  [[a, b, guest], id, sessions[0].userId],
                )
              ).rows,
            )
            await tx.query('delete from audit_log where actor_user_id=$1 or entity_id=any($2)', [
              sessions[0].userId,
              [a, b, guest],
            ])
            await tx.query(
              'delete from payment_allocations where payment_id in (select id from payments where booking_id=any($1))',
              [[a, b, guest]],
            )
            for (const table of ['overseas_guest_mail', 'payments', 'payment_claims', 'invoices', 'booking_stages'])
              await tx.query('delete from ' + table + ' where booking_id=any($1)', [[a, b, guest]])
            await tx.query('delete from bookings where product_id=$1', [id])
            await tx.query('delete from trips where id=$1', [id])
            await tx.query("delete from settings where key='instructor_emails' and value->'emails'->>0=$1", [sessions[3].email])
            await tx.query('delete from tioman_document_mail where activity_id=$1', [id])
            // Same transaction-scoped fixture cleanup as money-completion.spec.ts.
            for (const table of ['tioman_receipts', 'tioman_allocations', 'tioman_transfers']) {
              const predicate =
                table === 'tioman_receipts'
                  ? 'transfer_id in (select id from tioman_transfers where activity_id=$1)'
                  : 'activity_id=$1'
              await tx.query('alter table ' + table + ' disable trigger tioman_cash_immutable')
              await tx.query('delete from ' + table + ' where ' + predicate, [id])
              await tx.query('alter table ' + table + ' enable trigger tioman_cash_immutable')
            }
            for (const table of ['tioman_mutations', 'tioman_participants', 'tioman_parties'])
              await tx.query('delete from ' + table + ' where activity_id=$1', [id])
            await tx.query('delete from tioman_activities where id=$1', [id])
            await tx.query('commit')
          }
          for (const session of sessions) await session.cleanup()
          expect(await fingerprints(tx, tables)).toEqual(before)
        } finally {
          tx.release()
          await pool.end()
          for (const p of [amy, ben, staff]) await p.close()
        }
      }
    })
  }
