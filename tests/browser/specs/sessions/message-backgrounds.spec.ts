import { expect, type Locator, type Page, test } from '@playwright/test'

const bounds = '[data-slot="message-background"]'
const tint = '[data-slot="message-background-tint"]'
const surface = (id: string) => `${bounds}[data-palette-message-id="${id}"]`
const row = (id: string, kind: string) =>
  `[data-slot="virtualized-item"][data-message-id="${id}"][data-row-kind="${kind}"]`

async function holdMessageDeletion(page: Page, query = '') {
  const response = Promise.withResolvers<number>()
  await page.route('**/fixture-message-deletion', async (route) => {
    await route.fulfill({ status: await response.promise })
  })
  await page.goto(
    `/?fixture=notes&id=notes&backgrounds&deleteSteps&holdMessageDeletion${query}`,
  )
  return response.resolve
}

async function openTranscript(page: Page, query = '') {
  await page.goto(`/?fixture=notes&id=notes&backgrounds${query}`)
  await expect(page.locator(surface('work')).first()).toBeVisible()
  const viewport = page.viewportSize()!
  await page.mouse.move(viewport.width / 2, viewport.height / 2)
  await page.mouse.wheel(0, -1200)
  await expect(page.locator(row('work', 'header'))).toBeInViewport()
}

test('covers the work details and streamed text, with the footer below', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 })
  await openTranscript(page)
  const background = page.locator(surface('work'))
  const work = page.locator('[data-slot="work-block"]')
  const footer = page.locator(row('work', 'footer'))
  const workActions = footer.locator('[data-slot="message-footer-actions"]')
  await expect(workActions.getByRole('button', { name: 'Copy message' })).toBeVisible()
  await expect(workActions.getByRole('button', { name: 'Retry message' })).toBeVisible()
  await expect(workActions.getByRole('button', { name: 'Branch session' })).toBeVisible()
  const userActions = page
    .locator(row('next', 'footer'))
    .locator('[data-slot="message-footer-actions"]')
  await expect(userActions.getByRole('button', { name: 'Copy message' })).toBeVisible()
  await expect(userActions.getByRole('button', { name: 'Retry message' })).toHaveCount(0)
  await expect(userActions.getByRole('button', { name: 'Branch session' })).toBeVisible()
  await expect(background).toHaveCount(1)
  const before = (await background.boundingBox())!
  const header = (await page.locator(row('work', 'header')).boundingBox())!
  const footerContent = (await footer
    .locator('[data-slot="message-row"]')
    .boundingBox())!
  expect(before.y).toBeGreaterThanOrEqual(header.y + header.height)
  // The footer sits outside the surface, like the header above it.
  expect(footerContent.y).toBeGreaterThanOrEqual(before.y + before.height)
  await work.click()
  await expect
    .poll(async () => (await background.boundingBox())?.height)
    .toBeGreaterThan(before.height)
  const expanded = (await background.boundingBox())!

  await page.evaluate(() => window.dispatchEvent(new Event('stream-fixture-text')))
  await expect(page.getByText('Streaming more text.', { exact: true }).first())
    .toBeVisible()
  await expect
    .poll(async () => (await background.boundingBox())?.height)
    .toBeGreaterThan(expanded.height)

  await page.mouse.wheel(0, 900)
  await expect(page.locator(row('work', 'header'))).toHaveCount(0)
  await expect(background).toBeInViewport()
})

test('uses the sender palette in light and dark modes on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 820 })
  await page.emulateMedia({ colorScheme: 'light' })
  await openTranscript(page)
  const background = page.locator(surface('work'))
  const color = background.locator(tint)
  await expect(color).toHaveCSS('--source-color', '#176b46')
  await expect(color).toHaveCSS('color-scheme', 'light')
  const light = await color.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  )
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(color).toHaveCSS('color-scheme', 'dark')
  await expect(color).not.toHaveCSS('background-color', light)
  const { x, width } = (await background.boundingBox())!
  expect(x).toBeGreaterThanOrEqual(0)
  expect(x + width).toBeLessThanOrEqual(page.viewportSize()!.width)
})

test('right-clicking the only answer highlights the whole message with thinking', async ({ page }) => {
  await openTranscript(page, '&thinkingWork=single')
  const background = page.locator(surface('work'))
  await page
    .getByText('Finished thinking.', { exact: true })
    .click({ button: 'right' })

  await expect(
    page.getByRole('menuitem', { name: 'Delete Message', exact: true }),
  ).toBeVisible()
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect
    .poll(() => highlight.boundingBox())
    .toEqual(await background.boundingBox())
})

