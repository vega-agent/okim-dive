import { writeFile } from 'node:fs/promises'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import type { openTiomanBrowserDb, openTiomanSession } from '../support/tioman-browser.mjs'

type Session = Awaited<ReturnType<typeof openTiomanSession>>
type Portal = {
  pool: Awaited<ReturnType<typeof openTiomanBrowserDb>>
  iris: Session
  peer: Session
  peerPage: Page
}
const keys = ['instructor_emails', 'payment_instructions', 'points_rules', 'default_rm_rate']
const storedOnly = 'another-instructor@example.com'
const policyAuthor = 'p18-policy-author'
const transfer = 'p18-private-transfer'
const editor = '/portal/policies/privacy'

const test = base.extend<{ portal: Portal; storedOwner: boolean }>({
  storedOwner: false,
  portal: async ({ page, browser, storedOwner }, run, info) => {
    const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
    const pool = await openTiomanBrowserDb()
    const peerPage = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
    const sessions: Session[] = []
    let seeded = false
    try {
      expect((await pool.query('select key from settings where key=any($1)', [keys])).rows).toEqual([])
      const iris = await openTiomanSession(page, storedOwner ? 'customer' : 'instructor', true)
      sessions.push(iris)
      const peer = await openTiomanSession(peerPage, 'customer')
      sessions.push(peer)
      await writeFile(info.outputPath('fixture-ids.txt'), [iris.userId, peer.userId].join('\n') + '\n')
      await pool.query(`with policy as (
        insert into policy_versions(id,kind,version,body_en,body_zh,created_by)
        values ('p18-policy','privacy',1,'Sample privacy text','示例',$1))
        insert into settings(key,value) values
        ('instructor_emails',$2),('payment_instructions',$3),('points_rules',$4)`,
        [policyAuthor, { emails: [peer.email, iris.email, storedOnly] }, { en: transfer, zh: transfer }, { capPct: 13 }])
      seeded = true
      await run({ pool, iris, peer, peerPage })
    } finally {
      try {
        if (seeded) {
          await pool.query(`with policy as (delete from policy_versions where id='p18-policy' and created_by=$1),
            audit as (delete from audit_log where actor_user_id=$2 and entity='settings' and entity_id=any($3))
            delete from settings where key=any($3)`, [policyAuthor, sessions[0].userId, keys])
        }
      } finally {
        await Promise.all([...sessions.map(session => session.cleanup()), pool.end(), peerPage.close()])
      }
    }
  },
})

async function unobscured(control: Locator) {
  await expect.poll(() => control.evaluate(element => {
    const { left, width, top, bottom } = element.getBoundingClientRect()
    return [top + 2, bottom - 2].every(y => element.contains(document.elementFromPoint(left + width / 2, y)))
  })).toBe(true)
}

async function checkLayout(page: Page, locale: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (locale === 'en') {
    const main = page.locator('main.portal')
    expect(await main.innerText()).not.toMatch(/[\u3400-\u9fff]/)
    for (const attr of ['placeholder', 'aria-label']) {
      expect.soft((await main.locator('[' + attr + ']').evaluateAll((nodes, key) =>
        nodes.map(node => node.getAttribute(key)).join(' '), attr))).not.toMatch(/[\u3400-\u9fff]/)
    }
  }
}

