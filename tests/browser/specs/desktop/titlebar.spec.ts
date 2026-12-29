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

async function expectInTitlebar(control: Locator) {
  const drag = control.page().locator('[data-slot="window-title"] > span')
  await expect.poll(async () => {
    const box = await control.boundingBox()
    const dragBox = await drag.boundingBox()
    if (!box || !dragBox) return false
    const inBar = box.y >= 0 && box.y + box.height <= TITLEBAR_HEIGHT
    const clearsDrag = box.x + box.width <= dragBox.x
      || box.x >= dragBox.x + dragBox.width
    return inBar && clearsDrag
  }).toBe(true)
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

test('standalone sidebar controls stay in the title bar and outside the sidebars', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=empty-chat&withNavigation&id=other-session')
  const leftPanel = page.locator('[data-slot="sidebar-panel"][data-side="left"]')
  const rightPanel = page.locator('[data-slot="sidebar-panel"][data-side="right"]')
  const leftControls = page.locator('[data-slot="mobile-nav-toggle"][data-side="left"]')
  const rightControls = page.locator('[data-slot="mobile-nav-toggle"][data-side="right"]')

  await expect(leftControls).toBeVisible()
  await expect(rightControls).toBeVisible()
  await expect(page.getByRole('button', { name: /Pin sidebar/ })).toHaveCount(0)
  await expect(leftPanel.locator('[data-slot="sidebar-toggle"]')).toHaveCount(0)
  await expect(rightPanel.locator('[data-slot="sidebar-toggle"]')).toHaveCount(0)

  // The left toggle aligns over the collapsed left rail without leaving empty space.
  const openSessions = leftControls.getByRole('button', { name: 'Open sessions' })
  const notifications = rightControls.getByRole('button', { name: /Notifications/ })
  await expectInTitlebar(openSessions)
  await expectInTitlebar(notifications)
  const leftPanelBox = (await leftPanel.boundingBox())!
  const leftToggleBox = (await openSessions.boundingBox())!
  expect(leftToggleBox.width).toBeCloseTo(leftToggleBox.height, 0)
  expect(leftToggleBox.x + leftToggleBox.width / 2).toBeCloseTo(
    leftPanelBox.x + leftPanelBox.width / 2,
    0,
  )

  // Expanding pushes the left toggle into main so the Linux left sidebar uses full height without jumping on collapse.
  await openSessions.click()
  const closeSessions = leftControls.getByRole('button', { name: 'Close sessions' })
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'false')
  await expect.poll(async () => {
    const panelBox = (await leftPanel.boundingBox())!
    const controlsBox = (await leftControls.boundingBox())!
    return controlsBox.x - (panelBox.x + panelBox.width)
  }).toBeCloseTo(8, 0)
  await expectInTitlebar(closeSessions)
  await expectInTitlebar(notifications)
  const expandedHeader = leftPanel.locator(
    '[data-slot="sidebar-expanded"] [data-slot="sidebar-header"]',
  )
  const expandedHeaderY = (await expandedHeader.boundingBox())!.y
  expect(expandedHeaderY).toBeLessThan(16)
  const collapseYs = await Promise.all([
    expandedHeader.evaluate(async (element) => {
      const ys: number[] = []
      const start = performance.now()
      do {
        ys.push(Math.round(element.getBoundingClientRect().y))
        await new Promise(requestAnimationFrame)
      } while (performance.now() - start < 240)
      return ys
    }),
    closeSessions.click(),
  ]).then(([ys]) => ys)
  for (const y of collapseYs) expect(y).toBe(Math.round(expandedHeaderY))
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'true')

  // The Linux right sidebar still reserves the title bar for OS window controls and keeps its layout steady on collapse.
  const openDetails = rightControls.getByRole('button', { name: 'Open session details' })
  await openDetails.click()
  const closeDetails = rightControls.getByRole('button', {
    name: 'Close session details',
  })
  await expect(closeDetails).toBeVisible()
  await expect.poll(async () => {
    const box = (await rightControls.boundingBox())!
    return (await rightPanel.boundingBox())!.x - box.x - box.width
  }).toBeCloseTo(8, 0)
  await expectInTitlebar(closeDetails)
  await expectInTitlebar(notifications)
  const rightExpandedContent = rightPanel.locator(
    '[data-slot="sidebar-expanded"] [data-slot="sidebar-content"]',
  )
  const rightContentY = (await rightExpandedContent.boundingBox())!.y
  expect(rightContentY).toBeGreaterThanOrEqual(TITLEBAR_HEIGHT)

  // Clicking in main keeps a toggled-open sidebar permanently expanded.
  await page
    .locator('[data-slot="chat-layout"]')
    .click({ position: { x: 200, y: 200 } })
  await expect(rightPanel).toHaveAttribute('data-collapsed', 'false')

  await notifications.click()
  await expectBelowTitlebar(page.locator('[data-slot=popover-content]'))
  await page.keyboard.press('Escape')
  await expect(rightPanel).toHaveAttribute('data-collapsed', 'false')
  const rightCollapseYs = await Promise.all([
    rightExpandedContent.evaluate(async (element) => {
      const ys: number[] = []
      const start = performance.now()
      do {
        ys.push(Math.round(element.getBoundingClientRect().y))
        await new Promise(requestAnimationFrame)
      } while (performance.now() - start < 240)
      return ys
    }),
    closeDetails.click(),
  ]).then(([ys]) => ys)
  for (const y of rightCollapseYs) expect(y).toBe(Math.round(rightContentY))
  await expect(openDetails).toBeVisible()

  // Collapsing does not immediately re-open floating while the pointer stays on the toggle.
  await page.waitForTimeout(250)
  await expect(rightPanel).not.toHaveAttribute('data-floating', '')

  // Collapsed right sidebar takes no horizontal space and hovering the right edge does not float.
  expect((await rightPanel.boundingBox())!.width).toBe(0)
  await page.mouse.move(1260, 160)
  await page.waitForTimeout(250)
  await expect(rightPanel).not.toHaveAttribute('data-floating', '')

  await openDetails.hover()
  await expect(rightPanel).toHaveAttribute('data-floating', '')
  await expectBelowTitlebar(rightPanel.locator('[data-slot="sidebar-surface"]'))

  // Clicking the standalone toggle while floating locks it permanently expanded.
  await openDetails.click()
  await expect(rightPanel).toHaveAttribute('data-collapsed', 'false')
  await expect(rightPanel).not.toHaveAttribute('data-floating', '')
  await closeDetails.click()
  await expect(rightPanel).toHaveAttribute('data-collapsed', 'true')

  // Narrow window drawer never embeds the right header controls inside the sidebar.
  await page.setViewportSize({ width: 620, height: 720 })
  await openDetails.click()
  await expect(rightControls).toHaveCount(0)
  await expect(
    page.locator('[data-slot="sidebar-panel"][data-vaul-drawer-direction="right"]'),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(openDetails).toBeVisible()
})

