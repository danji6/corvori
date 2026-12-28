import { APP_NAME } from '@cv/core/const'
import { TITLEBAR_HEIGHT } from '@cv/core/desktop'
import { expect, type Locator, test } from '@playwright/test'

test.use({ userAgent: `Mozilla/5.0 ${APP_NAME}Desktop/linux` })

async function expectBelowTitlebar(surface: Locator) {
  await expect(surface).toBeVisible()
  await expect.poll(() =>
    surface.evaluate((element, barHeight) => {
      const rect = element.getBoundingClientRect()
      return rect.top >= barHeight && rect.bottom <= innerHeight
    }, TITLEBAR_HEIGHT)
  ).toBe(true)
}

test('notifications clear the title bar across window sizes', async ({ page }) => {
  await page.goto('/?fixture=notifications&id=other-chat')
  await page.getByRole('button', { name: 'Notify shell', exact: true }).click()
  const toast = page.locator('[data-sonner-toast]')
  await expectBelowTitlebar(toast)
  await page.setViewportSize({ width: 580, height: 470 })
  await expectBelowTitlebar(toast)
  await toast.getByRole('button', { name: 'Minimize' }).click()
  await page.getByRole('button', { name: /Notifications/ }).click()
  await expectBelowTitlebar(page.locator('[data-slot=popover-content]'))
})

test('tall dialogs fit below the title bar in a short window', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 470 })
  await page.goto('/?fixture=script-menus&view=scripts')
  await expectBelowTitlebar(page.getByRole('dialog'))
})
