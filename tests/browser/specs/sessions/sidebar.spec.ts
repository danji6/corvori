import { expect, type Locator, test } from '@playwright/test'

function sampleTransition(panel: Locator, layer: string) {
  return panel.evaluate(async (panel, layer) => {
    const measure = () =>
      ['expanded', 'collapsed'].flatMap((state) =>
        ['header', 'content', 'footer'].map((slot) => {
          const element = panel.querySelector(
            `[data-slot="sidebar-${state}"] [data-slot="sidebar-${slot}"]`,
          )!
          const { y, height } = element.getBoundingClientRect()
          return { y, height, scrollTop: element.scrollTop }
        })
      )
    const samples = [measure()]
    const toggle = panel.querySelector<HTMLButtonElement>(
      `[data-slot="sidebar-${layer}"] [data-slot="sidebar-toggle"] button:last-child`,
    )!
    toggle.click()
    const start = performance.now()
    do {
      await new Promise(requestAnimationFrame)
      samples.push(measure())
    } while (performance.now() - start < 300)
    return samples
  }, layer)
}

for (const side of ['left', 'right']) {
  test(`${side} sidebar preserves vertical layout throughout collapse and expansion`, async ({ page }) => {
    await page.goto(`/?fixture=sidebar&side=${side}`)
    const panel = page.locator('[data-slot="sidebar-panel"]')
    await expect(panel).toHaveAttribute('data-collapsed', 'false')

    for (const layer of ['expanded', 'collapsed']) {
      const samples = await sampleTransition(panel, layer)

      for (const sample of samples) expect(sample).toEqual(samples[0])
      await expect(panel).toHaveAttribute(
        'data-collapsed',
        String(layer === 'expanded'),
      )
    }
  })
}

test('the sidebar scrollbar appears only on hover and during a drag', async ({ page }) => {
  await page.goto('/?fixture=sidebar&side=right')
  const viewport = page.locator(
    '[data-slot="sidebar-expanded"] [data-slot="sidebar-content"]',
  )
  const thumb = viewport.locator('[data-slot="overlay-scrollbar-thumb"]')
  const scrollTop = () => viewport.evaluate((element) => element.scrollTop)
  const gutter = () =>
    viewport.evaluate(
      (element: HTMLDivElement) => element.offsetWidth - element.clientWidth,
    )

  await expect(viewport).toHaveCSS('scrollbar-width', 'none')
  await expect(thumb).toHaveCSS('opacity', '0')
  expect(await gutter()).toBe(0)

  await viewport.hover()
  await page.mouse.wheel(0, 180)
  await expect.poll(scrollTop).toBeGreaterThan(0)
  await expect(thumb).toHaveCSS('opacity', '0')
  await viewport.locator('[data-slot="overlay-scrollbar"]').hover()
  await expect(thumb).toHaveCSS('opacity', '1')
  expect(await gutter()).toBe(0)

  const beforeDrag = await scrollTop()
  const { x, y, width, height } = (await thumb.boundingBox())!
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x - 50, y + height / 2 + 50)
  await expect(thumb).toHaveCSS('opacity', '1')
  await page.mouse.up()
  await expect.poll(scrollTop).toBeGreaterThan(beforeDrag)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await expect(thumb).toHaveCSS('opacity', '0')
  expect(await gutter()).toBe(0)
})