for (const locale of ['en', 'zh']) for (const width of [390, 1280]) {
  test(`shared portal keeps settings private ${locale} ${width}`, async ({ page, portal }, info) => {
    const { peerPage, peer, iris } = portal
    const zh = locale === 'zh'
    for (const tab of [page, peerPage]) {
      await tab.setViewportSize({ width, height: 900 })
      await tab.addInitScript(lang => localStorage.setItem('okim-language', lang), locale)
    }
    const peerResponse = await peerPage.goto('/portal#settings')
    await expect(peerPage.locator('#portal-tab-money')).toHaveText(zh ? '财务' : 'Money')
    const html = await peerResponse!.text()
    const rsc = await peerPage.request.get('/portal', { headers: { RSC: '1' } })
    expect(rsc.headers()['content-type']).toContain('text/x-component')
    const payload = await rsc.text()
    for (const body of [html, payload]) {
      expect(body.includes('operationalPoints')).toBe(true)
      for (const marker of [iris.email, storedOnly, transfer, policyAuthor, 'paymentInstructions', 'instructorEmails', 'instructorAccess']) {
        expect.soft(body.includes(marker), 'Peer received private field ' + marker).toBe(false)
      }
    }
    await expect.soft(peerPage.locator('#portal-tab-settings, #portal-tab-divers, #portal-panel-settings, #portal-panel-divers')).toHaveCount(0)
    await expect.soft(peerPage.locator('#portal-tab-actions')).toHaveAttribute('aria-selected', 'true')
    await peerPage.locator('#portal-tab-actions').click()
    await checkLayout(peerPage, locale)
    await peerPage.screenshot({ path: info.outputPath('peer.png') })
    await peerPage.locator('#portal-tab-trips').click()
    await expect(peerPage.locator('#portal-panel-trips')).toBeVisible()
    await checkLayout(peerPage, locale)
    await peerPage.locator('#portal-tab-money').click()
    await peerPage.locator('[aria-controls=finance-help]').click()
    await expect(peerPage.locator('#finance-help')).toContainText('13%')
    await checkLayout(peerPage, locale)
    await peerPage.locator('#portal-tab-money').press('ArrowRight')
    await expect.soft(peerPage.locator('#portal-tab-actions')).toBeFocused()
    const initial = await peerPage.request.get(editor, { maxRedirects: 0 })
    expect.soft((await initial.text()).includes(policyAuthor), 'Initial policy response exposed its author').toBe(false)
    expect(initial.status()).toBe(307)
    expect(new URL(initial.headers().location, initial.url()).pathname).toBe('/portal')
    const direct = await peerPage.goto(editor)
    expect.soft((await direct!.text()).includes(policyAuthor)).toBe(false)
    await expect.soft(peerPage).toHaveURL(/\/portal$/)
    await expect.soft(peerPage.locator('.policy-form')).toHaveCount(0)
    await peerPage.goto('/portal#policies')
    await peerPage.reload()
    await expect.soft(peerPage.locator('#portal-panel-actions')).toBeVisible()

    const ownerPage = await page.goto('/portal#policies')
    await expect(page.locator('#portal-panel-settings')).toBeVisible()
    await expect(page.locator('#portal-tab-divers')).toBeVisible()
    for (const marker of [iris.email, storedOnly, transfer, policyAuthor]) expect((await ownerPage!.text()).includes(marker)).toBe(true)
    await page.evaluate(() => window.scrollTo(0,0))
    await page.screenshot({ path: info.outputPath('owner.png') })
    const access = page.locator('form').filter({ has: page.locator('[name=emails]') })
    await expect(access.locator('[name=emails]')).toHaveValue([peer.email, iris.email, storedOnly].join('\n'))
    await expect.soft(access).toContainText(zh ? '网站管理员设置（只读）' : 'Site administrator’s list (read-only)')
    await expect(access).toContainText(iris.email)
    await expect(access.locator('li')).toContainText(zh ? '两份名单' : 'both lists')
    await checkLayout(page, locale)
    const { field, save, error } = accessForm(page)
    await save.evaluate(button => button.scrollIntoView({ block: 'end' }))
    await unobscured(save)
    await unobscured(access.locator('h3'))
    await access.screenshot({ path: info.outputPath('access.png') })
    await field.fill('bad-address')
    await field.press('Tab')
    await expect(save).toBeFocused()
    await save.evaluate(button => button.scrollIntoView({ block: 'end' }))
    await save.press('Enter')
    await expect(error).toContainText(zh ? '有效' : 'valid email')
    await unobscured(error)
    await unobscured(save)
    await page.screenshot({ path: info.outputPath('feedback.png') })
    await field.fill(iris.email)
    await save.click()
    await expect(access.getByRole('status')).toBeVisible()
    await unobscured(access.getByRole('status'))
    await unobscured(save)
    await checkLayout(page, locale)
    await page.locator(`a[href="${editor}"]`).click()
    await expect(page.locator('#policy-body-en')).toHaveValue('Sample privacy text')
  })
}

