import { test, expect } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'

for (const width of [390, 1280])
  for (const locale of ['en', 'zh']) {
    test(`Iris shares and a new diver verifies ${locale} ${width}`, async ({ page, browser }, info) => {
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const pool = await openTiomanBrowserDb()
      const iris = await openTiomanSession(page, 'instructor', true)
      const diver = await browser.newPage({
        baseURL: process.env.TIOMAN_BASE_URL,
        viewport: { width, height: 850 },
      })
      const email = randomUUID() + '@example.com'
      const slug = 'registration-' + randomUUID()
      const checkout = width === 1280
      const verifier = await browser.newPage({
        baseURL: process.env.TIOMAN_BASE_URL,
        viewport: { width, height: 850 },
      })
      const name = 'Mei ' + randomUUID().slice(0, 6)
      const zh = locale === 'zh'
      try {
        for (const tab of [page, diver, verifier])
          await tab.addInitScript((l) => localStorage.setItem('okim-language', l), locale)
        await page.setViewportSize({ width, height: 850 })
        await page.goto('/portal')
        await page.getByRole('tab', { name: zh ? '潜水员' : 'Divers', exact: true }).click()
        await page.getByRole('button', { name: zh ? '创建邀请' : 'Create invitation', exact: true }).click()
        const dialog = page.locator('dialog[open]')
        if (width === 390) await dialog.locator('[name=email]').fill(email)
        else {
          await dialog.getByLabel(zh ? '分享链接' : 'Shareable link').check()
          await dialog.locator('[name=cap]').fill('1')
        }
        await dialog.getByRole('button', { name: zh ? '创建' : 'Create', exact: true }).click()
        const share = page.getByRole('link', { name: zh ? '分享到 WhatsApp' : 'Share to WhatsApp' })
        const url = new URL((await share.getAttribute('href'))!)
        expect(url.hostname).toBe('wa.me')
        const invitation = url.searchParams.get('text')!.match(/https?:\/\/\S+/)![0]
        expect(url.searchParams.get('text')).not.toContain(email)
        if (checkout) {
          await pool.query(
            `insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,balance_due_date,travel_start,travel_end,capacity,currency)
            values ($1,$1,'Island departure','海岛行程',true,'open',1000,300,current_date+20,current_date+40,current_date+43,2,'MYR')`,
            [slug],
          )
          await pool.query(
            'insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,30)',
            [slug],
          )
          for (const kind of ['refund', 'terms', 'privacy'])
            await pool.query(
              'insert into policy_versions(id,kind,version,body_en,body_zh) values ($1,$2,991,$3,$4)',
              [slug + kind, kind, 'Fixture policy', '测试条款'],
            )
          await diver.goto('/book/' + slug)
          await diver.getByText(zh ? '已有邀请链接？' : 'Have an invitation link?').click()
          await diver.locator('[name=link]').fill(invitation)
          await diver.getByRole('button', { name: zh ? '打开邀请' : 'Open invitation' }).click()
          // Checkout also has a name input. Wait for the invitation form before testing its tab order.
          await diver.waitForURL(url => url.pathname === new URL(invitation).pathname && url.searchParams.get('trip') === slug)
        } else await diver.goto(invitation)
        await expect(diver.locator('input[name=name]')).toBeVisible()
        await diver.locator('input[name=name]').focus()
        await diver.keyboard.press('Tab')
        await expect(diver.locator('input[name=email]')).toBeFocused()
        await diver.screenshot({ path: info.outputPath('join.png') })
        if (!zh) expect(await diver.locator('main').innerText()).not.toMatch(/[\u3400-\u9fff]/)
        await diver.locator('[name=name]').fill(name)
        await diver.locator('[name=email]').fill(email)
        await diver.getByRole('button', { name: zh ? '发送验证邮件' : 'Send verification email' }).click()
        await expect(diver.getByRole('status')).toContainText(zh ? '查看邮件' : 'Check your email')
        // Install a known disposable proof on the actual challenge. The production
        // app only persists its digest and the email provider is suppressed.
        const proof = randomUUID().replaceAll('-', '') + '12345678901'
        expect(
          (
            await pool.query('update registration_challenges set digest=$1 where email=$2', [
              createHash('sha256').update(proof).digest('hex'),
              email,
            ])
          ).rowCount,
        ).toBe(1)
        await verifier.goto('/myokim/join/verify?proof=' + proof)
        await verifier.getByRole('button', { name: zh ? '确认邮箱' : 'Confirm email' }).click()
        if (checkout) {
          await expect(verifier).toHaveURL(new RegExp('/book/' + slug + '$'))
          expect((await pool.query('select 1 from bookings where product_id=$1', [slug])).rowCount).toBe(0)
        } else {
          await expect(verifier).toHaveURL(/\/myokim$/)
          await expect(verifier.getByText(name, { exact: true }).first()).toBeVisible()
        }
        await verifier.goto(invitation)
        await expect(verifier.getByRole('status')).toContainText(zh ? '已满' : 'used')
        await expect(
          verifier.getByRole('link', { name: zh ? '进入 My Okim' : 'Continue to My Okim' }),
        ).toBeVisible()
        await page.reload()
        await page.getByRole('tab', { name: zh ? '潜水员' : 'Divers', exact: true }).click()
        await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
        await page
          .getByRole('button', { name: zh ? '查看加入者' : 'View members' })
          .first()
          .click()
        await expect(page.locator('dialog[open]')).toContainText(email)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({ path: info.outputPath('iris-invitation.png') })
        expect(
          (
            await pool.query(
              'select * from registration_joins j join users u on j.user_id=u.id where u.email=$1',
              [email],
            )
          ).rowCount,
        ).toBe(1)
      } finally {
        await verifier.close()
        await diver.close()
        await pool.query('delete from trip_deposits where trip_id=$1', [slug])
        await pool.query('delete from trips where id=$1', [slug])
        await pool.query('delete from policy_versions where id=any($1)', [[slug + 'refund', slug + 'terms', slug + 'privacy']])
        await pool.query('delete from verification_tokens where identifier=$1', [email])
        await pool.query('delete from sessions where "userId" in (select id from users where email=$1)', [email])
        await pool.query('delete from registration_joins where user_id in (select id from users where email=$1)', [
          email,
        ])
        await pool.query(
          'delete from registration_challenges where invitation_id in (select id from registration_invitations where creator=$1)',
          [iris.userId],
        )
        await pool.query(
          "delete from audit_log where meta->>'invitationId' in (select id from registration_invitations where creator=$1)",
          [iris.userId],
        )
        await pool.query('delete from registration_invitations where creator=$1', [iris.userId])
        await pool.query('delete from customers where email=$1', [email])
        await pool.query('delete from users where email=$1', [email])
        await pool.end()
        await iris.cleanup()
      }
    })
  }