test('persists the Appearance switch and removes the background layer', async ({ page }) => {
  await openTranscript(page)
  await page.getByText('Appearance', { exact: true }).click()
  const toggle = page.getByRole('switch', { name: 'Message backgrounds' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await page.getByRole('button', { name: 'Save appearance' }).click()
  await expect(page.locator(bounds)).toHaveCount(0)

  await page.reload()
  await expect(page.locator(row('work', 'group')).first()).toBeVisible()
  await expect(page.locator(bounds)).toHaveCount(0)

  await page.getByText('Appearance', { exact: true }).click()
  await expect(toggle).not.toBeChecked()
})

test('contains collapsed and expanded notes in the sender background', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await openTranscript(page, '&backgroundNotes')
  const surfaces = page.locator(surface('work'))
  const notes = page.locator('[data-slot="note-group-block"]')
  const noteRows = page.locator(
    '[data-row-kind="note-group"], [data-row-kind="hidden"]',
  )
  const lastNote = page.locator(row('skills', 'hidden'))
  await expect(surfaces).toHaveCount(1)
  async function expectNotesInsideGroup() {
    const first = (await noteRows.first().boundingBox())!
    const last = (await noteRows.last().boundingBox())!
    const background = (await surfaces.boundingBox())!
    expect(background.y).toBeLessThan(first.y)
    expect(background.y + background.height).toBeGreaterThan(
      last.y + last.height,
    )
  }

  await expectNotesInsideGroup()
  await notes.click()
  await expect(lastNote.locator('[data-slot="hidden-chip"]')).toBeVisible()
  await expect(
    lastNote.locator('[data-slot="virtualized-row-transition"]'),
  ).not.toHaveAttribute('data-state')
  await expectNotesInsideGroup()
})

test('lays out and highlights summaries at their full width', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 })
  await page.goto('/?fixture=notes&id=notes&backgrounds&compaction')
  const summary = page.locator('[data-slot="summary-block"]').first()
  await expect(summary).toBeInViewport()
  await expect(
    page.locator(
      `${bounds}:not([data-palette-message-id]), ${surface('summary')}`,
    ),
  ).toHaveCount(0)
  await expect(page.locator(row('summary', 'header'))).toHaveCount(0)
  await expect(page.locator(row('summary', 'footer'))).toHaveCount(0)

  await page.addStyleTag({
    content: '[data-slot="chat-layout"] { --source-color: #274cad; }',
  })
  const background = page.locator(bounds).last()
  await expect(background.locator(tint)).toHaveCSS('--source-color', '#176b46')
  await expect(summary).toHaveCSS('--source-color', '#274cad')

  const summaryBox = (await summary.boundingBox())!

  await summary
    .getByRole('button', { name: 'Summary', exact: true })
    .click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toBeVisible()
  const highlightBox = (await highlight.boundingBox())!
  expect(highlightBox.x).toBeLessThanOrEqual(summaryBox.x)
  expect(highlightBox.x + highlightBox.width).toBeGreaterThanOrEqual(
    summaryBox.x + summaryBox.width,
  )
  expect(highlightBox.y + highlightBox.height).toBeGreaterThanOrEqual(
    summaryBox.y + summaryBox.height,
  )
})

