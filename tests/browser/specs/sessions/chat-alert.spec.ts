import { expect, test } from '@playwright/test'

test('dismissing a retry countdown hides the alert and keeps the stream active', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&contextReset&retrying')
  const alert = page.locator('[data-slot="chat-dock-alert"] [data-slot="alert-message"]')
  await expect(alert.getByRole('button', { name: 'Retry now' })).toBeVisible()
  await alert.getByRole('button', { name: 'Dismiss error' }).click()
  await expect(alert).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
})
