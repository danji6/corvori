import { expect, test } from '@playwright/test'

test('message rail reaches unloaded messages and keeps scrollbar targets separate', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 800, height: 720 })
  await page.goto('/?fixture=notes&id=notes&footerScroll&unloaded&extraNotes=60')
  const rail = page.getByRole('toolbar', { name: 'Jump to message' })
  const track = page.locator(
    '[data-slot="chat-layout"] > [data-slot="overlay-scrollbar-layer"] > [data-slot="overlay-scrollbar"]',
  )
  const thumb = track.locator('[data-slot="overlay-scrollbar-thumb"]')
  const transcript = page.locator('.chat-transcript-column')
  const firstText = transcript.getByText('Content for before0', { exact: true })
  const latestText = transcript.getByText('Content for after34', { exact: true })
  const latest = rail.getByRole('button', { name: 'User message · 70 of 70' })
  await expect(rail).toBeVisible()
  await page.evaluate(async () => {
    await document.fonts.ready
    window.scrollTo(0, document.documentElement.scrollHeight)
  })
  await expect(latest).toBeInViewport()
  await expect(latest).toHaveAttribute('aria-current', 'true')
  await expect(rail).toHaveAttribute('data-more-above')
  await expect(rail).not.toHaveAttribute('data-more-below')
  await expect(firstText).toHaveCount(0)

  const edge = (await track.boundingBox())!.x
  const area = (await rail.boundingBox())!
  const column = (await transcript.boundingBox())!
  expect(area.y + area.height / 2).toBeCloseTo(720 / 2, 0)
  expect(area.y + area.height).toBeLessThanOrEqual(
    (await page.locator('[data-slot="chat-dock"]').boundingBox())!.y,
  )
  expect(edge - area.x - area.width).toBeCloseTo(8, 0)
  expect(column.x + column.width).toBeLessThan(area.x)
  await latest.hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(
    'Content for after34',
  )
  await expect(thumb).toHaveCSS('opacity', '0')
  await latest.press('Home')
  const first = rail.getByRole('button', { name: 'User message · 1 of 70' })
  await expect(first).toBeFocused()
  await expect(firstText).toBeInViewport()
  await expect(first).toHaveAttribute('aria-current', 'true')
  await expect(rail).not.toHaveAttribute('data-more-above')
  await expect(rail).toHaveAttribute('data-more-below')
  await expect(thumb).toHaveCSS('opacity', '0')
  await first.press('End')
  await expect(latestText).toBeInViewport()
  await expect(latest).toBeFocused()
  await expect(thumb).toHaveCSS('opacity', '0')
  await track.hover()
  await expect(thumb).toHaveCSS('opacity', '1')
})

test('message rail shows a compact Markdown preview on hover and focus', async ({ page }) => {
  await page.goto('/?fixture=notes&id=notes&keyboardEdit=preview')
  const rail = page.getByRole('toolbar', { name: 'Jump to message' })
  const mark = rail.getByRole('button', { name: 'User message · 1 of 1' })
  const preview = page.locator('[data-slot="message-navigation-preview"]')
  await expect(mark).toBeVisible()
  await expect(preview).toHaveCount(0)
  await mark.hover()
  await expect(preview.getByRole('heading')).toHaveText('Progress')
  await expect(preview.locator('li strong')).toHaveText('Done')
  await expect(preview.locator('code')).toHaveText('bun test')
  await expect(preview).toContainText('Details')
  await expect(preview.locator('a, img')).toHaveCount(0)
  expect(await preview.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  await page.mouse.move(10, 10)
  await expect(preview).toBeHidden()
  await page.keyboard.press('Tab')
  await mark.focus()
  await expect(preview.locator('strong')).toHaveText('Done')
  await page.keyboard.press('Escape')
  await expect(preview).toBeHidden()
})

test('message rail centers and compresses its targets before scrolling', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1100, height: 900 })
  await page.goto('/?fixture=notes&id=notes&composer')
  const rail = page.getByRole('toolbar', { name: 'Jump to message' })
  const mark = rail.getByRole('button', { name: 'User message · 16 of 32' })
  await expect(mark).toBeInViewport()
  const center = async () => {
    const stack = (await rail.boundingBox())!
    return stack.y + stack.height / 2
  }
  await expect.poll(center).toBeCloseTo(900 / 2, 0)
  expect((await rail.boundingBox())!.height).toBe(32 * 16)
  await expect(rail).not.toHaveAttribute('data-more-above')
  await expect(rail).not.toHaveAttribute('data-more-below')
  await mark.hover()
  const widths = await mark.evaluate(element => {
    const sizes: number[] = []
    for (
      let node: Element | null = element;
      node && sizes.length < 5;
      node = node.nextElementSibling
    ) {
      sizes.push(node.firstElementChild!.getBoundingClientRect().width)
    }
    return sizes
  })
  for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeLessThan(widths[i - 1])
  await mark.click()
  await expect(mark).toHaveAttribute('aria-current', 'true')
  const transcript = page.locator('.chat-transcript-column')
  await expect(transcript.getByText('Content for history15', { exact: true }))
    .toBeInViewport()
  await page.setViewportSize({ width: 1100, height: 700 })
  const step = async () => (await mark.boundingBox())!.height
  await expect.poll(center).toBeCloseTo(700 / 2, 0)
  await expect.poll(step).toBeLessThan(16)
  expect(await step()).toBeGreaterThan(12)
  await page.setViewportSize({ width: 1100, height: 540 })
  await expect.poll(center).toBeCloseTo(540 / 2, 0)
  await expect.poll(step).toBeLessThan(12)
  await expect(rail.getByRole('button')).toHaveCount(32)
  await expect(rail.getByRole('button').first()).toBeInViewport({ ratio: 0.99 })
  await expect(rail.getByRole('button').last()).toBeInViewport({ ratio: 0.99 })
  await page.setViewportSize({ width: 1100, height: 300 })
  await expect.poll(step).toBe(9)
  await expect.poll(center).toBeCloseTo(300 / 2, 0)
  await expect.poll(() => rail.evaluate(el => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(0)
  await expect(rail).toHaveAttribute('data-more-above')
  await expect(rail).toHaveAttribute('data-more-below')
  const activeCenter = () => rail.locator('[aria-current]').evaluate(el => {
    const box = el.getBoundingClientRect()
    return box.top + box.height / 2
  })
  await expect.poll(activeCenter).toBeCloseTo(300 / 2, 0)

  // Jumping between visible marks should leave them in place.
  const target = rail.getByRole('button', { name: 'User message · 11 of 32' })
  const offset = await rail.evaluate(el => el.scrollTop)
  await target.click()
  await expect(target).toHaveAttribute('aria-current', 'true')
  await expect(transcript.getByText('Content for history10', { exact: true }))
    .toBeInViewport()
  expect(await rail.evaluate(el => el.scrollTop)).toBe(offset)
  await target.press('ArrowDown')
  await expect(rail.getByRole('button', { name: 'User message · 12 of 32' }))
    .toBeFocused()
  expect(await rail.evaluate(el => el.scrollTop)).toBe(offset)
})

