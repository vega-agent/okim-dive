import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'
test.use({ trace: 'off' })
for (const locale of ['en', 'zh'])
  for (const width of [390, 1280])
    test('review unconfirmed mail ' + locale + ' ' + width, async ({ page }, info) => {
      const db = await openTiomanBrowserDb(),
        id = 'oldmail-' + randomUUID()
      const tx = await db.connect()
      let session
      let seeded = false
      try {
        session = await openTiomanSession(page, 'instructor', true)
        console.log('Synthetic fixture', id, session.userId)
        await tx.query('begin')
        await tx.query(
          `insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,balance_due_date,travel_start,travel_end,capacity) values ($1,$1,'Island departure','海岛行程',true,'open',1200,500,current_date+20,current_date+40,current_date+43,1)`,
          [id],
        )
        await tx.query(
          `insert into bookings(id,product_id,guest_email,original_price_amount,departure_timezone,currency,declarations) values ($1,$1,$2,1200,'Asia/Kuala_Lumpur','MYR','{"name":"Jun Tan"}')`,
          [id, id + '@example.com'],
        )
        await tx.query('insert into invoices(id,booking_id,number) values ($1,$1,$1)', [id])
        await tx.query(
          "insert into booking_stages(id,booking_id,kind,position,amount,due_date) values ($1,$1,'deposit',1,500,current_date+5),($1||'-f',$1,'final',3,700,current_date+20)",
          [id],
        )
        await tx.query(
          "insert into overseas_guest_mail(id,booking_id,kind,recipient,subject,body,status,attempt,attempted_at) values ('invoice:'||$1,$1,'invoice','rehearsal@example.com','Synthetic','Document','sending',1,now()-interval '25 hours')",
          [id],
        )
        await tx.query(
          `insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity,
    instructor_confirmed_by,instructor_confirmed_at,shop_confirmed_by,shop_confirmed_at)
    select $1,'fun_dive',id,'Island',current_date-3,current_date-1,2,$2,now(),$2,now() from tioman_instructors where is_iris`,
          [id, session.userId],
        )
        await tx.query(
          `insert into tioman_parties(id,activity_id,intake_channel,organiser_name,organiser_phone,hold_status,shop_hold_granted,hold_deadline)
    values ($1,$1,'walk_in','Guest','555','held',true,current_date+2)`,
          [id],
        )
        await tx.query(
          `insert into tioman_participants(id,activity_id,party_id,name,email,price_minor,deposit_minor,attendance_state,completed_at,completed_by)
    values ($1,$1,$1,'Lee Tan','guest@example.com',20000,6000,'completed',now(),$2)`,
          [id, session.userId],
        )
        await tx.query(
          `insert into tioman_entitlements(id,participant_id,completed_at,normalized_email,claim_deadline,rule_snapshot,basis,award_points,expires_at,claim_invitation)
    values ($1,$1,now(),'guest@example.com',now()+interval '1 month','{}','[]',800,now()+interval '1 year',$2)`,
          [
            id,
            {
              key: randomUUID(),
              locale,
              status: 'uncertain',
              attemptedAt: Date.now() - 960000,
              payload: { to: 'guest@example.com' },
            },
          ],
        )
        await tx.query('commit')
        seeded = true
        await page.setViewportSize({ width, height: 844 })
        await page.addInitScript((lang) => localStorage.setItem('okim-language', lang), locale)
        await page.goto('/portal')
        await page.locator('#portal-tab-trips').click()
        await page.locator('#bookings > summary').click()
        const row = page.locator('#booking-' + id)
        await row.getByText(locale === 'zh' ? '访客预订邮件' : 'Guest emails', { exact: true }).click()
        const doc = row.locator('.portal-guest-mail')
        const zh = locale === 'zh'
        async function inspect(target, name) {
          await target.evaluate((n) => n.scrollIntoView({ block: 'center', behavior: 'instant' }))
          await page.screenshot({ path: info.outputPath(name + '.png') })
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          if (!zh) expect(await target.innerText()).not.toMatch(/[㐀-鿿]/)
        }
        await inspect(doc, 'invoice')
        await expect(doc.locator('button')).toHaveCount(0)
        await expect(doc).toContainText(zh ? '核实发送结果' : 'Check delivery')
        await expect(doc).toContainText(zh ? '记录' : 'log')
        await page.locator('#portal-tab-actions').click()
        const panel = page.locator('#tioman-bookings')
        if (!(await panel.evaluate((el) => el.open))) await panel.locator(':scope > summary').click()
        const participant = panel.getByRole('listitem').filter({ hasText: 'Lee Tan' })
        const notice = participant.locator('p').filter({ hasText: zh ? '积分领取邀请' : 'Points invitation' })
        await expect(notice).toContainText(zh ? '核实发送结果' : 'Check delivery')
        await expect(
          participant.getByRole('button', { name: zh ? /发.*积分邀请/ : /send points invitation/i }),
        ).toHaveCount(0)
        await inspect(notice, 'claim')
        await tx.query(
          `update tioman_entitlements set claim_invitation=claim_invitation || '{"status":"sending"}'
          where id=$1`,
          [id],
        )
        await page.reload()
        if (!(await panel.evaluate((el) => el.open))) await panel.locator(':scope > summary').click()
        await expect(participant).toContainText(zh ? '暂时无法更改邮箱' : 'Email changes are paused')
        await expect(participant.getByText(zh ? '更新潜水员邮箱' : 'Update diver email')).toHaveCount(0)
        await inspect(notice, 'address-held')
        await tx.query(
          `update tioman_entitlements set claim_invitation=claim_invitation || '{"status":"rate_limited","provider":"brevo"}'
          where id=$1`,
          [id],
        )
        await page.reload()
        if (!(await panel.evaluate((el) => el.open))) await panel.locator(':scope > summary').click()
        await expect(notice).toContainText(zh ? '稍后再试' : 'Try again later')
        await expect(participant.getByText(zh ? '更新潜水员邮箱' : 'Update diver email')).toBeVisible()
        await inspect(notice, 'throttled')
        await tx.query("update overseas_guest_mail set status='not_sent' where booking_id=$1", [id])
        await page.reload()
        await page.locator('#portal-tab-trips').click()
        await page.locator('#bookings > summary').click()
        await row.getByText(zh ? '访客预订邮件' : 'Guest emails', { exact: true }).click()
        await expect(doc).toContainText(zh ? '未发送' : 'Not sent')
        await inspect(doc, 'recover')
        await doc.getByRole('button').click()
        await expect(doc).toContainText(zh ? '邮件发送已关闭' : 'Email suppressed')
        expect(
          (await tx.query('select attempt from overseas_guest_mail where booking_id=$1', [id])).rows,
        ).toEqual([{ attempt: 2 }])
      } finally {
        try {
          await tx.query('rollback')
          if (seeded) {
            await tx.query('begin')
            for (const name of [
              'tioman_entitlements',
              'tioman_participants',
              'tioman_parties',
              'tioman_activities',
            ])
              await tx.query('delete from ' + name + ' where id=$1', [id])
            for (const name of ['overseas_guest_mail', 'invoices', 'booking_stages'])
              await tx.query('delete from ' + name + ' where booking_id=$1', [id])
            await tx.query('delete from bookings where id=$1', [id])
            await tx.query('delete from trips where id=$1', [id])
            await tx.query('commit')
          }
        } finally {
          tx.release()
          await session?.cleanup()
          await db.end()
        }
      }
    })