test('deleting the only thought explains that the message will also be removed', async ({ page }) => {
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&composer&deleteSteps&avatarReasoning&thoughtOnly',
  )
  const thought = page.getByRole('button', { name: 'Toggle latest thinking' })
  await thought.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toBeVisible()
  await page
    .getByRole('menuitem', { name: 'Delete Block', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete this block?' })
  await expect(dialog).toContainText(
    'Deleting it will also delete the message.',
  )
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(thought).toHaveCount(0)
  await expect(
    page.getByText('Content for next-sender', { exact: true }),
  ).toBeVisible()
})

test('header thinking block deletes only the thought while message deletion highlights both body and header thought', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&avatarReasoning',
  )
  const header = page.locator(row('work', 'header'))
  const name = header.locator('[data-slot="message-header"] span[title]')
  const thought = header.getByRole('button', {
    name: 'Toggle latest thinking',
  })
  const owner = page.getByText('Content for sibling', { exact: true })
  const prefix = page.getByText('Keep prefix', { exact: true })
  const selection = page.locator('[data-slot="message-highlight"]')
  async function highlightWidthAt(text: Locator) {
    const box = (await text.boundingBox())!
    return selection.evaluateAll(
      (nodes, y) =>
        nodes
          .map((node) => node.getBoundingClientRect())
          .find((rect) => rect.top <= y && y <= rect.bottom)?.width ?? 0,
      box.y + box.height / 2,
    )
  }

  await name.click({ button: 'right' })
  await expect(page.getByRole('menu')).toHaveCount(0)

  await thought.click({ button: 'right' })
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Copy Block',
    'Delete Block',
  ])
  await expect(selection).toHaveCount(1)
  const nameBox = (await name.boundingBox())!
  const collapsedHighlight = (await selection.boundingBox())!
  expect(collapsedHighlight.x).toBeGreaterThanOrEqual(
    nameBox.x + nameBox.width - 1,
  )
  await page.keyboard.press('Escape')

  // Hovering Retry Message or Delete Message on the owning message highlights both its slice and its detached header thought.
  await owner.click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: 'Retry Message', exact: true })
    .hover()
  await expect(selection).toHaveCount(2)
  await expect.poll(() => highlightWidthAt(thought)).toBeGreaterThan(0)
  await expect.poll(() => highlightWidthAt(owner)).toBeGreaterThan(0)
  expect(await highlightWidthAt(prefix)).toBe(0)

  await page
    .getByRole('menuitem', { name: 'Delete Message', exact: true })
    .hover()
  await expect(selection).toHaveCount(2)
  await expect.poll(() => highlightWidthAt(thought)).toBeGreaterThan(0)
  await expect.poll(() => highlightWidthAt(owner)).toBeGreaterThan(0)
  expect(await highlightWidthAt(prefix)).toBe(0)
  await page.keyboard.press('Escape')

  await thought.click()
  const content = header.locator('[data-slot="reasoning-content"]')
  const reasoningSurface = header.locator('[data-slot="reasoning-surface"]')
  await expect(content).toBeVisible()
  await content.click({ button: 'right' })
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
    'Copy Block',
    'Delete Block',
  ])
  await expect(selection).toHaveCount(1)
  const surfaceBox = (await reasoningSurface.boundingBox())!
  const expandedHighlight = (await selection.boundingBox())!
  expect(expandedHighlight.x).toBeLessThan(surfaceBox.x)
  expect(expandedHighlight.y).toBeLessThan(surfaceBox.y)
  expect(expandedHighlight.x + expandedHighlight.width).toBeGreaterThan(
    surfaceBox.x + surfaceBox.width,
  )
  expect(expandedHighlight.y + expandedHighlight.height).toBeGreaterThan(
    surfaceBox.y + surfaceBox.height,
  )
  await page
    .getByRole('menuitem', { name: 'Delete Block', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete this block?' })
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(prefix).toBeVisible()
  await expect(thought).toHaveCount(0)
  await expect(owner).toBeVisible()
  await expect(
    page.getByText('Content for next-sender', { exact: true }),
  ).toBeVisible()
})

test('shared avatar does not open a context menu and Copy Message previews only text blocks', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&avatarReasoning',
  )
  const avatar = page
    .locator(row('work', 'header'))
    .locator('[data-slot="avatar"]')
  await avatar.click({ button: 'right' })
  await expect(page.getByRole('menu')).toHaveCount(0)

  const summary = page.getByRole('button', { name: /Expand work/ })
  await summary.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toHaveCount(1)

  const copyMessage = page.getByRole('menuitem', {
    name: 'Copy Message',
    exact: true,
  })
  await copyMessage.hover()
  await expect(highlight).toHaveCount(2)
  for (const label of ['Keep prefix', 'Final step']) {
    const textBox = (await page.getByText(label, { exact: true }).boundingBox())!
    const covered = await highlight.evaluateAll(
      (nodes, y) =>
        nodes.some((node) => {
          const rect = node.getBoundingClientRect()
          return rect.top <= y && y <= rect.bottom
        }),
      textBox.y + textBox.height / 2,
    )
    expect(covered).toBe(true)
  }
})