test('Iris invites an individual from both rosters and replaces an expired link', async ({
  page,
  browser,
}, info) => {
  const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
  const pool = await openTiomanBrowserDb()
  const iris = await openTiomanSession(page, 'instructor', true)
  const peerPage = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
  const peer = await openTiomanSession(peerPage, 'customer')
  const id = randomUUID()
  const email = id + '@example.com'
  try {
    await pool.query("insert into settings(key,value) values ('instructor_emails',$1)", [{ emails: [peer.email] }])
    await pool.query(
      "insert into tioman_activities(id,kind,instructor_id,shop,start_day,end_day,capacity) select $1,'fun_dive',id,'Rehearsal shop',current_date+7,current_date+7,4 from tioman_instructors where is_iris",
      [id],
    )
    await pool.query(
      "insert into tioman_parties(id,activity_id,organiser_name,organiser_email,intake_channel) values ($1,$1,'Organiser','organiser@example.com','whatsapp')",
      [id],
    )
    await pool.query(
      "insert into tioman_participants(id,activity_id,party_id,name,email,price_minor,deposit_minor) values ($1,$1,$1,'Roster Mei',$2,20000,6000)",
      [id, email],
    )
    await pool.query(
      "insert into bookings(id,guest_email,product_id,currency,original_price_amount,departure_timezone,status,declarations) values($1,$2,$1,'MYR',100,'Asia/Kuala_Lumpur','awaiting_deposit',$3)",
      [id, email, { name: 'Roster Mei' }],
    )
    await pool.query(
      "insert into booking_stages(id,booking_id,position,kind,amount,due_date) values($1,$2,1,'deposit',30,current_date+7),($3,$2,3,'final',70,current_date+14)",
      [id + 'd', id, id + 'f'],
    )
    const deadline = '2099-01-16T05:00:00.000Z'
    await pool.query(
      'insert into overseas_guest_claims(booking_id,deadline,expires_at,points,rm_amount,rule_snapshot) values ($1,$2,$3,100,100,$4)',
      [id, deadline, '2099-12-16T05:00:00Z', {}],
    )
    await peerPage.goto('/portal')
    await expect(peerPage.getByRole('tab', { name: 'Actions', exact: false })).toBeVisible()
    await expect(peerPage.getByRole('tab', { name: 'Divers', exact: true })).toHaveCount(0)
    await page.goto('/portal')
    const tioman = page.locator('#tioman-bookings')
    if ((await tioman.getAttribute('open')) === null) await tioman.locator('summary').first().click()
    await tioman.getByRole('button', { name: 'Invite to My Okim' }).click()
    const dialog = page.locator('dialog[open]')
    await expect(dialog.locator('[name=email]')).toHaveValue(email)
    await dialog.getByRole('button', { name: 'Create', exact: true }).click()
    const share = page.getByRole('link', { name: 'Share to WhatsApp' })
    const guest = page.getByRole('listitem').filter({ has: page.getByText('Roster Mei', { exact: true }) })
    await expect(guest).toHaveCount(1)
    await expect(guest).toContainText('Guest')
    await expect(guest).toContainText('16 Jan 2099')
    await expect(guest).toContainText('Personal invitation expires')
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 })
      for (const zh of [false, true]) {
        if (zh) await page.locator('[data-lang-toggle]').click()
        await expect(guest).toContainText(zh ? '积分领取截止时间' : 'Claim points by')
        await expect(guest).toContainText(zh ? '个人邀请到期时间' : 'Personal invitation expires')
        await expect(guest).toContainText('13:00')
        if (!zh) expect(await guest.innerText()).not.toMatch(/[\u3400-\u9fff]/)
        await guest.scrollIntoViewIfNeeded()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({
          path: info.outputPath('guest-directory-' + width + '-' + (zh ? 'zh' : 'en') + '.png'),
        })
        if (zh) await page.locator('[data-lang-toggle]').click()
      }
    }
    const old = new URL((await share.getAttribute('href'))!).searchParams.get('text')!.split('\n').at(-1)!
    await pool.query(
      "update registration_invitations set created_at=created_at-interval '8 days', expires_at=expires_at-interval '8 days' where creator=$1",
      [iris.userId],
    )
    await page.reload()
    await page.getByRole('tab', { name: 'Divers', exact: true }).click()
    await page.getByRole('button', { name: 'Replace invitation' }).click()
    expect(new URL((await share.getAttribute('href'))!).searchParams.get('text')).not.toContain(old)
    await peerPage.goto(old)
    await expect(peerPage.getByRole('status')).toContainText('expired')
    await page.getByRole('button', { name: 'Close invitation', exact: true }).click()
    await dialog.getByRole('button', { name: 'Close invitation', exact: true }).click()
    await expect(share).toHaveCount(0)
    await page.getByRole('tab', { name: /Trips/ }).click()
    await page.locator('#bookings > summary').click()
    await page.locator('#bookings').getByRole('button', { name: 'Invite to My Okim' }).click()
    await expect(dialog.locator('[name=email]')).toHaveValue(email)
    await dialog.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(share).toBeVisible()
  } finally {
    await pool.query(
      "delete from settings where key='instructor_emails' and value::jsonb->'emails' @> $1::jsonb",
      [JSON.stringify([peer.email])],
    )
    await pool.query('delete from registration_invitations where creator=$1', [iris.userId])
    await pool.query('delete from overseas_guest_claims where booking_id=$1', [id])
    await pool.query('delete from booking_stages where booking_id=$1', [id])
    await pool.query('delete from bookings where id=$1', [id])
    await pool.query('delete from tioman_participants where id=$1', [id])
    await pool.query('delete from tioman_parties where id=$1', [id])
    await pool.query('delete from tioman_activities where id=$1', [id])
    await pool.end()
    await peer.cleanup()
    await peerPage.close()
    await iris.cleanup()
  }
})
