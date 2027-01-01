import { awardExpiry } from '../../src/lib/points-validity'
import { test, expect, type Page } from '@playwright/test'

for (const locale of ['en', 'zh']) {
  for (const width of [1280, 390]) {
    test('Tioman graduate redemption ' + locale + ' ' + width, async ({ page: iris, browser }, info) => {
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const { seedRewardClass, verifyByCallback } = await import('../support/tioman-rewards-browser.mjs')
      const pool = await openTiomanBrowserDb()
      const baseURL = process.env.TIOMAN_BASE_URL
      const viewport = { width, height: 844 }
      const close: Array<() => Promise<unknown>> = [() => pool.end()]
      const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
      const rewardsPageErrors: string[] = []
      async function isolatedPage() {
        const context = await browser.newContext({ baseURL, viewport, timezoneId: 'Asia/Kuala_Lumpur' })
        close.push(() => context.close())
        const page = await context.newPage()
        page.on('pageerror', (err) => {
          if (new URL(page.url()).pathname === '/myokim') rewardsPageErrors.push(err.message)
        })
        await page.addInitScript((lang) => localStorage.setItem('okim-language', lang), locale)
        return page
      }
      async function session(page: Page, role: string) {
        const user = await openTiomanSession(page, role)
        close.push(user.cleanup)
        return user
      }
      async function checkLayout(page: Page, selector: string) {
        if (locale === 'en') expect(await page.locator(selector).innerText()).not.toMatch(/[\u3400-\u9fff]/)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      }
      try {
        await iris.setViewportSize(viewport)
        await iris.addInitScript((lang) => localStorage.setItem('okim-language', lang), locale)
        const operator = await session(iris, 'instructor')
        const a = await isolatedPage(),
          b = await isolatedPage(),
          c = await isolatedPage(),
          payer = await isolatedPage()
        const graduate = await session(a, 'customer'),
          returning = await session(c, 'customer'),
          sponsor = await session(payer, 'customer')
        const fixture = await seedRewardClass(pool, operator.userId, sponsor, graduate, returning)
        close.push(fixture.cleanup)
        const { id, joinEmail } = fixture
        await iris.goto('/portal')
        const panel = iris.locator('#tioman-bookings')
        const showClass = async () => {
          if (!(await panel.evaluate((e) => (e as HTMLDetailsElement).open)))
            await panel.locator(':scope > summary').click()
        }
        await showClass()
        const card = panel.getByRole('article').filter({ hasText: 'Reward class' })
        const row = (tag: string) => card.getByRole('listitem').filter({ hasText: 'Student ' + tag })
        const button = (en: string, zh: string) => ({ name: t(en, zh), exact: true })
        const payment = iris.getByRole('dialog', button('Record payment', '登记收款'))
        const pay = async (tags: string[], amount: number, date: string) => {
          await card.getByRole('button', button('Record payment', '登记收款')).click()
          await payment.locator('[name=payerName]').fill('Sponsor')
          await payment.locator('[name=payerEmail]').fill(sponsor.email)
          await payment.locator('[name=bankDate]').fill(date)
          await payment.locator('[name=reference]').fill('Course-' + tags.join(''))
          await payment.locator('[name=receivingAccount]').fill('Main')
          await payment.locator('[name=bankId]').fill(fixture.id + tags.join(''))
          await payment.locator('[name=total]').fill(String(amount * tags.length))
          for (const tag of tags) await payment.getByLabel('Student ' + tag, { exact: true }).fill(String(amount))
          await payment.getByRole('button', button('Save payment', '保存收款')).click()
          await expect(payment).toHaveCount(0)
        }
        const outcome = iris.getByRole('dialog', button('Record outcome', '登记活动结果'))
        const startOutcome = async (tag: string, kind: string) => {
          const entry = row(tag).getByRole('button', button('Record outcome', '登记活动结果'))
          await entry.focus()
          await iris.keyboard.press('Enter')
          await expect(outcome).toBeVisible()
          await outcome.locator('[name=outcome]').selectOption(kind)
        }
        const saveOutcome = async () => {
          await outcome.getByRole('button', button('Save outcome', '保存活动结果')).click()
          await expect(outcome).toHaveCount(0)
        }
        const complete = async (tag: string, visit = false) => {
          await startOutcome(tag, 'complete')
          if (await outcome.locator('[name=participantEmail]').inputValue())
            await outcome.locator('[name=confirmedParticipantEmail]').check()
          await outcome.locator('[name=attendanceConfirmed]').check()
          if (visit) await outcome.locator('[name=visitDelivered]').check()
          await saveOutcome()
          await expect(row(tag)).toContainText(t('Completed', '已完成'))
        }
        const earned = async (customerId: string) =>
          (
            await pool.query("SELECT points FROM points_ledger WHERE customer_id=$1 AND type='earned'", [
              customerId,
            ])
          ).rows
        await pay(['A', 'B', 'C'], 1400, fixture.payment_day)
        expect(await earned(graduate.customerId)).toEqual([])
        expect(await earned(sponsor.customerId)).toEqual([])
        await complete('A')
        expect(await earned(graduate.customerId), 'One fixed Open Water award at individual completion').toEqual([
          { points: 800 },
        ])
        await complete('B')
        const pending = await pool.query(
          `SELECT claim_deadline, completed_at, issued_customer_id, claim_invitation FROM tioman_entitlements WHERE participant_id=$1`,
          [id + 'B'],
        )
        expect(pending.rows[0].issued_customer_id).toBeNull()
        const { completed_at, claim_deadline } = pending.rows[0]
        expect(+new Date(claim_deadline)).toBe(+awardExpiry(new Date(completed_at), 1))
        const deadline = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'zh-CN', {
          timeZone: 'Asia/Kuala_Lumpur',
          dateStyle: 'medium',
          timeStyle: 'medium',
        }).format(new Date(claim_deadline))
        await expect(row('B').locator('time[datetime]')).toHaveAttribute(
          'datetime',
          new Date(claim_deadline).toISOString(),
        )
        await expect(row('B')).toContainText(t('Pending verification', '待验证'))
        await expect(row('B')).toContainText(deadline)
        await expect(row('A')).toContainText(t('Points awarded', '已发放积分'))
        const invitation = pending.rows[0].claim_invitation
        expect(invitation.status).toBe('suppressed')
        expect(invitation.payload.to).toBe(joinEmail)
        expect(invitation.payload.text).toContain(t('Malaysia time','马来西亚时间'))
        expect(invitation.locale).toBe(locale)
        expect(invitation.payload.text).not.toContain(sponsor.email)
        const claimLink = invitation.payload.text.split('\n').at(-1)
        expect(claimLink).toBe(baseURL + '/myokim')
        await b.goto(claimLink)
        await expect(b.locator('input[name=email]')).toBeVisible()
        await expect(row('A').getByRole('button', button('Resend points invitation','重发积分邀请'))).toHaveCount(0)
        await expect(row('B')).toContainText(t('Email suppressed','邮件发送已关闭'))
        const resend = row('B').getByRole('button', button('Resend points invitation','重发积分邀请'))
        await resend.click()
        await expect(row('B')).toContainText(t('Please wait before sending again.','请稍后再试。'))
        // Age only this test recipient's budget reservation.
        await pool.query(`update audit_log set at=at-interval '2 minutes'
          where action='invitation_mail_attempt' and meta->>'invitationId'=$1`, [id + 'B'])
        await resend.click()
        await expect.poll(async () => (await pool.query(
          "select claim_invitation->>'key' as key from tioman_entitlements where participant_id=$1", [id + 'B'])).rows[0].key).not.toBe(invitation.key)
        const resent = (await pool.query('select claim_invitation, claim_deadline from tioman_entitlements where participant_id=$1', [id + 'B'])).rows[0]
        expect(resent.claim_invitation.payload).toEqual(invitation.payload)
        expect(+new Date(resent.claim_deadline)).toBe(+new Date(claim_deadline))
        await checkLayout(iris, '#tioman-bookings')
        const deadlineElement = row('B').locator('time[datetime]')
        await expect
          .poll(() =>
            deadlineElement.evaluate((el) => {
              el.scrollIntoView({ block: 'center', behavior: 'instant' })
              // An inline time can wrap. Its bounding box includes whitespace between line fragments.
              const lines = Array.from(el.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
              return (
                lines.length > 0 &&
                lines.every((rect) =>
                  el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
                )
              )
            }),
          )
          .toBe(true)
        await iris.screenshot({ path: info.outputPath('pending-claim.png') })
        await startOutcome('C', 'needs_return')
        await outcome.locator('[name=attendanceConfirmed]').check()
        await saveOutcome()
        await expect(row('C')).toContainText(t('Return needed', '需要补课'))
        expect(await earned(returning.customerId)).toEqual([])
        await startOutcome('C', 'schedule_visit')
        await outcome.locator('[name=startDay]').fill(fixture.today)
        await outcome.locator('[name=endDay]').fill(fixture.today)
        await outcome.locator('[name=charge]').fill('100')
        await outcome.locator('[name=instructorConfirmed]').check()
        await outcome.locator('[name=shopConfirmed]').check()
        await saveOutcome()
        await expect(row('C')).toContainText(/100\.00/)
        await pay(['C'], 100, fixture.today)
        expect(await earned(returning.customerId)).toEqual([])
        await complete('C', true)
        expect(await earned(returning.customerId)).toEqual([{ points: 800 }])

        await verifyByCallback(b, pool, joinEmail)
        const verified = (
          await pool.query(
            `SELECT c.id,u.first_email_verified_at FROM customers c JOIN users u ON u.id=c.user_id WHERE c.email=$1`,
            [joinEmail],
          )
        ).rows[0]
        const dayFmt = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kuala_Lumpur',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
        expect(dayFmt.format(new Date(verified.first_email_verified_at))).toBe(
          dayFmt.format(new Date(+new Date(completed_at) + 86_400_000)),
        )
        expect(await earned(verified.id)).toEqual([{ points: 800 }])
        const checkAvailable = async (page: Page, balance: number) => {
          const response = await page.goto('/myokim')
          await page.locator('#my-tab-points').click()
          const points = page.locator('#my-panel-points')
          const value = points
            .locator('.my-stat')
            .filter({ hasText: t('Available to redeem', '可用积分') })
            .locator('.my-stat-value')
          await expect(value).toHaveText(String(balance))
          if (balance) await expect(points.locator('tbody tr')).toContainText([t('Open Water', '开放水域')])
          await checkLayout(page, '#my-panel-points')
          return response!.text()
        }
        const personal = await checkAvailable(a, 800)
        const originalAward = (
          await pool.query(
            `SELECT e.completed_at, (l.created_at AT TIME ZONE 'UTC') AS issued_at
          FROM tioman_entitlements e JOIN points_ledger l ON l.id=e.issued_ledger_id WHERE e.participant_id=$1`,
            [id + 'A'],
          )
        ).rows[0]
        // A was already verified. The earned lot was posted in A's completion transaction.
        const elapsed = +new Date(originalAward.issued_at) - +new Date(originalAward.completed_at)
        expect(elapsed).toBeGreaterThanOrEqual(0)
        expect(elapsed).toBeLessThan(60_000)
        const earnedDate = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'zh-CN', {
          timeZone: 'Asia/Kuala_Lumpur',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }).format(new Date(originalAward.completed_at))
        await expect(a.locator('#my-panel-points tbody .my-date-cell')).toContainText(earnedDate)
        for (const secret of [joinEmail, returning.email, sponsor.email]) expect(personal).not.toContain(secret)
        const help = a.getByRole('button', button('Help: My Rewards', '帮助：我的积分'))
        await help.focus()
        await a.keyboard.press('Enter')
        const helpCopy = a.locator('#rewards-help')
        await expect(helpCopy).toBeVisible()
        await expect(helpCopy).toContainText(t('every RM2.5', '每满 RM2.5'))
        await expect(helpCopy).toContainText(
          t('When a refund reduces points earned on spending', '若退款使消费所得积分减少'),
        )
        await checkLayout(a, '#my-panel-points')
        await help.click()
        await a
          .locator('#my-panel-points tbody')
          .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await a.screenshot({ path: info.outputPath('my-okim-award.png') })
        await checkAvailable(b, 800)
        await verifyByCallback(b, pool, joinEmail)
        const verification = await pool.query(
          `SELECT first_email_verified_at,("emailVerified" AT TIME ZONE 'UTC') AS latest
          FROM users WHERE email=$1`,
          [joinEmail],
        )
        expect(+new Date(verification.rows[0].first_email_verified_at)).toBe(
          +new Date(verified.first_email_verified_at),
        )
        expect(+new Date(verification.rows[0].latest)).toBeGreaterThan(+new Date(verified.first_email_verified_at))
        await checkAvailable(b, 800)
        expect(await earned(verified.id)).toEqual([{ points: 800 }])
        await checkAvailable(payer, 0)

        const groupReceipt = (
          await pool.query(
            `SELECT r.id,r.snapshot FROM tioman_receipts r JOIN tioman_transfers t ON t.id=r.transfer_id
          WHERE t.activity_id=$1 AND t.reference='Course-ABC'`,
            [id],
          )
        ).rows[0]
        const receiptPath = '/receipt/' + groupReceipt.id
        await row('C').getByRole('button', button('Record cash correction', '登记实收款更正')).click()
        const correction = iris.getByRole('dialog', button('Record cash correction', '登记实收款更正'))
        const courseSource = await correction
          .locator('option')
          .filter({ hasText: 'Course-ABC' })
          .getAttribute('value')
        await correction.locator('[name=allocationId]').selectOption(courseSource!)
        await correction.locator('[name=amount]').fill('10')
        await correction.locator('[name=reason]').fill('Agreed fee correction')
        await correction.locator('[name=completedCorrection]').check()
        await correction.getByRole('button', button('Save refund', '保存退款')).click()
        await expect(correction).toHaveCount(0)
        await expect(row('C')).toContainText(t('Net received RM 1490.00', '实收净额 RM 1490.00'))
        await expect(row('C')).toContainText(t('Activity fee RM 1400.00', '活动费用 RM 1400.00'))
        await expect(row('C')).toContainText(t('Revised total RM 1490.00', '调整后总额 RM 1490.00'))
        await expect(row('C')).toContainText(t('Return visit charges RM 100.00', '返访费用 RM 100.00'))
        expect(await earned(returning.customerId)).toEqual([{ points: 800 }])
        const returnedCash = await pool.query(
          `SELECT refund.amount_minor FROM tioman_refunds refund
          JOIN tioman_allocations alloc ON alloc.id=refund.allocation_id
          JOIN tioman_receipts rec ON rec.transfer_id=alloc.transfer_id
          WHERE alloc.participant_id=$1 AND rec.id=$2`,
          [id + 'C', groupReceipt.id],
        )
        expect(returnedCash.rows).toEqual([{ amount_minor: 1000 }])
        const review = row('C')
          .locator('details')
          .filter({ has: iris.getByText(t('Report a certification error', '登记证书错误'), { exact: true }) })
        await review.locator('summary').click()
        await review.locator('[name=reason]').fill('Verify instructor record')
        await review.getByRole('button', button('Flag for review', '标记待核查')).click()
        await expect(row('C')).toContainText(t('Certification flagged for review', '证书待核查'))
        const retained = await pool.query('SELECT type,points FROM points_ledger WHERE customer_id=$1', [
          returning.customerId,
        ])
        expect(retained.rows).toEqual([{ type: 'earned', points: 800 }])
        await payer.goto(receiptPath)
        await expect(payer.getByRole('article')).toContainText('MYR 4200.00')
        const guest = await isolatedPage()
        const publicProfile = await guest.goto('/myokim')
        await expect(guest.locator('#my-tab-points')).toHaveCount(0)
        const publicHtml = await publicProfile!.text()
        for (const secret of [joinEmail, graduate.email, returning.email, groupReceipt.id])
          expect(publicHtml).not.toContain(secret)
        for (const path of [receiptPath, '/invoice/' + id]) {
          const signedOut = await guest.request.get(path, { maxRedirects: 0 })
          expect([302, 303, 307, 308]).toContain(signedOut.status())
          const other = await b.goto(path)
          expect(other!.status()).toBe(404)
          const body = await other!.text()
          for (const secret of [sponsor.email, graduate.email, 'Course-ABC']) expect(body).not.toContain(secret)
        }
        await iris.reload()
        await iris.locator('#portal-tab-money').click()
        await iris.getByRole('button', button('Redeem Okim Points', '抵扣 Okim 积分')).click()
        const redeem = iris.getByRole('dialog', button('Redeem Okim Points', '抵扣 Okim 积分'))
        await redeem.getByRole('combobox').selectOption(id)
        await expect(redeem).toContainText(t('Available points 800', '可用积分 800'))
        await redeem.locator('[name=points]').fill('800')
        await expect(redeem).toContainText('MYR 700.00')
        await expect(redeem).toContainText('MYR 40.00')
        await expect(redeem).toContainText('MYR 660.00')
        await checkLayout(iris, 'dialog[open]')
        await iris.screenshot({ path: info.outputPath('redemption-quote.png') })
        await redeem.getByRole('button', button('Apply points', '确认抵扣积分')).click()
        await expect(redeem).toHaveCount(0)
        await iris.goto('/invoice/' + id)
        const invoice = iris.locator('.invoice-doc')
        await expect(invoice).toContainText('MYR 1000.00')
        await expect(invoice).toContainText('MYR 960.00')
        const schedule = invoice.locator('.booking-payment-schedule tbody tr')
        await expect(schedule.nth(0)).toContainText('MYR 300.00')
        await expect(schedule.nth(1)).toContainText('MYR 660.00')
        await checkLayout(iris, '.invoice-doc')
        await invoice.screenshot({ path: info.outputPath('discounted-invoice.png') })
        await checkAvailable(a, 0)
        await checkAvailable(b, 800)
        const final = await pool.query(
          `SELECT e.participant_id,e.award_points,
          l.customer_id,l.points, coalesce(sum(debit.points),0)::int AS used
          FROM tioman_entitlements e JOIN points_ledger l ON l.id=e.issued_ledger_id AND l.tioman_entitlement_id=e.id
          LEFT JOIN points_ledger debit ON debit.source_lot_id=l.id AND debit.type='redeemed'
          WHERE e.participant_id IN (SELECT id FROM tioman_participants WHERE activity_id=$1)
          GROUP BY e.id,l.id ORDER BY e.participant_id`,
          [id],
        )
        expect(final.rows.map((r) => [r.participant_id, r.customer_id, r.award_points, r.points, r.used])).toEqual(
          [
            [id + 'A', graduate.customerId, 800, 800, -800],
            [id + 'B', verified.id, 800, 800, 0],
            [id + 'C', returning.customerId, 800, 800, 0],
          ],
        )
        const originalReceipt = await pool.query('SELECT snapshot FROM tioman_receipts WHERE id=$1', [
          groupReceipt.id,
        ])
        expect(originalReceipt.rows[0].snapshot).toEqual(groupReceipt.snapshot)
        const times = await pool.query(
          'SELECT completed_at,claim_deadline FROM tioman_entitlements WHERE participant_id=$1',
          [id + 'B'],
        )
        expect(times.rows[0]).toEqual({ completed_at, claim_deadline })
        await iris.goto('/portal')
        await iris.locator('#requests article').filter({ hasText: id })
          .getByRole('button', button('Cancel booking', '取消预订')).click()
        const cancel = iris.getByRole('dialog', button('Cancel booking', '取消预订'))
        await cancel.locator('[name=cancellationKind]').selectOption('operator_cancelled')
        await cancel.locator('[name=reason]').fill('Shop cancelled activity')
        await cancel.getByRole('button', button('Cancel booking', '取消预订')).click()
        await expect(cancel).toHaveCount(0)
        await checkAvailable(a, 800)
        const restored = a.locator('#my-panel-points tr').filter({ hasText: t('Restored', '已退回') })
        await expect(restored).toContainText('+800')
        await expect(restored).toContainText(t('Expires', '有效期至'))
        await iris.locator('#portal-tab-money').click()
        const ledger = iris.locator('#points')
        if (!(await ledger.evaluate(e => (e as HTMLDetailsElement).open)))
          await ledger.locator(':scope > summary').click()
        await expect(ledger.locator('tr').filter({ hasText: t('restored', '已退回') })).toContainText('800')
        await checkLayout(iris, '#points')
        expect(rewardsPageErrors).toEqual([])
      } finally {
        const errors = []
        for (const cleanup of close.reverse()) {
          try {
            await cleanup()
          } catch (error) {
            errors.push(error)
          }
        }
        if (errors.length) throw new AggregateError(errors, 'Reward journey cleanup failed')
      }
    })
  }
}
