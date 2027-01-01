import { expect } from '@playwright/test'

export async function acceptBookingPolicy(page, { viaButton = false, refund = /\S/, terms = /\S/ } = {}) {
  const checkbox = page.locator('[name=accept_policy]')
  const opener = viaButton ? page.locator('#booking-policies') : checkbox
  const dialog = page.locator('#booking-policy-dialog')
  await expect(checkbox).not.toBeChecked()
  await opener.click()
  await expect(dialog).toBeVisible()
  await expect(checkbox).not.toBeChecked()
  await expect(dialog.getByRole('heading', { name: /Refund policy.*Version|退款政策.*版本/ })).toBeVisible()
  await expect(dialog.locator('.policy-body')).toContainText(refund)
  await expect(dialog.locator('.policy-accept')).toHaveCount(0)
  await dialog.locator('.policy-next').click()
  await expect(dialog.getByRole('heading', { name: /Terms of booking.*Version|预订条款.*版本/ })).toBeVisible()
  await expect(dialog.locator('.policy-body')).toContainText(terms)
  await expect(checkbox).not.toBeChecked()
  await dialog.locator('.policy-accept').click()
  await expect(dialog).toBeHidden()
  await expect(checkbox).toBeChecked()
  await expect(opener).toBeFocused()
}

export async function acceptBookingPrivacy(page) {
  const choice = page.locator('[name=accept_privacy]')
  await expect(choice).not.toBeChecked()
  await choice.check()
}