for (const side of ['left', 'right'] as const) {
  test(`hovering collapsed ${side} sidebar toggle floats without shifting layout or moving vertically`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto('/?fixture=empty-chat&withNavigation&id=other-session')
    const panel = page.locator(`[data-slot="sidebar-panel"][data-side="${side}"]`)
    const surface = panel.locator('[data-slot="sidebar-surface"]')
    const main = page.locator('[data-slot="chat-layout"]')
    const toggleName = side === 'left' ? 'Open sessions' : 'Open session details'
    const toggle = page.getByRole('button', { name: toggleName })

    await expect(panel).toHaveAttribute('data-collapsed', 'true')
    const mainBefore = (await main.boundingBox())!

    // Hovering the collapsed rail (or right edge) must not open the floating sidebar.
    if (side === 'left') {
      await panel.hover({ position: { x: 20, y: 200 } })
    } else {
      expect((await panel.boundingBox())!.width).toBe(0)
      await page.mouse.move(1260, 200)
    }
    await page.waitForTimeout(250)
    await expect(panel).not.toHaveAttribute('data-floating', '')

    // Hovering the toggle opens the floating sidebar without vertical drift.
    const yBefore = (await surface.boundingBox())!.y
    await toggle.hover()
    await expect(panel).toHaveAttribute('data-floating', '')
    const samples = await surface.evaluate(async (element) => {
      const ys: number[] = []
      const start = performance.now()
      do {
        ys.push(Math.round(element.getBoundingClientRect().y))
        await new Promise(requestAnimationFrame)
      } while (performance.now() - start < 240)
      return ys
    })
    for (const y of samples) expect(y).toBe(Math.round(yBefore))
    expect(await main.boundingBox()).toEqual(mainBefore)

    // Moving from the toggle onto the floating surface keeps it open.
    const surfaceBox = (await surface.boundingBox())!
    await page.mouse.move(
      surfaceBox.x + surfaceBox.width / 2,
      surfaceBox.y + 80,
    )
    await page.waitForTimeout(250)
    await expect(panel).toHaveAttribute('data-floating', '')

    // Leaving both the toggle and floating surface closes it without vertical drift.
    await page.mouse.move(640, 360)
    await expect(panel).not.toHaveAttribute('data-floating', '')
    const closeY = (await surface.boundingBox())!.y
    expect(Math.round(closeY)).toBe(Math.round(yBefore))
    expect(await main.boundingBox()).toEqual(mainBefore)

    // Expanding pushes the browser nav pill out into main so the sidebar uses full height.
    const controls = page.locator(`[data-slot="mobile-nav-toggle"][data-side="${side}"]`)
    const otherControls = page.locator(
      `[data-slot="mobile-nav-toggle"][data-side="${
        side === 'left' ? 'right' : 'left'
      }"]`,
    )
    expect((await controls.boundingBox())!.height).toBeCloseTo(
      (await otherControls.boundingBox())!.height,
      0,
    )
    if (side === 'left') {
      const panelBox = (await panel.boundingBox())!
      const controlsBox = (await controls.boundingBox())!
      const toggleBox = (await toggle.boundingBox())!
      const rightToggleBox = (
        await page.getByRole('button', { name: 'Open session details' }).boundingBox()
      )!
      const collapsedHeader = panel.locator(
        '[data-slot="sidebar-collapsed"] [data-slot="sidebar-header"] button',
      ).first()
      const headerButtonBox = (await collapsedHeader.boundingBox())!
      expect(toggleBox.width).toBeCloseTo(rightToggleBox.width, 0)
      expect(toggleBox.height).toBeCloseTo(rightToggleBox.height, 0)
      expect(toggleBox.width).toBeGreaterThan(toggleBox.height)
      expect(controlsBox.x).toBeCloseTo(8, 0)
      expect(controlsBox.x + controlsBox.width / 2).toBeCloseTo(
        panelBox.x + panelBox.width / 2,
        0,
      )
      expect(headerButtonBox.y).toBeGreaterThan(
        controlsBox.y + controlsBox.height,
      )
    }
    await toggle.click()
    await expect(panel).toHaveAttribute('data-collapsed', 'false')
    await expect.poll(async () => {
      const panelBox = (await panel.boundingBox())!
      const controlsBox = (await controls.boundingBox())!
      return side === 'left'
        ? controlsBox.x - (panelBox.x + panelBox.width)
        : panelBox.x - (controlsBox.x + controlsBox.width)
    }).toBeCloseTo(8, 0)
    if (side === 'left') {
      const surface = panel.locator('[data-slot="sidebar-surface"]')
      const header = panel.locator(
        '[data-slot="sidebar-expanded"] [data-slot="sidebar-header"]',
      )
      const footer = panel.locator(
        '[data-slot="sidebar-expanded"] [data-slot="sidebar-footer"]',
      )
      const surfaceBox = (await surface.boundingBox())!
      const headerButtonBox = (await header.locator('button').first().boundingBox())!
      const footerIconBox = (await footer.locator('svg').first().boundingBox())!
      const topGap = headerButtonBox.y - surfaceBox.y
      const bottomGap = surfaceBox.y + surfaceBox.height
        - (footerIconBox.y + footerIconBox.height)
      expect(Math.abs(topGap - bottomGap)).toBeLessThanOrEqual(2)
      expect(topGap).toBeGreaterThanOrEqual(20)
    }
  })
}