test('message rail holds still until scrolling takes the active line past an edge', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 300 })
  await page.goto('/?fixture=notes&id=notes&composer')
  const rail = page.getByRole('toolbar', { name: 'Jump to message' })
  const active = rail.locator('[aria-current]')
  const offset = () => rail.evaluate(el => el.scrollTop)
  await expect(active).toHaveAccessibleName('User message · 32 of 32')
  await expect(rail).toHaveAttribute('data-more-above')
  const bottom = await offset()

  await page.mouse.move(500, 140)
  const distance = await page.evaluate(() => document.documentElement.scrollHeight * 0.35)
  await page.mouse.wheel(0, -distance)
  await expect(active).not.toHaveAccessibleName('User message · 32 of 32')
  await expect(active).toBeInViewport({ ratio: 0.99 })
  expect(await offset()).toBe(bottom)

  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(active).toHaveAccessibleName('User message · 1 of 32')
  await expect.poll(offset).toBe(0)
  await page.mouse.wheel(0, distance)
  await expect(active).not.toHaveAccessibleName('User message · 1 of 32')
  await expect(active).toBeInViewport({ ratio: 0.99 })
  expect(await offset()).toBe(0)

  await page.mouse.wheel(0, distance)
  await expect.poll(offset).toBeGreaterThan(0)
  const gap = await rail.evaluate(el => {
    const line = el.querySelector('[aria-current]')!
    return el.getBoundingClientRect().bottom - line.getBoundingClientRect().bottom
  })
  expect(gap).toBeCloseTo(0, 0)
})

test('message rail hides when the chat pane or viewport is narrow', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1000, height: 720 })
  await page.goto('/?fixture=notes&id=notes&composer')
  const rail = page.getByRole('toolbar', { name: 'Jump to message' })
  const transcript = page.locator('.chat-transcript-column')
  await expect(rail).toBeVisible()

  // Narrowing the chat pane below 42rem hides the rail and re-centers the transcript.
  const styleTag = await page.addStyleTag({
    content: '[data-slot="chat-layout"] { width: 620px; margin-inline: auto; }',
  })
  await expect(rail).toBeHidden()
  const pane = (await page.locator('[data-slot="chat-layout"]').boundingBox())!
  const column = (await transcript.boundingBox())!
  const leftGap = column.x - pane.x
  const rightGap = pane.x + pane.width - (column.x + column.width)
  expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(2)

  // Mobile viewports below 48rem also keep the rail hidden.
  await styleTag.evaluate((el) => el.parentNode?.removeChild(el))
  await page.setViewportSize({ width: 700, height: 720 })
  await expect(rail).toBeHidden()

  // Widening back above both thresholds restores the rail.
  await page.setViewportSize({ width: 800, height: 720 })
  await expect(rail).toBeVisible()
})

test.describe('touch navigation', () => {
  test.use({ hasTouch: true })

  test('touch readers keep normal scrolling without rails', async ({ page }) => {
    await page.goto('/?fixture=notes&id=notes&composer&thinkingWork=long')
    await page.getByRole('button', { name: 'Toggle latest thinking' }).click()
    await expect(page.getByRole('region', { name: 'Reasoning' })).toBeVisible()
    await expect(page.getByRole('toolbar', { name: /^Jump to/ })).toHaveCount(0)
  })
})
