import { expect, test } from '@playwright/test'

test('Iris can publish and clear a WhatsApp contact number', async ({ page, browser }) => {
  const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
  const pool = await openTiomanBrowserDb()
  const iris = await openTiomanSession(page, 'instructor', true)
  const visitor = await browser.newPage({ baseURL: process.env.TIOMAN_BASE_URL })
  const key = 'public_whatsapp'
  const number = '+12025550143'
  const input = page.locator('input[name=number]')
  const form = page.locator('form').filter({ has: input })
  const link = visitor.locator('a[href^="https://wa.me/"]')

  async function settings() {
    await page.goto('/portal')
    await page.locator('#portal-tab-settings').click()
  }
  async function submit() {
    const response = page.waitForResponse(r => r.request().method() === 'POST' && !!r.request().headers()['next-action'])
    await form.getByRole('button').click()
    return response
  }

  const client = await pool.connect()
  try {
    const original = (await client.query('select value, updated_at::text from settings where key=$1', [key])).rows[0]
    try {
      await visitor.goto('/contact')
      if (original?.value.number) await expect(link).toHaveAttribute('href', 'https://wa.me/' + original.value.number.slice(1))
      else await expect(link).toHaveCount(0)
      await settings()
      await input.fill(number)
      expect((await submit()).ok()).toBe(true)
      await visitor.goto('/contact')
      await expect(link).toHaveAttribute('href', 'https://wa.me/12025550143')
      await expect(visitor.getByText(number, { exact: true })).toBeVisible()

      await input.fill('no-number')
      expect(await input.evaluate((field: HTMLInputElement) => field.validity.patternMismatch)).toBe(true)
      // Exercise the server-side check as well as the native input restriction.
      await form.evaluate((element: HTMLFormElement) => { element.noValidate = true })
      await submit()
      expect((await client.query('select value from settings where key=$1', [key])).rows[0].value).toEqual({ number })

      await settings()
      await expect(input).toHaveValue(number)
      await input.fill('')
      expect((await submit()).ok()).toBe(true)
      await visitor.reload()
      await expect(link).toHaveCount(0)
      await expect(visitor.getByText(number, { exact: true })).toHaveCount(0)
    } finally {
      await client.query('begin')
      if (original) {
        await client.query('update settings set value=$2, updated_at=$3 where key=$1', [key, original.value, original.updated_at])
      } else {
        await client.query('delete from settings where key=$1', [key])
      }
      await client.query("delete from audit_log where actor_user_id=$1 and entity='settings' and entity_id=$2", [iris.userId, key])
      await client.query('commit')
    }
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
    await pool.end()
    await iris.cleanup()
    await visitor.close()
  }
})