test('sidebars stay desktop when collapsed at tablet widths and auto-collapse to protect main', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 820, height: 720 })
  await page.goto('/?fixture=empty-chat&withNavigation&id=other-session')

  const leftPanel = page.locator('[data-slot="sidebar-panel"][data-side="left"]')
  const rightPanel = page.locator('[data-slot="sidebar-panel"][data-side="right"]')
  const main = page.locator('[data-slot="chat-layout"]')
  const openLeft = page.getByRole('button', { name: 'Open sessions' })
  const openRight = page.getByRole('button', { name: 'Open session details' })

  // At 820px collapsed sidebars keep desktop mode; opening one overlays instead of crushing main.
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'true')
  expect((await leftPanel.boundingBox())!.width).toBe(94)
  const mainAt820 = (await main.boundingBox())!
  await openLeft.click()
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'false')
  await expect(leftPanel).toHaveAttribute('data-overlay', '')
  await expect(leftPanel).toHaveAttribute('data-surface-mode', 'floating')
  expect((await main.boundingBox())!.width).toBe(mainAt820.width)
  await page.keyboard.press('Escape')
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'true')

  // At 1050px only one sidebar docks at a time; opening the second auto-collapses the first.
  await page.setViewportSize({ width: 1050, height: 720 })
  await openLeft.click()
  await expect(leftPanel).toHaveAttribute('data-docked', '')
  expect((await main.boundingBox())!.width).toBeGreaterThanOrEqual(560)

  await openRight.click()
  await expect(rightPanel).toHaveAttribute('data-docked', '')
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'true')
  expect((await main.boundingBox())!.width).toBeGreaterThanOrEqual(560)

  // At 1320px both sidebars dock; shrinking suppresses the secondary side and widening restores it.
  await page.setViewportSize({ width: 1320, height: 720 })
  await openLeft.click()
  await expect(leftPanel).toHaveAttribute('data-docked', '')
  await expect(rightPanel).toHaveAttribute('data-docked', '')

  await page.setViewportSize({ width: 1050, height: 720 })
  await expect(leftPanel).toHaveAttribute('data-docked', '')
  await expect(rightPanel).toHaveAttribute('data-collapsed', 'true')
  expect((await main.boundingBox())!.width).toBeGreaterThanOrEqual(560)

  await page.setViewportSize({ width: 1320, height: 720 })
  await expect(leftPanel).toHaveAttribute('data-docked', '')
  await expect(rightPanel).toHaveAttribute('data-docked', '')
})

