import { APP_ID } from '@cv/core/const'
import { expect, test } from '@playwright/test'

test('welcome views clear the mobile navigation at narrow and tablet widths', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 568 })
    for (const state of ['noAgent', 'noProviders', '', 'prompts']) {
      await page.goto(`/?fixture=empty-chat&withNavigation&${state}`)
      const navigation = page.locator('[data-slot="mobile-nav-toggle"]')
      await expect(navigation).toHaveCount(2)
      const content = page.locator('[data-slot="chat-layout"]')
      const welcome = state === 'prompts'
        ? content.getByText('I am your configured welcome prompt.')
        : content.getByRole('heading').first()
      await expect(welcome).toBeVisible()
      const navBottom = await navigation.evaluateAll((elements) =>
        Math.max(
          ...elements.map((element) => element.getBoundingClientRect().bottom),
        )
      )
      expect((await welcome.boundingBox())!.y).toBeGreaterThan(navBottom)
      const switchAgent = content.getByRole('button', {
        name: 'Choose another agent',
      })
      if (await switchAgent.count()) {
        expect((await switchAgent.boundingBox())!.y).toBeGreaterThan(navBottom)
      }
    }
  }
})

test('only mount and open session details inside a session', async ({ page }) => {
  const key = `${APP_ID}-ui-settings:owner`
  const right = { collapsed: false }
  await page.addInitScript(({ key, right }) => {
    localStorage.setItem(key, JSON.stringify({ sidebar: { right } }))
  }, { key, right })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=empty-chat&withNavigation')

  const rail = page.locator('[data-slot="sidebar-panel"][data-side="right"]')
  const controls = page.locator('[data-slot="mobile-nav-toggle"][data-side="right"]')
  await expect(rail).toHaveCount(0)
  await expect(controls.getByRole('button', { name: /Notifications/ })).toBeVisible()
  await expect(controls.getByRole('button', { name: /session details/i })).toHaveCount(0)

  await page.evaluate(() => history.pushState(null, '', '/?id=other-session'))
  await expect(rail).toHaveAttribute('data-collapsed', 'false')
  await expect(
    controls.getByRole('button', { name: 'Close session details' }),
  ).toBeVisible()
  await page.evaluate(() => history.back())
  await expect(rail).toHaveCount(0)

  await page.setViewportSize({ width: 375, height: 720 })
  await expect(page.getByRole('button', { name: 'Open sessions' })).toBeVisible()
  const details = page.getByRole('button', { name: 'Open session details' })
  await expect(details).toHaveCount(0)
})
