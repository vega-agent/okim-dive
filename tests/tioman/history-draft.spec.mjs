import { test, expect } from '@playwright/test'
import { openTiomanSession } from '../support/tioman-browser.mjs'

test('enquiry drafts belong to a single history entry and expire after inactivity', async ({ page }) => {
  await page.clock.install()
  await page.goto('/contact')
  const message = page.locator('#message')
  const text = 'Private enquiry for a family'
  await message.fill(text)
  const stored = await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage, location.href]))
  expect(stored).not.toContain(text)

  await page.locator('.nav-menu a[href="/trips"]').click()
  await page.waitForURL('**/trips')
  await page.locator('.nav-menu a[href="/contact"]').click()
  await expect(message).toHaveValue('')
  await message.fill('A different enquiry')
  await page.goBack()
  await page.waitForURL('**/trips')
  await page.goBack()
  await expect(message).toHaveValue(text)
  await page.goForward()
  await page.waitForURL('**/trips')
  await page.clock.fastForward('00:31:00')
  await page.goBack()
  await expect(message).toHaveValue('')
})

test('signing out clears a prior enquiry draft', async ({ page }) => {
  const diver = await openTiomanSession(page, 'diver')
  try {
    await page.goto('/contact')
    await page.locator('#message').fill('Private member enquiry')
    await page.locator('.nav-menu a[href="/myokim"]').click()
    await page.locator('.account-heading button').click()
    await expect(page.locator('.pilot-hero')).toBeVisible()
    await page.goBack()
    if (new URL(page.url()).pathname === '/myokim') await page.goBack()
    await expect(page.locator('#message')).toHaveValue('')
  } finally {
    await diver.cleanup()
  }
})