test('docked resizable sidebar tracks window resizes without lagging or squeezing main', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=sidebar&side=right&resizable=1&tab=browser&initial=640')

  const panel = page.locator('[data-slot="sidebar-panel"]')
  const surface = panel.locator('[data-slot="sidebar-surface"]')
  const expanded = panel.locator('[data-slot="sidebar-expanded"]')
  const main = page.locator('[data-slot="fixture-main"]')

  await expect(panel).toHaveAttribute('data-docked', '')
  expect(Math.round((await panel.boundingBox())!.width)).toBe(640)

  // Shrinking the viewport must clamp the sidebar immediately (no 200ms width transition lag).
  for (const viewportWidth of [1120, 1000, 920, 1180]) {
    await page.setViewportSize({ width: viewportWidth, height: 720 })
    const expectedSidebar = Math.min(640, Math.max(320, viewportWidth - 560))
    const panelBox = (await panel.boundingBox())!
    const surfaceBox = (await surface.boundingBox())!
    const expandedBox = (await expanded.boundingBox())!
    const mainBox = (await main.boundingBox())!

    expect(Math.round(panelBox.width)).toBe(expectedSidebar)
    expect(Math.round(surfaceBox.width)).toBe(expectedSidebar)
    expect(Math.abs(expandedBox.width - expectedSidebar)).toBeLessThanOrEqual(2)
    expect(Math.round(mainBox.width)).toBe(viewportWidth - expectedSidebar)
    expect(mainBox.width).toBeGreaterThanOrEqual(560)
  }
})

test('floating and overlay browser sidebars become resizable when switching to the browser tab', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=sidebar&side=right&resizable=1&collapsed=1&initial=440')

  const panel = page.locator('[data-slot="sidebar-panel"]')
  const surface = panel.locator('[data-slot="sidebar-surface"]')
  const main = page.locator('[data-slot="fixture-main"]')
  const toggle = page.getByRole('button', { name: 'Toggle session details' })
  const browserTab = page.getByRole('tab', { name: 'Browser' })
  const handle = page.getByRole('separator', { name: 'Resize sidebar' })

  // Hovering the toggle opens the floating sidebar on the Session tab without a resize handle.
  await toggle.hover()
  await expect(panel).toHaveAttribute('data-floating', '')
  await expect(handle).toHaveCount(0)

  // Switching to the Browser tab exposes the resize handle on the floating surface.
  await browserTab.click()
  await expect(handle).toBeVisible()
  await expect.poll(async () => Math.round((await surface.boundingBox())!.width)).toBe(
    440,
  )

  // Dragging the handle widens the floating sidebar, persists the width, and keeps it open.
  const handleBox = (await handle.boundingBox())!
  const startX = handleBox.x + handleBox.width / 2
  const startY = handleBox.y + handleBox.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX - 120, startY, { steps: 5 })
  await page.mouse.up()

  await expect.poll(async () => Math.round((await surface.boundingBox())!.width))
    .toBeGreaterThanOrEqual(555)
  await expect(page.getByTestId('saved-width')).not.toHaveText('')
  await page.waitForTimeout(260)
  await expect(panel).toHaveAttribute('data-floating', '')

  // Leaving closes the hover-floating panel; at 820px clicking opens a resizable pinned overlay.
  await page.mouse.move(100, 100)
  await expect(panel).not.toHaveAttribute('data-floating', '')

  await page.setViewportSize({ width: 820, height: 720 })
  await toggle.click()
  await expect(panel).toHaveAttribute('data-overlay', '')
  await expect(handle).toBeVisible()
  await expect(surface).toHaveCSS('opacity', '1')
  await expect.poll(async () => {
    const box = (await surface.boundingBox())!
    return Math.round(box.x + box.width)
  }).toBe(812)
  const mainAt820 = (await main.boundingBox())!.width
  const overlayHandle = (await handle.boundingBox())!
  const overlayX = overlayHandle.x + overlayHandle.width / 2
  const overlayY = overlayHandle.y + overlayHandle.height / 2
  await page.mouse.move(overlayX, overlayY)
  await page.mouse.down()
  await page.mouse.move(overlayX - 80, overlayY, { steps: 4 })
  await page.mouse.up()

  await expect.poll(async () => Math.round((await surface.boundingBox())!.width))
    .toBeGreaterThanOrEqual(620)
  expect((await main.boundingBox())!.width).toBe(mainAt820)
})

