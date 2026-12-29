import { APP_ID } from '@cv/core/const'
import { expect, type Page, test } from '@playwright/test'

const fixture = '/?fixture=notes&id=notes&keyboardEdit&activeAgent&reword'

async function openReword(page: Page, selectionText = 'Change this.') {
  const selected = page.getByText(selectionText, { exact: true })
  await selected.waitFor({ state: 'visible' })
  // Center the target clear of the sticky composer, let the scroll event reach virtua,
  // and wait until virtua releases its scroll pointer-events lock.
  await selected.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await page.evaluate(() =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  )
  await expect(selected).toHaveCSS('pointer-events', 'auto')
  await selected.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await selected.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Reword Selection', exact: true }).click()
  return page.getByRole('dialog', { name: 'Reword', exact: true })
}

async function openCombinedPicker(reword: ReturnType<Page['getByRole']>, page: Page) {
  await reword.getByRole('button', { name: 'Select reword agent and model' }).click()
  return page.getByRole('dialog', { name: 'Reword agent and model picker' })
}

test('keeps the previous one-sided context setting as earlier messages', async ({ page }) => {
  await page.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({
      chats: { notes: { modelId: 'fixture-first', context: 16384 } },
    }))
  }, `${APP_ID}-reword:owner`)
  await page.goto(fixture)
  const reword = await openReword(page)
  await expect(reword.getByRole('slider', { name: 'Earlier messages' }))
    .toHaveAttribute('aria-valuetext', '16k tokens')
  await expect(reword.getByRole('slider', { name: 'Later messages' }))
    .toHaveAttribute('aria-valuetext', '0 tokens')
  await expect(reword.getByRole('checkbox')).toHaveCount(0)
})

test('keeps Reword in place as prompt grows and supports Cancel', async ({ page }) => {
  const viewport = { width: 420, height: 520 }
  await page.setViewportSize(viewport)
  await page.goto(fixture)
  const reword = await openReword(page)
  const positioner = reword.locator('..')
  const prompt = reword.getByRole('textbox', { name: 'Prompt', exact: true })
  await expect(prompt).toBeFocused()
  const initial = await positioner.boundingBox()
  if (!initial) throw new Error('Missing Reword positioner')

  await prompt.fill('Make this clearer.\n'.repeat(30))
  await expect.poll(async () => (await positioner.boundingBox())?.height)
    .toBeGreaterThan(initial.height)
  expect(await positioner.boundingBox()).toMatchObject({ x: initial.x, y: initial.y })

  await expect(reword.getByRole('button', { name: 'Close Reword' })).toHaveCount(0)
  await expect(reword.getByRole('button', { name: 'Prompts' })).toBeVisible()
  await expect(reword.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
  await expect(reword.getByRole('button', { name: 'Reword', exact: true })).toBeVisible()

  await reword.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(reword).toHaveCount(0)
})

for (const direction of ['grows', 'shrinks'] as const) {
  test(`applies rewrite in-place, keeps it aligned when message ${direction}, and supports Undo`, async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 650 })
    const grows = direction === 'grows'
    const size = grows ? 'longRewordPreview' : 'shortReword'
    const selection = grows ? 'Change this.' : 'Change this. '.repeat(32).trimEnd()
    const rewrittenLine = grows ? 'Rewritten paragraph with more detail.' : 'Rewritten.'
    await page.goto(`${fixture}&${size}&scrollReword`)
    // Wait until initial scroll-to-bottom has settled and dismissed the loading overlay.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    await expect(page.locator('.transcript-loader-enter')).toHaveCount(0)
    const reword = await openReword(page, selection)
    const highlight = page.locator('[data-slot="message-text-highlight"]')
    const before = await highlight.evaluateAll((lines) =>
      Math.min(...lines.map((line) => line.getBoundingClientRect().top))
    )

    await reword.getByRole('button', { name: 'Reword', exact: true }).click()
    await expect(reword).toHaveCount(0)

    const undoBar = page.getByRole('dialog', { name: 'Reword result' })
    await expect(undoBar).toBeVisible()

    const rewritten = page.locator('[data-slot="text-block"] strong')
    await expect(rewritten.first()).toHaveText(rewrittenLine)
    await expect(rewritten.last()).toHaveText(rewrittenLine)
    const firstLine = await rewritten.first().evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getClientRects()[0].top
    })
    expect(Math.abs(firstLine - (before + 1))).toBeLessThan(3)
    if (grows) expect(await highlight.count()).toBeGreaterThan(1)
    else await expect(highlight).toHaveCount(1)

    // Undo restores the original text in-place and reopens the Reword popover.
    await undoBar.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Reword', exact: true })).toBeVisible()
    await expect(rewritten.first()).toHaveText(selection)
  })
}