test('custom titlebar buttons align with header controls, invoke actions, and stay usable over dialogs', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = []
    let maximized = false
    const listeners = new Set<(value: boolean) => void>()
    const win = window as unknown as {
      __windowCalls?: string[]
      corvoriWindow?: {
        minimize(): Promise<void>
        toggleMaximize(): Promise<void>
        close(): Promise<void>
        isMaximized(): Promise<boolean>
        onMaximizedChange(listener: (value: boolean) => void): () => void
      }
    }
    win.__windowCalls = calls
    win.corvoriWindow = {
      async minimize() {
        calls.push('minimize')
      },
      async toggleMaximize() {
        calls.push('toggleMaximize')
        maximized = !maximized
        for (const listener of listeners) listener(maximized)
      },
      async close() {
        calls.push('close')
      },
      async isMaximized() {
        return maximized
      },
      onMaximizedChange(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  })

  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=empty-chat&withNavigation&id=other-session')

  const controls = page.locator('[data-slot="window-controls"]')
  const rightControls = page.locator('[data-slot="mobile-nav-toggle"][data-side="right"]')
  const minimize = controls.getByRole('button', { name: 'Minimize' })
  const maximize = controls.getByRole('button', { name: 'Maximize' })
  const close = controls.getByRole('button', { name: 'Close' })

  await expect(controls).toBeVisible()
  await expectInTitlebar(minimize)
  await expectInTitlebar(maximize)
  await expectInTitlebar(close)

  const controlsBox = (await controls.boundingBox())!
  const rightControlsBox = (await rightControls.boundingBox())!
  expect(rightControlsBox.x + rightControlsBox.width).toBeLessThanOrEqual(
    controlsBox.x + 1,
  )

  const navButtonBox = (
    await rightControls.getByRole('button', { name: /Notifications/ }).boundingBox()
  )!
  const minimizeBox = (await minimize.boundingBox())!
  expect(minimizeBox.y + minimizeBox.height / 2).toBeCloseTo(
    navButtonBox.y + navButtonBox.height / 2,
    0,
  )

  await minimize.click()
  await maximize.click()
  const restore = controls.getByRole('button', { name: 'Restore' })
  await expect(restore).toBeVisible()
  await restore.click()
  await expect(maximize).toBeVisible()
  await close.click()

  expect(
    await page.evaluate(
      () => (window as unknown as { __windowCalls?: string[] }).__windowCalls,
    ),
  ).toEqual(['minimize', 'toggleMaximize', 'toggleMaximize', 'close'])

  // Window controls stay clickable above open modal dialogs without closing them.
  await page.goto('/?fixture=script-menus&view=scripts')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await controls.locator('button[aria-label="Minimize"]').click()
  await expect(dialog).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as unknown as { __windowCalls?: string[] }).__windowCalls,
    ),
  ).toEqual(['minimize'])
})