test('switching from a wider floating browser tab to Session latches until re-enter and leave', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(
    '/?fixture=sidebar&side=right&resizable=1&collapsed=1&tab=browser&initial=640',
  )

  const panel = page.locator('[data-slot="sidebar-panel"]')
  const surface = panel.locator('[data-slot="sidebar-surface"]')
  const toggle = page.getByRole('button', { name: 'Toggle session details' })
  const sessionTab = page.getByRole('tab', { name: 'Session' })
  const browserTab = page.getByRole('tab', { name: 'Browser' })

  await toggle.hover()
  await expect(panel).toHaveAttribute('data-floating', '')
  await expect.poll(async () => Math.round((await surface.boundingBox())!.width)).toBe(
    640,
  )

  // Clicking Session shrinks the panel out from under the pointer; it must stay latched open.
  const tabBox = (await sessionTab.boundingBox())!
  await sessionTab.click()
  await expect.poll(async () => Math.round((await surface.boundingBox())!.width)).toBe(
    320,
  )
  const shrunkenBox = (await surface.boundingBox())!
  expect(tabBox.x + tabBox.width / 2).toBeLessThan(shrunkenBox.x)

  // Moving the pointer slightly outside while latched must not dismiss the floating sidebar.
  await page.mouse.move(tabBox.x + 20, tabBox.y + 40)
  await page.waitForTimeout(300)
  await expect(panel).toHaveAttribute('data-floating', '')

  // Re-entering the shrunken panel clears the latch so leaving afterwards dismisses it.
  await page.mouse.move(
    shrunkenBox.x + shrunkenBox.width / 2,
    shrunkenBox.y + 120,
  )
  await page.waitForTimeout(100)
  await expect(panel).toHaveAttribute('data-floating', '')

  await page.mouse.move(200, 200)
  await expect(panel).not.toHaveAttribute('data-floating', '')

  // While latched after a shrink, clicking outside still dismisses immediately.
  await toggle.hover()
  await expect(panel).toHaveAttribute('data-floating', '')
  await browserTab.click()
  await expect.poll(async () => Math.round((await surface.boundingBox())!.width)).toBe(
    640,
  )
  await sessionTab.click()
  await expect.poll(async () => Math.round((await surface.boundingBox())!.width)).toBe(
    320,
  )
  await page.mouse.click(200, 200)
  await expect(panel).not.toHaveAttribute('data-floating', '')
})

test('right-clicking and hovering a context menu keeps the floating sidebar open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=sidebar&side=right&resizable=1&collapsed=1')

  const panel = page.locator('[data-slot="sidebar-panel"]')
  const toggle = page.getByRole('button', { name: 'Toggle session details' })
  const target = page.getByTestId('sidebar-context-target')

  await toggle.hover()
  await expect(panel).toHaveAttribute('data-floating', '')

  // Opening a portaled context menu and hovering over it must not dismiss the floating sidebar.
  await target.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const pinItem = menu.getByRole('menuitem', { name: 'Pin item' })
  await pinItem.hover()
  await page.waitForTimeout(300)
  await expect(panel).toHaveAttribute('data-floating', '')
  await expect(menu).toBeVisible()

  // Selecting an item runs the action and keeps the floating sidebar open while over it.
  await pinItem.click()
  await expect(menu).toHaveCount(0)
  await expect(page.getByTestId('last-action')).toHaveText('pin')
  await page.waitForTimeout(250)
  await expect(panel).toHaveAttribute('data-floating', '')

  // Escape dismisses only the context menu; leaving afterwards dismisses the floating sidebar.
  await target.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Duplicate item' }).hover()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(panel).toHaveAttribute('data-floating', '')

  await page.mouse.move(200, 200)
  await expect(panel).not.toHaveAttribute('data-floating', '')
})