test('reuses combined picker, auto-adjusts sliders on agent/model switch, and manages saved prompts', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto(fixture)
  let reword = await openReword(page)
  const prompt = reword.getByRole('textbox', { name: 'Prompt', exact: true })
  const earlier = reword.getByRole('slider', { name: 'Earlier messages' })
  const later = reword.getByRole('slider', { name: 'Later messages' })
  const pickerTrigger = reword.getByRole('button', {
    name: 'Select reword agent and model',
  })
  await expect(prompt).toBeFocused()
  const highlight = page.locator('[data-slot="message-text-highlight"]')
  await expect(highlight).toBeVisible()

  // Defaults to cache-safe Full / 0 with "Current agent (cached)".
  await expect(earlier).toHaveAttribute('aria-valuetext', 'Full')
  await expect(later).toHaveAttribute('aria-valuetext', '0 tokens')
  await expect(pickerTrigger).toHaveText('Current agent (cached)')

  // Verify the 1k snap point via keyboard stepping from 0.
  await later.press('ArrowRight')
  await expect(later).toHaveAttribute('aria-valuetext', '1k tokens')
  await later.press('ArrowRight')
  await expect(later).toHaveAttribute('aria-valuetext', '2k tokens')
  await later.press('Home')
  await expect(later).toHaveAttribute('aria-valuetext', '0 tokens')

  // Switching model away from session default snaps sliders to 1k / 1k.
  let combined = await openCombinedPicker(reword, page)
  await combined.getByText('Second model', { exact: true }).click()
  await combined.getByRole('button', { name: 'Low', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(earlier).toHaveAttribute('aria-valuetext', '1k tokens')
  await expect(later).toHaveAttribute('aria-valuetext', '1k tokens')
  await expect(pickerTrigger).toHaveText('Current agent')

  // Switching model back to session default restores Full / 0 and "(cached)".
  combined = await openCombinedPicker(reword, page)
  await combined.getByText('First model', { exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(earlier).toHaveAttribute('aria-valuetext', 'Full')
  await expect(later).toHaveAttribute('aria-valuetext', '0 tokens')
  await expect(pickerTrigger).toContainText('Current agent (cached)')

  // Switching to a separate agent snaps to 1k / 1k and is remembered per session.
  combined = await openCombinedPicker(reword, page)
  await combined.getByRole('tab', { name: 'All agents' }).click()
  await combined.getByText('Copy Editor', { exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(pickerTrigger).toContainText('Copy Editor')
  await expect(earlier).toHaveAttribute('aria-valuetext', '1k tokens')
  await expect(later).toHaveAttribute('aria-valuetext', '1k tokens')

  await prompt.fill('Make it clearer.')
  await page.mouse.click(4, 4)
  await expect(reword).toBeVisible()
  await reword.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(reword).toHaveCount(0)
  await expect(highlight).toHaveCount(0)

  // Reload and verify agent, effort, and slider values persisted per session.
  await page.reload()
  reword = await openReword(page)
  await expect(reword.getByRole('button', { name: 'Select reword agent and model' }))
    .toContainText('Copy Editor')
  await expect(reword.getByRole('slider', { name: 'Earlier messages' }))
    .toHaveAttribute('aria-valuetext', '1k tokens')
  await expect(reword.getByRole('slider', { name: 'Later messages' }))
    .toHaveAttribute('aria-valuetext', '1k tokens')

  // Icon-only bookmark Prompts button in header manages recents & saved prompts.
  await reword.getByRole('button', { name: 'Prompts' }).click()
  const picker = page.getByRole('dialog', { name: 'Reword prompts' })
  await picker.getByRole('button', { name: 'Save prompt: Make it clearer.' }).click()
  const save = page.getByRole('dialog', { name: 'Save prompt' })
  await save.getByRole('textbox', { name: 'Prompt title' }).fill('Clarity')
  await save.getByRole('button', { name: 'Save', exact: true }).click()
  const savedPrompt = picker.getByRole('button', { name: 'Clarity', exact: true })
  await expect(savedPrompt).toBeVisible()
  await picker.getByRole('tab', { name: 'Recent' }).click()
  await picker.getByRole('button', { name: 'Clear recents' }).click()
  await expect(picker.getByText('No recent prompts')).toBeVisible()
  await picker.getByRole('tab', { name: 'Saved' }).click()
  await savedPrompt.click()
  await expect(reword.getByRole('textbox', { name: 'Prompt', exact: true }))
    .toHaveValue('Make it clearer.')

  await reword.getByRole('button', { name: 'Prompts' }).click()
  await picker.getByRole('tab', { name: 'Saved' }).click()
  const deletePrompt = picker.getByRole('button', { name: 'Delete prompt: Clarity' })
  const confirm = page.getByRole('alertdialog', { name: 'Delete prompt?' })
  await deletePrompt.click()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(deletePrompt).toBeVisible()
  await deletePrompt.click()
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(picker.getByText('No saved prompts')).toBeVisible()
  await reword.getByRole('button', { name: 'Prompts' }).click()

  // Submit applies in-place and sends the chosen agent + context.
  await reword.getByRole('button', { name: 'Reword', exact: true }).click()
  const undoBar = page.getByRole('dialog', { name: 'Reword result' })
  await expect(undoBar).toBeVisible()
  expect(
    JSON.parse(await page.locator('body').getAttribute('data-reword-context') ?? 'null'),
  )
    .toEqual({ before: 1024, after: 1024 })
  expect(await page.locator('body').getAttribute('data-reword-agent'))
    .toBe('reword-agent-2')

  const message = page.locator('[data-slot="text-block"]').filter({
    hasText: 'Keep this too.',
  })
  await expect(message).toHaveText('Keep this. Rewritten. Keep this too.')
  await expect(message.locator('strong')).toHaveText('Rewritten.')

  await undoBar.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(undoBar).toHaveCount(0)
  await expect(highlight).toHaveCount(0)
})

test('exposes Reword Selection in the context menu while editing a message', async ({ page }) => {
  await page.goto(fixture)
  const target = page.getByText('Change this.', { exact: true })
  // Select the phrase before opening Edit so ProseMirror restores the exact selection.
  await target.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await target.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit' }).click()

  const editor = page.locator('[data-slot="text-block"] [contenteditable="true"]')
  await expect(editor).toBeVisible()
  await editor.locator('p').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Reword Selection', exact: true }).click()

  const reword = page.getByRole('dialog', { name: 'Reword', exact: true })
  const highlight = page.locator('[data-slot="message-text-highlight"]')
  await expect(reword).toBeVisible()
  await expect(highlight).toBeVisible()
  await reword.getByRole('button', { name: 'Reword', exact: true }).click()

  const undoBar = page.getByRole('dialog', { name: 'Reword result' })
  await expect(undoBar).toBeVisible()
  await expect(highlight).toBeVisible()
  await expect(editor).toContainText('Keep this. Rewritten. Keep this too.')
  expect(await page.locator('body').getAttribute('data-reword-draft'))
    .toContain('Change this.')

  // Undo restores the text in the editor draft and reopens the popover.
  await undoBar.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(editor).toContainText('Keep this. Change this. Keep this too.')
  await expect(page.getByRole('dialog', { name: 'Reword', exact: true })).toBeVisible()
  await expect(highlight).toBeVisible()
})