for (const all of [false, true]) {
  test(`grouped tool selection removes ${all ? 'through the session tail' : 'only the selected calls'}`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 1000 })
    await page.goto('/?fixture=notes&id=notes&backgrounds&deleteSteps')
    await page.getByRole('button', { name: /Expand work/ }).click()
    const transition = page
      .locator('[data-work-id] [data-slot="virtualized-row-transition"]')
      .filter({ hasText: 'second.md' })
    await expect(transition).toBeVisible()
    await expect(transition).not.toHaveAttribute('data-state')
    await page
      .getByText('second.md', { exact: true })
      .click({ button: 'right' })
    const highlight = page.locator('[data-slot="message-highlight"]')
    await expect(highlight).toBeVisible()
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
    await expect(
      page.getByRole('menuitem', { name: 'Delete Message', exact: true }),
    ).toBeVisible()
    await page.getByRole('menuitem', { name: 'Delete Block' }).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: all ? 'Delete all' : 'Delete', exact: true })
      .click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await page.reload()
    await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(
      0,
    )
    for (const text of ['Final step', 'Content for sibling']) {
      if (all) {
        await expect(page.getByText(text, { exact: true })).toHaveCount(0)
      } else await expect(page.getByText(text, { exact: true })).toBeVisible()
    }
  })
}

test('a folded summary deletes work across messages and segments, including the linked report', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&workSummaryDelete',
  )
  const summary = page.getByRole('button', {
    name: /Expand work: Read 3 files/,
  })
  const detail = page
    .locator('[data-work-id]')
    .filter({ hasText: 'continued.md' })
  const final = page.getByText('Final step', { exact: true })
  const report = page.getByRole('button', { name: 'Shell job finished' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(
    page.getByRole('button', { name: 'Toggle latest thinking' }),
  ).toBeVisible()
  await expect(report).toBeVisible()

  await summary.click()
  await expect(detail).toBeVisible()
  await expect(
    detail.locator('[data-slot="virtualized-row-transition"]'),
  ).not.toHaveAttribute('data-state')
  await page
    .getByRole('button', { name: /Collapse work: Read 3 files/ })
    .click({ button: 'right' })
  const deleteMenu = page.getByRole('menuitem', { name: 'Delete', exact: true })
  await deleteMenu.hover()
  const groupAction = page.getByRole('menuitem', {
    name: 'Delete Group',
    exact: true,
  })
  await expect(groupAction).toBeVisible()
  await expect(
    page.getByRole('menuitem', { name: 'Delete Message', exact: true }),
  ).toBeVisible()
  await expect(highlight).toHaveCount(1)
  await expect
    .poll(async () => {
      const box = await highlight.boundingBox()
      const child = await detail.boundingBox()
      const next = await final.boundingBox()
      return Boolean(
        box
          && child
          && next
          && box.y + box.height >= child.y + child.height - 1
          && box.y + box.height < next.y,
      )
    })
    .toBe(true)

  await page.keyboard.press('Escape')
  await page
    .getByRole('button', { name: /Collapse work: Read 3 files/ })
    .click()
  await expect(detail).toHaveCount(0)
  await summary.click({ button: 'right' })
  await expect(highlight).toHaveCount(1)
  await deleteMenu.hover()
  await groupAction.click()
  const dialog = page.getByRole('alertdialog', {
    name: 'Delete this work group?',
  })
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(final).toBeVisible()
  await expect(report).toHaveCount(0)
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('Content for next-sender', { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Toggle latest thinking' }).click()
  await expect(page.getByText('Investigating the bundled steps.')).toBeVisible()
})

test('Delete all on a work summary starts at the earliest grouped step', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&workSummaryDelete',
  )
  await page
    .getByRole('button', { name: /Expand work: Read 3 files/ })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
  await page
    .getByRole('menuitem', { name: 'Delete Group', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', {
    name: 'Delete this work group?',
  })
  await dialog.getByRole('button', { name: 'Delete all', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(page.getByText('Final step', { exact: true })).toHaveCount(0)
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(0)
})

test('a folded summary at the session tail offers only the group deletion', async ({ page }) => {
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&workSummaryDelete&workAtTail',
  )
  const summary = page.getByRole('button', {
    name: /Expand work: Read 3 files/,
  })
  await summary.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
  await page
    .getByRole('menuitem', { name: 'Delete Group', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog', {
    name: 'Delete this work group?',
  })
  await expect(
    dialog.getByRole('button', { name: 'Delete all' }),
  ).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /Expand work/ })).toHaveCount(0)
  const survivors = await page.evaluate(() => {
    const saved: { _id: string }[] = JSON.parse(
      sessionStorage.getItem('delete-steps-transcript')!,
    )
    return saved.map(({ _id }) => _id)
  })
  expect(survivors).toEqual(['earlier', 'work'])
})