function accessForm(page: Page) {
  const field = page.locator('textarea[name=emails]')
  const form = page.locator('form').filter({ has: field })
  return { field, save: form.getByRole('button'), error: form.getByRole('alert'), saved: form.getByRole('status') }
}

test('saving, clearing and stale edits use the displayed list revision, even after another settings save', async ({ page, portal }) => {
  const { peer, peerPage, iris } = portal
  const oldTab = await page.context().newPage()
  const current = accessForm(page)
  const old = accessForm(oldTab)
  await peerPage.goto('/portal')
  await expect(peerPage.locator('#portal-panel-actions')).toBeVisible()
  await page.goto('/portal#settings')
  await oldTab.goto('/portal#settings')
  await old.field.fill(peer.email)
  await current.field.fill('bad-address')
  await current.save.click()
  await expect(current.error).toContainText('valid email')
  await expect(current.field).toHaveValue('bad-address')
  await current.field.fill(storedOnly.toUpperCase() + ', ' + storedOnly)
  await current.save.click()
  await expect(current.saved).toBeVisible()
  await expect(current.field).toHaveValue(storedOnly)
  await peerPage.reload()
  await expect(peerPage).toHaveURL(/\/portal\/sign-in$/)
  await current.field.clear()
  await current.save.click()
  await expect(current.saved).toBeVisible()
  await expect(current.field).toHaveValue('')

  // An unrelated revalidation must never pair the old draft with the fresh revision.
  const rate = oldTab.locator('form').filter({ has: oldTab.locator('[name=rmRate]') })
  const refreshed = oldTab.waitForResponse(r => r.request().method() === 'POST' && !!r.request().headers()['next-action'])
  await rate.getByRole('button').click()
  expect((await refreshed).ok()).toBe(true)
  await expect(old.field).toHaveValue(peer.email)
  await old.save.click()
  await expect(old.error).toContainText('Review')
  await expect(old.field).toHaveValue('')
  await old.field.fill(storedOnly)
  await old.save.click()
  await expect(old.saved).toBeVisible()
  // This tab had no background revalidation. A stale response must fetch the current list.
  await current.field.fill(peer.email)
  await current.save.click()
  await expect(current.error).toContainText('Review')
  await expect(current.field).toHaveValue(storedOnly)
  await page.reload()
  await expect(current.field).toHaveValue(storedOnly)
  await expect(page.locator('form').filter({ has: current.field })).toContainText(iris.email)
  await peerPage.goto('/portal')
  await expect(peerPage).toHaveURL(/\/portal\/sign-in$/)
})

test.describe('stored access only', () => {
  test.use({ storedOwner: true })
  test('protect the last owner address, deny unverified, ordinary and expired sessions', async ({ page, portal }) => {
    const { peer, peerPage, iris, pool } = portal
    const { field, save, error, saved } = accessForm(page)
    await pool.query('update users set "emailVerified"=null where id=$1', [peer.userId])
    await peerPage.goto('/portal')
    await expect(peerPage).toHaveURL(/\/portal\/sign-in$/)
    await page.goto('/portal#settings')
    await expect(field).toHaveValue([peer.email, iris.email, storedOnly].join('\n'))
    await field.clear()
    await save.click()
    await expect(error).toContainText('your own')
    await field.fill(iris.email)
    await save.click()
    await expect(saved).toBeVisible()
    await pool.query('update users set "emailVerified"=now() where id=$1', [peer.userId])
    await peerPage.goto(editor)
    await expect(peerPage).toHaveURL(/\/portal\/sign-in$/)
    await pool.query('update sessions set expires=now() - interval \'1 day\' where "userId"=$1', [iris.userId])
    await field.fill(iris.email + '\n' + storedOnly)
    await save.click()
    await expect(error).toContainText('sign in')
    expect((await pool.query("select value from settings where key='instructor_emails'")).rows[0].value.emails).toEqual([iris.email])
    await page.goto(editor)
    await expect(page).toHaveURL(/\/portal\/sign-in$/)
  })
})