test('opening a confirmation dialog from a floating sidebar latches it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=sidebar&side=right&resizable=1&collapsed=1')

  const panel = page.locator('[data-slot="sidebar-panel"]')
  const surface = panel.locator('[data-slot="sidebar-surface"]')
  const toggle = page.getByRole('button', { name: 'Toggle session details' })
  const deleteTrigger = page.getByTestId('sidebar-delete-trigger')

  await toggle.hover()
  await expect(panel).toHaveAttribute('data-floating', '')

  // Opening a confirmation dialog and moving onto its centered buttons keeps the sidebar open.
  await deleteTrigger.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  const cancelButton = dialog.getByRole('button', { name: 'Cancel' })
  await cancelButton.hover()
  await page.waitForTimeout(300)
  await expect(panel).toHaveAttribute('data-floating', '')
  await expect(dialog).toBeVisible()

  // Canceling keeps the floating sidebar latched while the pointer is still outside.
  await cancelButton.click()
  await expect(dialog).toHaveCount(0)
  await page.mouse.move(500, 360)
  await page.waitForTimeout(300)
  await expect(panel).toHaveAttribute('data-floating', '')

  // Re-entering and leaving clears the latch and dismisses the floating sidebar.
  const surfaceBox = (await surface.boundingBox())!
  await page.mouse.move(surfaceBox.x + surfaceBox.width / 2, surfaceBox.y + 80)
  await page.waitForTimeout(100)
  await page.mouse.move(200, 200)
  await expect(panel).not.toHaveAttribute('data-floating', '')

  // Confirming Delete also keeps the floating sidebar latched, and clicking outside dismisses it.
  await toggle.hover()
  await expect(panel).toHaveAttribute('data-floating', '')
  await deleteTrigger.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Delete' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('last-action')).toHaveText('delete')
  await page.waitForTimeout(300)
  await expect(panel).toHaveAttribute('data-floating', '')

  await page.mouse.click(200, 200)
  await expect(panel).not.toHaveAttribute('data-floating', '')

  // Pressing Escape closes only the confirmation dialog; a second Escape dismisses the sidebar.
  await toggle.hover()
  await expect(panel).toHaveAttribute('data-floating', '')
  await deleteTrigger.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.waitForTimeout(250)
  await expect(panel).toHaveAttribute('data-floating', '')

  await page.keyboard.press('Escape')
  await expect(panel).not.toHaveAttribute('data-floating', '')
})

test('revealing a collapsed sidebar floats without pinning and stays latched', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/?fixture=sidebar&side=right&resizable=1&collapsed=1&initial=520')

  const panel = page.locator('[data-slot="sidebar-panel"]')
  const main = page.locator('[data-slot="fixture-main"]')
  const toggle = page.getByRole('button', { name: 'Toggle session details' })
  const revealButton = page.getByTestId('reveal-sidebar')

  await expect(panel).toHaveAttribute('data-collapsed', 'true')
  const mainBefore = (await main.boundingBox())!

  // Revealing from main floats the sidebar without pinning or shifting main.
  await revealButton.click()
  await expect(panel).toHaveAttribute('data-floating', '')
  await expect(panel).toHaveAttribute('data-collapsed', 'true')
  await expect(panel).not.toHaveAttribute('data-docked', '')
  expect(await main.boundingBox()).toEqual(mainBefore)

  // Moving the pointer in main does not dismiss the latched floating sidebar.
  await page.mouse.move(250, 300)
  await page.waitForTimeout(300)
  await expect(panel).toHaveAttribute('data-floating', '')

  // Clicking outside in main dismisses it.
  await page.mouse.click(250, 300)
  await expect(panel).not.toHaveAttribute('data-floating', '')

  // Revealing again and clicking the toggle pins/docks it cleanly.
  await revealButton.click()
  await expect(panel).toHaveAttribute('data-floating', '')
  await toggle.click()
  await expect(panel).toHaveAttribute('data-collapsed', 'false')
  await expect(panel).toHaveAttribute('data-docked', '')
})
