import { createHash, randomUUID } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import { expect, test as base, type Page, type Locator } from '@playwright/test'
import { acceptBookingPolicy, acceptBookingPrivacy } from '../support/accept-booking-policy.mjs'
import { invitationPath } from '../../src/lib/registration-invitations'
import type { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'

type Session = Awaited<ReturnType<typeof openTiomanSession>>
type Fixture = {
  pool: Awaited<ReturnType<typeof openTiomanBrowserDb>>
  trip: string
  peer: Page
  member: Page
  diver: Session
  peerAccount: Session
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const record = (...ids: string[]) => appendFile(base.info().outputPath('fixture-ids.txt'), ids.join(' ') + '\n')

const test = base.extend<{ recovery: Fixture }>({
  recovery: async ({ browser }, run) => {
    const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
    const pool = await openTiomanBrowserDb()
    const tx = await pool.connect()
    const member = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
    const peer = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
    const trip = 'recovery-' + randomUUID()
    const sessions: Session[] = []
    let seeded = false
    try {
      const diver = await openTiomanSession(member, 'customer')
      sessions.push(diver)
      const peerAccount = await openTiomanSession(peer, 'customer')
      sessions.push(peerAccount)
      await record(trip, diver.userId, peerAccount.userId)
      await tx.query('begin')
      await tx.query("insert into settings(key,value) values ('instructor_emails',$1)", [{ emails: [peerAccount.email] }])
      await tx.query("update customers set name='May Lee' where id=$1", [diver.customerId])
      await tx.query(`insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,
        balance_due_date,travel_start,travel_end,capacity,currency,req_insurance,req_medical)
        values ($1,$1,'Island departure','海岛行程',true,'open',1000,300,current_date+20,current_date+40,current_date+43,1,'MYR',true,false)`, [trip])
      await tx.query('insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,30)', [trip])
      for (const kind of ['terms','refund','privacy']) {
        await tx.query("insert into policy_versions(id,kind,version,body_en,body_zh) values ($1,$2,999,'Test policy','测试条款')", [trip+kind,kind])
      }
      await tx.query('commit')
      seeded = true
      await run({ pool, trip, peer, member, diver, peerAccount })
    } finally {
      try {
        await tx.query('rollback')
        if (seeded) {
          const ids = sessions.map(s => s.userId)
          const where = ' in (select id from bookings where product_id=$1)'
          await tx.query('begin')
          const emails = [...sessions.map(s => s.email), trip+'@example.com']
          await tx.query('delete from sessions where "userId"=any($1)', [ids])
          await tx.query('delete from verification_tokens where identifier=any($1)', [emails])
          await tx.query("delete from audit_log where action='invitation_mail_attempt' and entity_id=any($1)", [emails.map(digest)])
          await tx.query('delete from registration_joins where user_id=$1', [ids[0]])
          await tx.query('delete from registration_challenges where email=$1', [sessions[0].email])
          await tx.query('delete from registration_invitations where creator=$1', [ids[1]])
          await tx.query('delete from audit_log where entity_id'+where+' or actor_user_id=any($2)', [trip,ids])
          await tx.query('delete from payment_allocations where payment_id in (select id from payments where booking_id'+where+')', [trip])
          await tx.query('delete from points_ledger where customer_id=$1', [ids[0]])
          for (const table of ['overseas_guest_mail','payments','payment_claims','invoices','booking_stages']) {
            await tx.query('delete from '+table+' where booking_id'+where, [trip])
          }
          await tx.query('delete from bookings where product_id=$1', [trip])
          await tx.query('delete from trip_deposits where trip_id=$1', [trip])
          await tx.query('delete from trips where id=$1', [trip])
          await tx.query('delete from policy_versions where id=any($1)', [[trip+'terms',trip+'refund',trip+'privacy']])
          await tx.query("delete from settings where key='instructor_emails'")
          await tx.query('commit')
        }
      } finally {
        tx.release()
        await Promise.all([...sessions.map(s => s.cleanup()), pool.end(), peer.close(), member.close()])
      }
    }
  },
})

async function capture(page: Page, name: string, zh: boolean) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  if (!zh) expect(await page.locator('main').innerText()).not.toMatch(/\p{Script=Han}/u)
  await page.screenshot({ path: test.info().outputPath(name + '.png') })
}

async function reachable(control: Locator) {
  await expect(control).toBeFocused()
  await expect.poll(() => control.evaluate(el => {
    const { x, width, top, bottom } = el.getBoundingClientRect()
    return [top+2,bottom-2].every(y => el.contains(document.elementFromPoint(x+width/2,y)))
  })).toBe(true)
}

async function reserve(page: Page, email: string, zh: boolean) {
  const form = page.locator('.checkout-form')
  await form.locator('#guest-email').fill(email)
  await form.locator('#b-name').fill('Mei Tan')
  await form.locator('[name=cert_agency]').selectOption('PADI')
  await form.locator('[name=cert_level]').selectOption('Open Water')
  await form.locator('#b-dives').fill('40')
  await form.locator('#b-emergency-name').fill('Contact')
  await form.locator('#b-emergency-phone').fill('12345678')
  await form.locator('#b-dob').fill('1990-01-01')
  await form.getByRole('radio',{name:zh ? '全部自带' : 'Bring all',exact:true}).click()
  await form.locator('[name=insurance]').check()
  await acceptBookingPolicy(page)
  await acceptBookingPrivacy(page)
  await form.locator('[name=accept_deposits]').check()
  await form.locator('button[type=submit]').click()
  await expect(page.locator('.booking-id')).toBeVisible()
  const reference = await page.locator('.booking-id').innerText()
  await record(reference)
  return reference
}

for (const locale of ['en','zh']) for (const width of [320,390,1280]) {
  const zh = locale === 'zh'
  const viewport = { width, height: width === 320 ? 568 : 844 }
  test(`recover the last seat ${locale} ${width}`, async ({ page, recovery }) => {
    const { pool, trip, peer, member, diver } = recovery
    for (const tab of [page,peer,member]) {
      await tab.setViewportSize(viewport)
      await tab.addInitScript(lang => localStorage.setItem('okim-language',lang),locale)
    }
    await pool.query('update customers set locale=$1 where id=$2',[locale,diver.customerId])
    await page.goto('/book/'+trip)
    const access = page.locator('.checkout-access')
    await expect(access).toContainText(zh ? '登录' : 'sign-in')
    await capture(page,'checkout',zh)
    expect.soft(await access.innerText()).toMatch(zh ? /积分.*付款前/ : /points.*before paying/i)
    const reference = await reserve(page,diver.email,zh)
    await capture(page,'reserved',zh)
    expect.soft(await page.locator('.booking-card').innerText()).toMatch(zh ? /付款前.*教练/ : /instructor before paying/i)
    await member.goto('/myokim')
    await expect(member.locator('main')).not.toContainText(reference)
    await member.goto('/book/'+trip)
    await expect(member.locator('.checkout-form')).toHaveCount(0)

    const response = await peer.goto('/portal')
    expect(await response!.text()).not.toContain('May Lee')
    await expect(peer.locator('#portal-tab-divers')).toHaveCount(0)
    const fromQueue = peer.locator('#requests').getByRole('button',{name:zh ? '关联会员' : 'Link member'})
    await expect(fromQueue).toBeVisible()
    await pool.query("update users set \"emailVerified\"=null where id=$1",[diver.userId])
    await fromQueue.click()
    await expect(peer.locator('dialog[open] [role=alert]')).toContainText(zh ? '核对访客邮箱' : /check the guest email/i)
    await expect(peer.locator('dialog[open] input')).toHaveCount(0)
    await peer.keyboard.press('Escape')
    await pool.query(`update users set "emailVerified"=now() at time zone 'UTC' where id=$1`,[diver.userId])
    // A first-time points claimant may have a verified mailbox but no profile name.
    await pool.query("update customers set name='' where id=$1",[diver.customerId])
    await fromQueue.click()
    const missingName = peer.locator('dialog[open] [role=alert]')
    await expect(missingName).toBeFocused()
    await capture(peer,'name-needed',zh)
    await expect(missingName).toContainText(zh ? /我的 Okim.*个人资料.*称呼/ : /My Okim.*Profile.*name/i)
    await expect(peer.locator('dialog[open] input')).toHaveCount(0)
    await peer.keyboard.press('Escape')
    await member.goto('/myokim')
    await member.locator('#my-tab-profile').click()
    await expect(member.locator('#profile-name')).toHaveValue('')
    await member.locator('#profile-name').fill('May Lee')
    await member.locator('.my-save-row button').click()
    await expect(member.locator('.my-save-row [role=status]')).toHaveText(zh ? '个人资料已保存。' : 'Profile saved.')
    await peer.locator('#portal-tab-trips').click()
    await peer.locator('#bookings > summary').click()
    const row = peer.locator('#booking-'+reference)
    const correction = row.getByRole('button',{name:zh ? '核对访客邮箱' : 'Check guest email'})
    await expect(correction).toBeVisible()
    await correction.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
    await capture(peer,'booking',zh)
    const link = row.getByRole('button',{name:zh ? '关联会员' : 'Link member',exact:true})
    await expect(link).toBeVisible({timeout:1500})
    await link.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
    // An editorial change is allowed without changing the reservation revision.
    await pool.query("update trips set title_en='Updated departure',title_zh='新行程名称' where id=$1",[trip])
    await link.focus()
    await link.press('Enter')
    const dialog = peer.locator('dialog[open]')
    const check = dialog.getByRole('checkbox',{name:zh ? /本人/ : /directly/i})
    const confirm = dialog.getByRole('button',{name:zh ? '确认关联' : 'Confirm link'})
    await expect(check).not.toBeChecked()
    await expect(confirm).toBeDisabled()
    await expect(dialog).toContainText(reference)
    await expect(dialog).toContainText(diver.email)
    await expect(dialog).toContainText('Mei Tan')
    await expect(dialog.getByText('May Lee',{exact:true})).toBeVisible()
    await expect(dialog).toContainText(zh ? /收据.*发票/ : /receipts.*invoice/i)
    expect(await dialog.evaluate(el=>el.scrollWidth <= el.clientWidth+1)).toBe(true)
    await capture(peer,'preview',zh)
    await expect(dialog.getByText(zh ? '新行程名称' : 'Updated departure',{ exact:false })).toBeVisible()
    await check.check()
    await peer.keyboard.press('Escape')
    await reachable(link)
    await link.press('Enter')
    await expect(check).not.toBeChecked()
    await check.check()
    // A history restoration may follow a role change in a different tab.
    await peer.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(dialog.getByText('May Lee',{exact:true})).toHaveCount(0,{timeout:1500})
    await expect(check).toHaveCount(0)
    await peer.keyboard.press('Escape')
    await link.press('Enter')
    await expect(check).not.toBeChecked()
    await check.check()
    if (width === 320) {
      await pool.query("update settings set value='{}' where key='instructor_emails'")
      await check.press('Tab')
      await reachable(confirm)
      await capture(peer,'confirm',zh)
      await confirm.press('Enter')
      await expect(dialog.getByRole('alert')).toContainText(zh ? '权限' : /access/i)
      await expect(dialog.getByText('May Lee',{exact:true})).toHaveCount(0)
      await expect(check).toHaveCount(0)
      await expect(row).toContainText(diver.email)
      await capture(peer,'revoked',zh)
      return
    }
    await pool.query("update customers set name='Mei T.' where id=$1",[diver.customerId])
    await confirm.click()
    await expect(dialog.getByRole('alert')).toContainText(zh ? /更改|变化/ : /changed/i)
    await expect(dialog.getByText('May Lee',{exact:true})).toHaveCount(0)
    await expect(check).toHaveCount(0)
    await expect(row).toContainText(diver.email)
    await capture(peer,'stale',zh)
    await peer.keyboard.press('Escape')
    await link.press('Enter')
    await expect(dialog).toContainText('Mei T.')
    await expect(check).not.toBeChecked()
    await pool.query("insert into points_ledger(id,customer_id,type,points,expires_at) values($1,$2,'manual',100,now()+interval '1 year')",[trip,diver.customerId])
    await check.focus()
    await check.press('Space')
    await check.press('Tab')
    await reachable(confirm)
    await confirm.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expect(row).toContainText('Mei T.')
    await expect(row).toBeFocused()
    await expect(row).toContainText(zh ? '会员预订' : 'Member booking')
    await expect(row).not.toContainText(diver.email)
    await expect(link).toHaveCount(0)
    const apply = row.getByRole('button',{name:zh ? '抵扣积分' : 'Apply points'})
    await expect(apply).toBeVisible()
    await capture(peer,'linked',zh)
    expect((await pool.query('select id, customer_id, guest_email from bookings where product_id=$1',[trip])).rows)
      .toEqual([{ id:reference, customer_id:diver.customerId, guest_email:null }])
    expect((await pool.query('select 1 from points_ledger where booking_id=$1',[reference])).rowCount).toBe(0)
    await apply.click()
    await expect(dialog.locator('[name=points]')).toBeVisible()
    await expect(dialog).toContainText(reference)
    await peer.keyboard.press('Escape')
    await member.goto('/myokim')
    await expect(member.locator('main')).toContainText(reference)
    await capture(member,'member',zh)
    await peer.locator('#portal-tab-actions').click()
    await peer.locator('#requests').getByRole('button',{name:zh ? '登记收款' : 'Record payment'}).click()
    await dialog.locator('[name=receivingAccount]').fill('Fixture')
    await dialog.locator('[name=bankId]').fill(randomUUID())
    await dialog.getByRole('button',{name:zh ? '确认收款' : 'Confirm payment'}).click()
    const receipt = await peer.locator('.portal-payment-confirmation a').getAttribute('href')
    expect(receipt).toMatch(/^\/receipt\//)
    await record(receipt!)
    await member.goto(receipt!)
    await expect(member.locator('.invoice-doc')).toContainText(reference)
    await page.goto(receipt!)
    await expect(page.locator('.invoice-doc')).toHaveCount(0)
    await expect(fromQueue).toHaveCount(0)
    await pool.query("update settings set value='{}' where key='instructor_emails'")
    await peer.goto(receipt!)
    await expect(peer.locator('.invoice-doc')).toHaveCount(0)
  })
}

for (const locale of ['en','zh']) for (const width of [390,1280]) {
  const zh = locale === 'zh'
  test(`sign-in and invitation recovery ${locale} ${width}`, async ({ page, browser, recovery }) => {
    const { pool, trip, diver, peerAccount } = recovery
    await page.setViewportSize({width,height:844})
    await page.addInitScript(lang => localStorage.setItem('okim-language',lang),locale)
    const invite = randomUUID()
    await record(invite)
    await pool.query('insert into registration_invitations(id,creator,operation_key,cap) values($1,$2,$1,1)', [invite,peerAccount.userId])
    const previous = process.env.AUTH_SECRET
    let path: string
    try {
      process.env.AUTH_SECRET = process.env.TIOMAN_TEST_AUTH_SECRET!
      path = invitationPath(invite)+'?trip='+trip
    } finally {
      if (previous === undefined) delete process.env.AUTH_SECRET
      else process.env.AUTH_SECRET = previous
    }
    await pool.query(`update registration_invitations set created_at=created_at-interval '8 days', expires_at=expires_at-interval '8 days'
      where id=$1`,[invite])
    await page.goto(path)
    await expect(page.getByRole('status')).toContainText(zh ? '已过期' : 'expired')
    await capture(page,'expired',zh)
    await pool.query('insert into registration_joins(invitation_id,user_id,customer_id) values($1,$2,$2)',[invite,diver.userId])
    await page.reload()
    await expect(page.getByRole('status')).toContainText(zh ? '已满' : 'used')
    await capture(page,'full',zh)
    await page.getByRole('link',{name:zh ? /登录/ : /Sign in/}).click()
    await expect(page.locator('#guest-email')).toBeVisible()
    await expect(page.locator('#booking-email')).toBeVisible()
    await reachable(page.locator('#booking-email'))
    const proof = randomUUID().replaceAll('-','')+'12345678901'
    await pool.query(`insert into registration_challenges(digest,invitation_id,email,preferred_name,locale,destination,expires_at,consumed_at)
      values($1,$2,$3,'Mei',$4,$5,now()+interval '1 minute',now())`,[digest(proof),invite,diver.email,locale,'/book/'+trip])
    await page.goto('/myokim/join/verify?proof='+proof)
    await page.getByRole('button',{name:zh ? '确认邮箱' : 'Confirm email'}).click()
    await expect(page.getByRole('status')).toContainText(zh ? '已使用' : 'already been used')
    await capture(page,'used',zh)
    await expect.soft(page.getByRole('button',{name:zh ? '确认邮箱' : 'Confirm email'})).toHaveCount(0,{timeout:1000})

    await pool.query("update registration_challenges set consumed_at=null,expires_at=now()-interval '1 minute' where digest=$1",[digest(proof)])
    await page.reload()
    await page.getByRole('button',{name:zh ? '确认邮箱' : 'Confirm email'}).click()
    await expect(page.getByRole('status')).toContainText(zh ? '已过期' : 'expired')
    await expect(page.getByRole('link',{name:zh ? '返回邀请' : 'Return to invitation'})).toBeVisible()
    await expect.soft(page.getByRole('button',{name:zh ? '确认邮箱' : 'Confirm email'})).toHaveCount(0,{timeout:500})
    await pool.query('update registration_invitations set closed_at=now() where id=$1',[invite])
    await page.goto(path)
    await expect(page.getByRole('status')).toContainText(zh ? '关闭' : 'closed')
    await expect(page.getByRole('link',{name:zh ? /登录/ : /Sign in/})).toBeVisible()

    const unknown = trip+'@example.com'
    // Two ordinary customers give each surface a fresh eligible attempt and a throttled retry.
    await pool.query("update settings set value='{}' where key='instructor_emails'")
    for (const booking of [false,true]) {
      const member = booking ? diver : peerAccount
      const destination = booking ? '/book/'+trip : '/myokim'
      const messages: string[] = []
      const responses: string[] = []
      for (const [index,email] of [unknown, member.email, member.email].entries()) {
        const tab = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL, viewport:{width,height:844} })
        try {
          await tab.addInitScript(lang => localStorage.setItem('okim-language',lang),locale)
          await tab.goto(destination)
          if (booking) await tab.locator('.checkout-login summary').click()
          const form = tab.locator(booking ? '.checkout-login form' : 'main form')
          await form.locator('input[type=email]').fill(email)
          const reply = tab.waitForResponse(r => r.request().method()==='POST' && new URL(r.url()).pathname===destination)
          await form.locator('button[type=submit]').click()
          const response = await reply
          const cookies = await response.headerValues('set-cookie')
          // Compare complete cookie side effects without printing any values on failure.
          responses.push(digest(JSON.stringify([response.status(), cookies.sort(), await response.headerValue('x-action-revalidated')])))
          const status = tab.locator(booking ? '.booking-card [role=status]' : 'main [role=status]')
          await expect(status).toHaveText(/\S/)
          const message = (await status.innerText()).replace(email,'').replace(/\d+\s*(s$|秒后可重新发送$)/,'')
          messages.push(message)
          if (email === unknown) {
            await capture(tab,booking ? 'checkout-sign-in' : 'myokim-sign-in',zh)
            expect.soft(message).toMatch(zh ? /如果|若/ : /if /i)
            expect.soft(await tab.locator('main').innerText()).toMatch(zh ? /邀请/ : /invitation/i)
            expect.soft(message).toContain('15')
          }
          if (index === 1) {
            // Use the real provider-created row with a known test-only proof. No URL or token is logged.
            const token = randomUUID()
            const issued = await pool.query('update verification_tokens set token=$1 where identifier=$2',
              [digest(token+process.env.TIOMAN_TEST_AUTH_SECRET),email])
            expect(issued.rowCount).toBe(1)
            const callback = new URL('/api/auth/callback/resend',process.env.TIOMAN_BASE_URL)
            callback.searchParams.set('token',token)
            callback.searchParams.set('email',email)
            // Omit the explicit return URL here to test Auth.js's cookie fallback.
            await tab.goto(callback.href)
            expect(new URL(tab.url()).pathname===destination).toBe(true)
            await expect(tab.locator(booking ? '.booking-signed-in' : '#my-tab-points')).toBeVisible()
          }
        } finally { await tab.close() }
      }
      expect.soft(new Set(messages).size).toBe(1)
      expect.soft(new Set(responses).size, destination+' must have uniform sign-in response headers').toBe(1)
    }
    expect((await pool.query('select 1 from verification_tokens where identifier=$1',[unknown])).rowCount).toBe(0)
    // An invitation can stay open in the browser while another guest takes the last seat.
    await pool.query('update registration_invitations set closed_at=null where id=$1',[invite])
    await page.goto(path)
    await expect(page.getByRole('status')).toContainText(zh ? '已满' : 'used')
    const guest = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
    try {
      await guest.setViewportSize({width,height:844})
      await guest.addInitScript(lang => localStorage.setItem('okim-language',lang),locale)
      await guest.goto(path)
      await guest.getByRole('link',{name:zh ? /登录/ : /Sign in/}).click()
      await reachable(guest.locator('#booking-email'))
      expect.soft(new URL(guest.url()).searchParams.has('signIn')).toBe(false)
      const reference = await reserve(guest,unknown,zh)
      const summary = guest.locator('[role=status] .booking-summary')
      await expect(summary.locator('.trip-payment-row')).toContainText(['MYR 300.00','MYR 700.00'])
      await expect(summary.locator('.booking-id')).toHaveText(reference)
      await expect(guest.locator('.booking-pay-steps')).toBeVisible()
      expect((await pool.query('select id,customer_id from bookings where product_id=$1',[trip])).rows)
        .toEqual([{ id:reference,customer_id:null }])
      await capture(guest,'invitation-reserved',zh)
    } finally { await guest.close() }
    for (const state of ['full','closed','withdrawn']) {
      if (state !== 'full') {
        await pool.query("update trips set status='full',published=$2 where id=$1",[trip,state==='closed'])
        await page.goto(path)
      }
      await page.getByRole('link',{name:zh ? /登录/ : /Sign in/}).click()
      await expect.soft(page.locator('#myokim-email'),state+' departure must allow member sign-in').toBeVisible({timeout:1500})
    }
  })
}
