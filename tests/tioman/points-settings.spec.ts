import { expect, test } from '@playwright/test'

const settingKeys = ['points_rules', 'tioman_rewards']
const legacyRules = { earnRate: 4, redeemValue: 0.05, expiryMonths: 9, capPct: 15 }

for (const locale of ['en', 'zh']) {
  for (const width of [390, 1280]) {
    test(`Iris edits earning, redemption and Welcome Points in ${locale} at ${width}px`, async ({ page }, info) => {
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const pool = await openTiomanBrowserDb()
      const iris = await openTiomanSession(page, 'instructor', true)
      const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
      const rate = page.getByLabel(t('Points to redeem RM1', '抵扣 RM1 所需积分'), { exact: true })
      const earning = page.getByLabel(t('RM spent to earn 1 point', '赚取 1 积分所需消费金额（RM）'), { exact: true })
      const openWater = page.getByLabel(t('Open Water Welcome Points', '开放水域课程迎新积分'), { exact: true })
      const advanced = page.getByLabel(t('Advanced Open Water Welcome Points', '进阶开放水域课程迎新积分'), {
        exact: true,
      })
      const pointsForm = page.locator('form').filter({ has: rate })
      const welcomeForm = page.locator('form').filter({ has: advanced })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      let seeded = false

      async function showSettings() {
        await page.goto('/portal')
        await page.locator('#portal-tab-settings').click()
        await expect(page.locator('#portal-panel-settings')).toBeVisible()
      }
      async function save(form: typeof pointsForm) {
        const response = page.waitForResponse(
          (res) => res.request().method() === 'POST' && Boolean(res.request().headers()['next-action']),
        )
        await form.getByRole('button').click()
        expect((await response).ok()).toBe(true)
      }
      try {
        // These global settings are shared by the local suites. Use only an empty, attested fixture DB.
        expect(
          (await pool.query('SELECT key FROM settings WHERE key = ANY($1::text[])', [settingKeys])).rows,
        ).toEqual([])
        await pool.query("INSERT INTO settings (key,value) VALUES ('points_rules',$1)", [legacyRules])
        seeded = true
        await page.setViewportSize({ width, height: 900 })
        await page.addInitScript((lang) => localStorage.setItem('okim-language', lang), locale)
        await showSettings()
        await page.locator('#portal-tab-money').click()
        await page.locator('[aria-controls=finance-help]').click()
        await expect(page.locator('#finance-help')).toContainText('15%')
        await page.locator('#portal-tab-settings').click()
        await expect(rate).toHaveValue('20')
        await expect(earning).toHaveValue('1')
        await expect(pointsForm).toContainText(t('20 points = RM1', '20 积分 = RM1'))
        await expect(openWater).toHaveValue('')
        await expect(advanced).toHaveValue('')

        const welcomeExpiry = pointsForm.locator('[name=welcomeExpiryMonths]')
        await expect(welcomeExpiry).toHaveValue('12')
        await welcomeExpiry.fill('18')
        await rate.fill('25')
        await expect(pointsForm).toContainText(t('25 points = RM1', '25 积分 = RM1'))
        await earning.fill('0')
        expect(await earning.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(false)
        await earning.fill('2.50')
        await expect(earning).toHaveAccessibleDescription(t('Every RM2.50 spent earns 1 point.', '每消费满 RM2.50 可获 1 积分。'))
        await save(pointsForm)
        await showSettings()
        await expect(rate).toHaveValue('25')
        await expect(earning).toHaveValue('2.5')
        await expect(welcomeExpiry).toHaveValue('18')
        await expect(pointsForm.locator('[name=expiryMonths]')).toHaveValue('9')
        await expect(pointsForm.locator('[name=capPct]')).toHaveValue('15')
        await expect(openWater).toHaveValue('')
        await openWater.fill('425')
        await openWater.press('Tab')
        await expect(advanced).toBeFocused()
        await advanced.fill('975')
        await save(welcomeForm)
        await showSettings()
        await expect(openWater).toHaveValue('425')
        await expect(advanced).toHaveValue('975')
        await expect(rate).toHaveValue('25')
        for (const [name, form] of [
          ['redemption', pointsForm],
          ['welcome', welcomeForm],
        ] as const) {
          if (locale === 'en') expect(await form.innerText()).not.toMatch(/[\u3400-\u9fff]/)
          await expect(form).toBeVisible()
          await form.screenshot({ path: info.outputPath(name + '.png') })
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        expect(errors).toEqual([])
      } finally {
        try {
          if (seeded) {
            const client = await pool.connect()
            try {
              await client.query('BEGIN')
              await client.query('DELETE FROM settings WHERE key = ANY($1::text[])', [settingKeys])
              await client.query("DELETE FROM audit_log WHERE actor_user_id=$1 AND entity='settings'", [
                iris.userId,
              ])
              await client.query('COMMIT')
            } catch (error) {
              await client.query('ROLLBACK')
              throw error
            } finally {
              client.release()
            }
          }
        } finally {
          await pool.end()
          await iris.cleanup()
        }
      }
    })
  }
}
