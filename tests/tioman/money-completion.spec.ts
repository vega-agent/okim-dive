import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

for (const locale of ['en', 'zh']) {
  for (const width of [1280, 390]) {
    test('Tioman group transfer ' + locale + ' ' + width, async ({ page, browser }, info) => {
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const pool = await openTiomanBrowserDb()
      const viewer = await openTiomanSession(page, 'instructor', true)
      const sponsorPage = await browser.newPage({
        baseURL: process.env.TIOMAN_BASE_URL,
        viewport: { width, height: 844 },
      })
      const sponsor = await openTiomanSession(sponsorPage, 'customer')
      const initialPoints = Number((await pool.query('select count(*) from points_ledger')).rows[0].count)
      const id = 'tioman-money-ui-' + randomUUID()
      const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
      try {
        await pool.query(
          `insert into tioman_activities
          (id,kind,instructor_id,shop,start_day,end_day,capacity,instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at,course_tiers_minor)
          select $1,'open_water',id,$1,current_date-2,current_date-1,4,$2,now(),$2,now(),'{"1":180000,"2":170000,"3":140000,"4":140000}' from tioman_instructors where is_iris`,
          [id, viewer.userId],
        )
        for (const tag of ['A', 'B']) {
          await pool.query(
            `insert into tioman_parties
            (id,activity_id,organiser_name,organiser_phone,intake_channel,hold_status,shop_hold_granted,hold_deadline)
            values($1,$2,$3,'555','walk_in','held',true,current_date+1)`,
            [id + tag, id, 'Party ' + tag],
          )
          await pool.query(
            `insert into tioman_participants(id,activity_id,party_id,name,price_minor,deposit_minor)
            values($1,$2,$1,$3,170000,85000)`,
            [id + tag, id, 'Student ' + tag],
          )
        }
        await pool.query('update tioman_participants set email=$1 where id=$2', [sponsor.email, id + 'B'])
        await page.setViewportSize({ width, height: 844 })
        await page.goto('/portal')
        if (locale === 'zh') await page.locator('[data-lang-toggle]').click()
        const panel = page.locator('#tioman-bookings')
        const showBookings = async () => {
          if (!(await panel.evaluate((e) => (e as HTMLDetailsElement).open)))
            await panel.locator(':scope > summary').click()
        }
        await showBookings()
        const card = panel.getByRole('article').filter({ hasText: id })
        const record = card.getByRole('button', { name: t('Record payment', '登记收款'), exact: true })
        await expect(record).toBeVisible()
        await record.focus()
        await page.keyboard.press('Enter')
        const dialog = page.getByRole('dialog', { name: t('Record payment', '登记收款') })
        await dialog.locator('[name=payerName]').fill('Sponsor')
        await dialog.locator('[name=payerEmail]').fill(sponsor.email)
        const originalBankDay = (await pool.query("select to_char(current_date-3,'YYYY-MM-DD') as day")).rows[0].day
        await dialog.locator('[name=bankDate]').fill(originalBankDay)
        await dialog.locator('[name=reference]').fill('T-1700')
        await dialog.locator('[name=receivingAccount]').fill('Main')
        await dialog.locator('[name=bankId]').fill(randomUUID())
        await dialog.locator('[name=total]').fill('1700')
        for (const tag of ['A', 'B']) await dialog.getByLabel('Student ' + tag, { exact: true }).fill('850')
        if (locale === 'en') expect(await dialog.innerText()).not.toMatch(/[\u3400-\u9fff]/)
        expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
        await page.screenshot({ path: info.outputPath('group-transfer.png') })
        await dialog.getByRole('button', { name: t('Save payment', '保存收款') }).click()
        await expect(dialog).toHaveCount(0)
        await page.reload()
        await showBookings()
        for (const tag of ['A', 'B']) {
          const row = card.getByRole('listitem').filter({ hasText: 'Student ' + tag })
          await expect(row).toContainText(new RegExp(t('Received', '已收') + '.*850.00'))
          await expect(row).toContainText(new RegExp(t('Outstanding', '待收') + '.*850.00'))
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        const cash = await pool.query(
          `select t.total_minor, count(a.id)::int as allocations,
          sum(a.amount_minor)::int as allocated, count(distinct r.id)::int as receipts from tioman_transfers t
          join tioman_allocations a on a.transfer_id=t.id join tioman_receipts r on r.transfer_id=t.id
          where t.activity_id=$1 group by t.id`,
          [id],
        )
        expect(cash.rows).toEqual([{ total_minor: 170000, allocations: 2, allocated: 170000, receipts: 1 }])
        const groupReceiptId = (
          await pool.query(
            'select r.id from tioman_receipts r join tioman_transfers t on t.id=r.transfer_id where t.activity_id=$1',
            [id],
          )
        ).rows[0].id
        const deposit = async (tag: string, value: string) => {
          await record.click()
          await dialog.locator('[name=payerName]').fill('Sponsor')
          await dialog.locator('[name=payerEmail]').fill(sponsor.email)
          if (value !== '100') await dialog.locator('[name=bankDate]').fill(originalBankDay)
          await dialog.locator('[name=reference]').fill('T-' + tag + '-' + value)
          await dialog.locator('[name=receivingAccount]').fill('Main')
          await dialog.locator('[name=bankId]').fill(randomUUID())
          await dialog.locator('[name=total]').fill(value)
          await dialog.getByLabel('Student ' + tag, { exact: true }).fill(value)
        }
        await deposit('A', '850')
        await dialog.getByRole('button', { name: t('Save payment', '保存收款') }).click()
        await expect(dialog).toHaveCount(0)
        await page.getByRole('button', { name: t('New Tioman booking', '新增刁曼岛预订'), exact: true }).click()
        const booking = page.getByRole('dialog', { name: t('New Tioman booking', '新增刁曼岛预订') })
        await booking.locator('[name=organiserName]').fill('Party C')
        await booking.locator('[name=organiserPhone]').fill('+60123456789')
        await booking.getByLabel(t('Class', '班次'), { exact: true }).selectOption(id)
        await booking.locator('[name=extraSpace]').check()
        await booking.locator('[name=privateConsent]').check()
        await booking.locator('[name=participantName]').fill('Student C')
        await booking.locator('[name=participantEmail]').fill('student-c@example.com')
        await expect(booking.locator('[name=participantPrice]')).toHaveValue('1400.00')
        await booking.locator('[name=deadline]').fill('2096-06-01')
        await booking.locator('[name=shopHoldGranted]').check()
        await booking.getByRole('button', { name: t('Save booking', '保存预订') }).click()
        await expect(booking).toHaveCount(0)
        await deposit('C', '700')
        await expect(dialog).toContainText(t('Revised fees', '调整后费用'))
        await expect(dialog).toContainText('RM 300.00')
        await dialog.getByRole('button', { name: t('Save payment', '保存收款') }).click()
        await expect(dialog).toHaveCount(0)
        const diverRow = (tag: string) => card.getByRole('listitem').filter({ hasText: 'Student ' + tag })
        await expect(diverRow('A')).toContainText(new RegExp(t('Refund due', '应退') + '.*300.00'))
        await expect(page.getByRole('heading', { name: t('All caught up', '全部处理完毕') })).toHaveCount(0)
        await expect(diverRow('B')).toContainText(new RegExp(t('Outstanding', '待收') + '.*550.00'))
        await expect(diverRow('C')).toContainText(new RegExp(t('Outstanding', '待收') + '.*700.00'))
        await diverRow('C')
          .getByRole('button', { name: t('Change delivery', '更改活动安排') })
          .click()
        const change = page.getByRole('dialog', { name: t('Change delivery', '更改活动安排') })
        await change.locator('[name=rate]').selectOption('tier')
        await expect(change.getByRole('listitem').filter({ hasText: 'Student B' })).toContainText('RM 1700.00')
        await expect(change.getByRole('listitem').filter({ hasText: 'Student A' })).toContainText(
          'RM 1400.00 → RM 1400.00',
        )
        await change.locator('[name=rate]').selectOption('keep')
        await expect(change.getByRole('listitem').filter({ hasText: 'Student B' })).toContainText(
          'RM 1400.00 → RM 1400.00',
        )
        await page.keyboard.press('Escape')
        await expect(change).toHaveCount(0)
        await diverRow('A')
          .getByRole('button', { name: t('Record refund', '登记退款') })
          .click()
        const refund = page.getByRole('dialog', { name: t('Record refund', '登记退款') })
        await refund.getByLabel(t('Original transfer', '原转账')).selectOption({ index: 1 })
        await refund.locator('[name=amount]').fill('300')
        await refund.locator('[name=reason]').fill('Group rate adjustment')
        await refund.getByRole('button', { name: t('Save refund', '保存退款') }).click()
        await expect(refund).toHaveCount(0)
        await expect(diverRow('A')).toContainText(new RegExp(t('Refunded', '已退') + '.*300.00'))
        const payBalance = async (tag: string, value: string) => {
          await deposit(tag, value)
          const save = dialog.getByRole('button', { name: t('Save payment', '保存收款') })
          await save.click()
          if (tag === 'C' && value === '700') {
            await dialog.locator('[name=distinctFrom]').check()
            await save.click()
          }
          await expect(dialog).toHaveCount(0)
        }
        await payBalance('B', '550')
        await payBalance('C', '700')
        const outcome = page.getByRole('dialog', { name: t('Record outcome', '登记活动结果') })
        const openOutcome = async (tag: string, choice: string) => {
          await diverRow(tag)
            .getByRole('button', { name: t('Record outcome', '登记活动结果') })
            .click()
          await outcome.locator('[name=outcome]').selectOption(choice)
        }
        const saveOutcome = async () => {
          await outcome.getByRole('button', { name: t('Save outcome', '保存活动结果') }).click()
          await expect(outcome).toHaveCount(0)
        }
        for (const tag of ['A', 'B', 'C']) {
          await openOutcome(tag, tag === 'C' ? 'needs_return' : 'complete')
          if (tag === 'A') {
            await expect(outcome.locator('[name=participantEmail]')).toHaveValue('')
            await expect(outcome.locator('[name=confirmedParticipantEmail]')).toHaveCount(0)
            await outcome.locator('[name=participantEmail]').fill('student-a@example.com')
            await outcome.locator('[name=confirmedParticipantEmail]').check()
            await outcome.locator('[name=participantEmail]').fill('changed@example.com')
            await expect(outcome.locator('[name=confirmedParticipantEmail]')).not.toBeChecked()
            await outcome.locator('[name=participantEmail]').fill('student-a@example.com')
          }
          if (tag !== 'C') await outcome.locator('[name=confirmedParticipantEmail]').check()
          await outcome.locator('[name=attendanceConfirmed]').check()
          await saveOutcome()
        }
        await page.reload()
        await showBookings()
        for (const tag of ['A', 'B']) await expect(diverRow(tag)).toContainText(t('Completed', '已完成'))
        await expect(diverRow('C')).toContainText(t('Return needed', '需要补课'))
        const today = (await pool.query("select to_char(now() at time zone 'Asia/Kuala_Lumpur','YYYY-MM-DD') as day"))
          .rows[0].day
        await openOutcome('C', 'schedule_visit')
        await outcome.locator('[name=startDay]').fill(today)
        await outcome.locator('[name=endDay]').fill(today)
        await outcome.locator('[name=shop]').fill('Return shop')
        await outcome.locator('[name=charge]').fill('100')
        await outcome.locator('[name=instructorConfirmed]').check()
        await outcome.locator('[name=shopConfirmed]').check()
        await saveOutcome()
        await expect(diverRow('C')).toContainText(new RegExp(t('Outstanding', '待收') + '.*100.00'))
        await payBalance('C', '100')
        await openOutcome('C', 'complete')
        await outcome.locator('[name=confirmedParticipantEmail]').check()
        await outcome.locator('[name=attendanceConfirmed]').check()
        await outcome.locator('[name=visitDelivered]').check()
        await saveOutcome()
        await expect(diverRow('C')).toContainText(t('Completed', '已完成'))
        await expect(diverRow('C')).toContainText(
          t('Activity fee', '活动费用') + ' RM 1400.00 · ' + t('Return visit charges', '返访费用') + ' RM 100.00',
        )
        await diverRow('C').scrollIntoViewIfNeeded()
        await page.screenshot({ path: info.outputPath('outcomes.png') })
        await card.getByRole('button', { name: t('Edit class arrangements', '更改班次安排') }).click()
        const history = page.getByRole('dialog', { name: t('Edit class arrangements', '更改班次安排') })
        await expect(history.locator('[name=startDay]')).not.toBeEditable()
        await expect(history.locator('[name=shop]')).not.toBeEditable()
        await expect(history.locator('[name=capacity]')).toBeEditable()
        await page.keyboard.press('Escape')
        const savedEmail = await pool.query('select email from tioman_participants where id=$1', [id + 'A'])
        expect(savedEmail.rows[0].email).toBe('student-a@example.com')
        const completed = await pool.query(
          'select name,completed_at from tioman_participants where activity_id=$1 order by name',
          [id],
        )
        expect(completed.rows.map((r: { name: string }) => r.name)).toEqual(['Student A', 'Student B', 'Student C'])
        expect(
          new Set(
            completed.rows.map((r: { completed_at: Date | string }) =>
              String(r.completed_at instanceof Date ? r.completed_at.getTime() : r.completed_at),
            ),
          ).size,
        ).toBe(3)
        const receiptPath = '/receipt/' + groupReceiptId
        const receiptPage = await page.context().newPage()
        await receiptPage.setViewportSize({ width, height: 844 })
        await receiptPage.goto(receiptPath)
        await expect(receiptPage.getByRole('article')).toContainText('MYR 1700.00')
        if (locale === 'zh') await expect(receiptPage.getByRole('heading', { level: 1 })).toContainText('收据')
        if (locale === 'en') expect(await receiptPage.getByRole('article').innerText()).not.toMatch(/[\u3400-\u9fff]/)
        await receiptPage.screenshot({ path: info.outputPath('receipt.png') })
        expect(await receiptPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await receiptPage.close()
        const sponsorResponse = await sponsorPage.goto(receiptPath)
        expect(sponsorResponse!.status()).toBe(200)
        await expect(sponsorPage.getByRole('article')).toContainText('MYR 1700.00')
        const raw = await sponsorResponse!.text()
        for (const secret of ['Party A', 'Party B', id, sponsor.email]) expect(raw).not.toContain(secret)
        const docTitle = t('Tioman documents', '刁曼岛单据')
        await page.getByRole('tab', {name: t('Money','财务'), exact: false}).click()
        const docs = page.locator('#tioman-documents')
        await docs.locator('summary').click()
        await expect(docs.getByRole('link')).toHaveCount(10)
        await expect(docs).toContainText(t('Email suppressed','邮件发送已关闭'))
        const invoiceLink = docs.getByRole('link').filter({hasText: 'Student C'}).filter({hasText: t('Completion invoice','活动发票')})
        const guestInvoice = await invoiceLink.getAttribute('href')
        expect((await sponsorPage.goto(guestInvoice!))!.status()).toBe(404)
        await invoiceLink.click()
        const invoiceDoc = page.getByRole('article')
        await expect(invoiceDoc).toContainText(t('Return visit charges','返访费用'))
        await expect(invoiceDoc).toContainText('MYR 1500.00')
        expect(await invoiceDoc.innerText()).not.toMatch(/Student [AB]|Sponsor/)
        if (locale === 'en') expect(await invoiceDoc.innerText()).not.toMatch(/[㐀-鿿]/)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({path:info.outputPath('individual-invoice.png')})
        await sponsorPage.goto('/myokim')
        if (locale === 'zh') await sponsorPage.locator('[data-lang-toggle]').click()
        const owned = sponsorPage.locator('#my-tioman-documents')
        await owned.getByText(docTitle, {exact:false}).first().click()
        await expect(owned.getByRole('link')).toHaveCount(8)
        if (locale === 'en') expect(await owned.innerText()).not.toMatch(/[㐀-鿿]/)
        await owned.getByRole('link').filter({hasText: t('Completion invoice','活动发票')}).click()
        await expect(sponsorPage.getByRole('article')).toContainText('Student B')
        await sponsorPage.goBack()
        if (!(await owned.evaluate(el => (el as HTMLDetailsElement).open))) await owned.locator('summary').click()
        await owned.getByRole('link').filter({hasText: t('Refund receipt','退款收据')}).click()
        await expect(sponsorPage.getByRole('article')).toContainText('MYR 300.00')
        await expect(sponsorPage.getByRole('article')).toContainText('Sponsor')
        expect(await sponsorPage.getByRole('article').innerText()).not.toContain('Student B')
        expect(await sponsorPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        const { auditTiomanCash } = await import('../support/tioman-financial-audit.cjs')
        const participants = await pool.query(
          `select d.id, right(d.name,1) as diver, d.attendance_state as outcome,
          coalesce(d.revised_value_minor,d.price_minor)+coalesce((select sum(charge_minor)::int from tioman_visits v
            where v.participant_id=d.id and v.cancelled_at is null),0) as fee
          from tioman_participants d where d.activity_id=$1 order by d.name`,
          [id],
        )
        const labels = new Map(participants.rows.map((p: { id: string; diver: string }) => [p.id, p.diver]))
        const transfers = await auditTiomanCash(pool, id, labels)
        const accounts = participants.rows.map((p: { diver: string; fee: number; outcome: string }) => {
          const sources = transfers.flatMap((tx) => tx.allocations).filter((source) => source.participant === p.diver)
          const gross = sources.reduce((sum, s) => sum + s.amountMinor, 0)
          const returned = sources.reduce((sum, s) => sum + s.returnedMinor, 0)
          return {
            diver: p.diver,
            fee: p.fee,
            gross,
            returned,
            net: gross - returned,
            outstanding: Math.max(0, p.fee - gross + returned),
            outcome: p.outcome,
          }
        })
        expect(
          accounts.map((p: { net: number; outstanding: number; outcome: string }) => [p.net, p.outstanding, p.outcome]),
        ).toEqual([
          [140000, 0, 'completed'],
          [140000, 0, 'completed'],
          [150000, 0, 'completed'],
        ])
        const changes = await pool.query(
          `select right(d.name,1) as diver,c.old_fee_minor,c.new_fee_minor from tioman_price_changes c
          join tioman_participants d on d.id=c.participant_id where d.activity_id=$1 order by d.name,c.created_at`,
          [id],
        )
        const pointsAdded =
          Number((await pool.query('select count(*) from points_ledger')).rows[0].count) - initialPoints
        expect(pointsAdded).toBe(0)
        if (locale === 'en' && width === 1280) {
          console.log(JSON.stringify({ accounts, transfers, feeChanges: changes.rows, pointsAdded }))
          const other = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
          try {
            const anonymous = await other.request.get(receiptPath, { maxRedirects: 0 })
            expect([302, 303, 307, 308]).toContain(anonymous.status())
            expect(anonymous.headers().location).toMatch(/\/book$/)
            expect(await anonymous.text()).not.toContain('T-1700')
            await other.goto(receiptPath)
            await expect(other).toHaveURL(/\/trips$/)
            expect(await other.content()).not.toContain('T-1700')
            const outsider = await openTiomanSession(other, 'diver')
            try {
              for (const groupMember of [false, true]) {
                if (groupMember)
                  await pool.query('update tioman_participants set email=$1 where id=$2', [outsider.email, id + 'B'])
                const response = await other.goto(receiptPath)
                expect(response!.status()).toBe(404)
                expect(await response!.text()).not.toContain('T-1700')
              }
            } finally {
              await outsider.cleanup()
            }
          } finally {
            await other.close()
          }
        }
      } finally {
        const conn = await pool.connect()
        try {
          await conn.query('begin')
          await conn.query('delete from tioman_document_mail where activity_id=$1', [id])
          const financial = [
            ['tioman_outcomes', 'activity_id=$1'],
            ['tioman_decisions', 'participant_id in (select id from tioman_participants where activity_id=$1)'],
            ['tioman_receipts', 'transfer_id in (select id from tioman_transfers where activity_id=$1)'],
            ['tioman_refunds', 'allocation_id in (select id from tioman_allocations where activity_id=$1)'],
            ['tioman_allocations', 'activity_id=$1'],
            ['tioman_price_changes', 'participant_id in (select id from tioman_participants where activity_id=$1)'],
            ['tioman_transfers', 'activity_id=$1'],
          ]
          for (const [table, predicate] of financial) {
            await conn.query('alter table ' + table + ' disable trigger tioman_cash_immutable')
            await conn.query('delete from ' + table + ' where ' + predicate, [id])
            await conn.query('alter table ' + table + ' enable trigger tioman_cash_immutable')
          }
          await conn.query('delete from audit_log where actor_user_id=$1', [viewer.userId])
          await conn.query('delete from tioman_entitlements where participant_id in (select id from tioman_participants where activity_id=$1) and issued_customer_id is null', [id])
          await conn.query('delete from tioman_visits where activity_id=$1', [id])
          for (const table of ['tioman_mutations', 'tioman_participants', 'tioman_parties'])
            await conn.query('delete from ' + table + ' where activity_id=$1', [id])
          await conn.query('delete from tioman_activities where id=$1', [id])
          const residue = await conn.query(
            `select (select count(*) from tioman_activities where id=$1)::int as activities,
            (select count(*) from tioman_participants where activity_id=$1)::int as participants,
            (select count(*) from tioman_transfers where activity_id=$1)::int as transfers,
            (select count(*) from tioman_visits where activity_id=$1)::int as visits,
            (select count(*) from tioman_outcomes where activity_id=$1)::int as outcomes`,
            [id],
          )
          expect(residue.rows[0]).toEqual({ activities: 0, participants: 0, transfers: 0, visits: 0, outcomes: 0 })
          await conn.query('commit')
          if (locale === 'en' && width === 1280) console.log(JSON.stringify({ cleanup: residue.rows[0] }))
        } catch (err) {
          await conn.query('rollback')
          throw err
        } finally {
          conn.release()
          await pool.end()
          await viewer.cleanup()
          await sponsor.cleanup()
          await sponsorPage.close()
        }
      }
    })
  }
}
