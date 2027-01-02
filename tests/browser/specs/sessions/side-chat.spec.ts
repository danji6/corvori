import { expect, test } from '@playwright/test'

test('side chat centers cards and groups notes', async ({ page }) => {
  await page.goto('/?fixture=notes&id=parent&sidePane&backgrounds')
  const pane = page.locator('[data-slot="side-chat-pane"]')
  await expect(pane.getByText('Content for prompt')).toBeVisible()
  await expect(pane.getByText('Content for parent')).toHaveCount(0)

  const card = pane.locator('[data-slot="message-background"]').first()
  await expect(card).toBeVisible()
  const bounds = (await pane.boundingBox())!
  const message = (await card.boundingBox())!
  const left = message.x - bounds.x
  const right = bounds.width - left - message.width
  expect(Math.abs(left - right)).toBeLessThan(1)

  await pane.getByRole('button', { name: 'Expand 2 notes' }).click()
  const notes = pane.locator('[data-slot="footer-notes-list"]')
  await expect(notes.getByText('Tools updated')).toBeVisible()
  await notes.getByText('Side chat').click()
  await expect(notes.getByText('Content for start')).toBeVisible()
})

test('the opening note alone leaves the side chat empty', async ({ page }) => {
  await page.goto('/?fixture=notes&id=parent&sidePane=empty')
  const pane = page.locator('[data-slot="side-chat-pane"]')
  await expect(pane.getByText('Send a message to begin')).toBeVisible()
})

test('side chat rail fits the pane and tracks only its own messages', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.goto('/?fixture=notes&id=parent&sidePane=history&backgrounds')
  const pane = page.locator('[data-slot="side-chat-pane"]')
  const rail = pane.getByRole('toolbar', { name: 'Jump to message' })
  const latest = pane.getByText('Content for history31', { exact: true })
  await expect(latest).toBeInViewport()
  await expect(rail).toBeHidden()

  const sidebar = page.locator('aside')
  await sidebar.evaluate(el => {
    el.style.width = '740px'
    el.style.height = '680px'
  })
  const active = rail.locator('[aria-current]')
  await expect(active).toHaveAccessibleName('User message · 32 of 32')
  const viewport = pane.locator('[data-slot="message-list"]')
  const bounds = (await viewport.boundingBox())!
  const center = async () => {
    const box = (await rail.boundingBox())!
    return box.y + box.height / 2
  }
  await expect.poll(center).toBeCloseTo(bounds.y + bounds.height / 2, 0)
  const cards = pane.locator('[data-slot="message-background"]')
  const card = (await cards.last().boundingBox())!
  expect(card.x + card.width).toBeLessThan((await rail.boundingBox())!.x)

  await active.press('Home')
  await expect(pane.getByText('Content for history0', { exact: true })).toBeInViewport()
  await expect(active).toHaveAccessibleName('User message · 1 of 32')
  await viewport.hover()
  await page.mouse.wheel(0, 10000)
  await expect(latest).toBeInViewport()
  await expect(active).toHaveAccessibleName('User message · 32 of 32')
})

const tabsUrl = '/?fixture=notes&id=parent&sidePane=tabs&sideChat=notes'

test('side chat tab menu promotes the clicked chat', async ({ page }) => {
  await page.goto(tabsUrl)
  const tab = page.getByRole('tab', { name: 'Research' })
  await tab.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Promote to full session' }).click()
  await expect(page).toHaveURL('/?id=notes')
  await expect(tab).toHaveCount(0)
})

test('deleting an inactive side chat tab requires confirmation', async ({ page }) => {
  await page.goto(tabsUrl)
  const tab = page.getByRole('tab', { name: 'Research' })
  const session = page.getByRole('tab', { name: 'Session', exact: true })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await session.click()

  const dialog = page.getByRole('alertdialog', { name: 'Delete side chat?' })
  async function requestDelete() {
    await tab.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete side chat' }).click()
    await expect(dialog).toContainText('Research')
  }

  await requestDelete()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(tab).toBeVisible()
  await expect(session).toHaveAttribute('aria-selected', 'true')
  await requestDelete()
  await dialog.getByRole('button', { name: 'Delete' }).click()
  await expect(tab).toHaveCount(0)
  await expect(session).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'New tab' }).click()
  await expect(page.getByText('Research')).toHaveCount(0)
})

test('rename from the tab and New Tab list updates the same side chat', async ({ page }) => {
  await page.goto(tabsUrl)
  const tab = page.getByRole('tab', { name: 'Research' })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'New tab' }).click()
  await tab.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()

  const dialog = page.getByRole('dialog', { name: 'Rename Session' })
  const input = dialog.getByRole('textbox')
  await expect(input).toHaveValue('Research')
  await input.fill('Reading list')
  await input.press('Enter')
  const renamed = page.getByRole('tab', { name: 'Reading list' })
  await expect(renamed).toHaveAttribute('aria-selected', 'false')

  const list = page.getByRole('region', { name: 'Side chats' })
  const row = list.getByRole('button', { name: 'Reading list' })
  async function renameFromList() {
    await row.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename' }).click()
  }

  await renameFromList()
  await expect(input).toHaveValue('Reading list')
  await dialog.getByRole('button', { name: 'Regenerate' }).click()
  await expect(input).toHaveValue('Regenerated title')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(renamed).toHaveAttribute('aria-selected', 'false')

  await renameFromList()
  await input.fill('References')
  await dialog.getByRole('button', { name: 'Save' }).click()
  const references = page.getByRole('tab', { name: 'References' })
  await expect(references).toBeVisible()
  await list.getByRole('button', { name: 'References' }).click()
  await expect(references).toHaveAttribute('aria-selected', 'true')
})