test('Delete all on the final block reaches a later message outside the window', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto(
    '/?fixture=notes&id=notes&backgrounds&deleteSteps&unloadedDeleteTail',
  )
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toHaveCount(0)
  await page.getByText('Final step', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
  await page.getByRole('menuitem', { name: 'Delete Block' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete all', exact: true })
    .click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await page.goto('/?fixture=notes&id=notes&backgrounds&deleteSteps')
  await expect(page.getByText('Keep prefix', { exact: true })).toBeVisible()
  await expect(page.getByText('Final step', { exact: true })).toHaveCount(0)
  await expect(
    page.getByText('Content for sibling', { exact: true }),
  ).toHaveCount(0)
})

test('a rejected final message deletion closes the dialog and restores the message', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  const completeDeletion = await holdMessageDeletion(page)
  const message = page.getByText('Content for sibling', { exact: true })
  const dialog = page.getByRole('alertdialog', { name: 'Delete this message?' })
  try {
    await message.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete Message' }).click()
    await expect(dialog.getByRole('button', { name: 'Delete all' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(message).toHaveCount(0)
  } finally {
    completeDeletion(409)
  }
  await expect(message).toBeVisible()
  const alert = page.locator('[data-slot="chat-dock-alert"]').getByRole('alert')
  await expect(alert).toHaveText('Message deletion rejected')
  await expect(alert).toBeInViewport()
  await alert.getByRole('button', { name: 'Dismiss error' }).click()
  await expect(alert).toHaveCount(0)
})

test('a rejected range restores the transcript and shows a chat alert', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  const completeDeletion = await holdMessageDeletion(page, '&busyDelete')
  const final = page.getByText('Final step', { exact: true })
  const sibling = page.getByText('Content for sibling', { exact: true })
  const dialog = page.getByRole('alertdialog')
  try {
    await final.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
    await page.getByRole('menuitem', { name: 'Delete Block' }).click()
    await dialog.getByRole('button', { name: 'Delete all', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(final).toHaveCount(0)
    await expect(sibling).toHaveCount(0)
  } finally {
    completeDeletion(200)
  }
  const alert = page.locator('[data-slot="chat-dock-alert"]').getByRole('alert')
  await expect(alert).toHaveText('Session is busy')
  await expect(alert).toBeInViewport()
  await expect(final).toBeVisible()
  await expect(sibling).toBeVisible()
})

test('a rejected work group deletion restores the folded steps', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  const completeDeletion = await holdMessageDeletion(page, '&workSummaryDelete')
  const summary = page.getByRole('button', { name: /Expand work: Read 3 files/ })
  const prefix = page.getByText('Keep prefix', { exact: true })
  const final = page.getByText('Final step', { exact: true })
  const dialog = page.getByRole('alertdialog', { name: 'Delete this work group?' })
  try {
    await summary.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).hover()
    await page.getByRole('menuitem', { name: 'Delete Group' }).click()
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(summary).toHaveCount(0)
    await expect(prefix).toBeVisible()
    await expect(final).toBeVisible()
  } finally {
    completeDeletion(409)
  }
  await expect(summary).toBeVisible()
  await expect(page.locator('[data-slot="chat-dock-alert"]').getByRole('alert'))
    .toHaveText('Message deletion rejected')
})

test('highlights only the link while hovering Copy Link', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.goto('/?fixture=notes&id=notes&backgrounds&composer')
  const editor = page.locator('[data-slot="editor"]')
  await editor.click()
  await page.keyboard.type('Read https://example.test/harness-optimization now')
  await page.getByRole('button', { name: 'Send', exact: true }).click()

  const link = page.getByRole('link', {
    name: 'https://example.test/harness-optimization',
  })
  await expect(link).toBeVisible()
  const linkBox = (await link.boundingBox())!

  await link.click({ button: 'right' })
  const highlight = page.locator('[data-slot="message-highlight"]')
  await expect(highlight).toHaveCount(1)
  const initialBox = (await highlight.boundingBox())!
  expect(initialBox.width).toBeGreaterThan(linkBox.width + 40)

  await page.getByRole('menuitem', { name: 'Copy Link', exact: true }).hover()
  await expect
    .poll(async () => {
      const box = await highlight.boundingBox()
      if (!box) return null
      return [
        Math.round(linkBox.x - box.x),
        Math.round(linkBox.y - box.y),
        Math.round(box.x + box.width - (linkBox.x + linkBox.width)),
        Math.round(box.y + box.height - (linkBox.y + linkBox.height)),
      ]
    })
    .toEqual([4, 2, 4, 2])

  await page.getByRole('menuitem', { name: 'Reply', exact: true }).hover()
  await expect
    .poll(async () => Math.round((await highlight.boundingBox())?.width ?? 0))
    .toBe(Math.round(initialBox.width))
})
