import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/?fixture=file-picker')
})

test('address bar autocompletes live filesystem paths, keeps exact matches, and steps through suggestions with Tab', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem(
      'corvori-ui-settings:owner',
      JSON.stringify({ recentDirectories: ['/workspace/beta'] }),
    )
  })
  await page.reload()

  await page.getByRole('button', { name: 'Pick directory', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const pathInput = dialog.getByRole('combobox', { name: 'Folder path' })
  await expect(pathInput).toHaveValue('/workspace')

  // Typing a path prefix opens live filesystem suggestions
  await pathInput.fill('/projects/cor')
  const suggestions = page.getByRole('listbox', { name: 'Path suggestions' })
  const corvori = suggestions.getByRole('option', {
    name: '/projects/corvori',
    exact: true,
  })
  const corvoriDocs = suggestions.getByRole('option', {
    name: '/projects/corvori-docs',
    exact: true,
  })
  await expect(suggestions).toBeVisible()
  await expect(corvori).toBeVisible()
  await expect(corvoriDocs).toBeVisible()

  // Tab focuses/steps through suggestions, moves to Clear recents at the end, and Shift+Tab reverses
  await pathInput.press('Tab')
  await expect(corvori).toHaveAttribute('data-highlighted')
  await pathInput.press('Tab')
  await expect(corvoriDocs).toHaveAttribute('data-highlighted')

  const clearRecents = page.getByRole('button', {
    name: 'Clear recents',
    exact: true,
  })
  await pathInput.press('Tab')
  await expect(clearRecents).toBeFocused()
  await expect(corvoriDocs).not.toHaveAttribute('data-highlighted')

  await clearRecents.press('Shift+Tab')
  await expect(corvoriDocs).toHaveAttribute('data-highlighted')
  await pathInput.press('Shift+Tab')
  await expect(corvori).toHaveAttribute('data-highlighted')

  // Pressing Enter opens the Tab-focused suggestion
  await pathInput.press('Enter')
  await expect(pathInput).toHaveValue('/projects/corvori')
  await expect(suggestions).toHaveCount(0)

  // Typing an exact existing path keeps it visible in Suggestions instead of removing it
  await pathInput.fill('/workspace/.h')
  const hiddenOption = suggestions.getByRole('option', {
    name: '/workspace/.hidden',
    exact: true,
  })
  await expect(hiddenOption).toBeVisible()
  await pathInput.fill('/workspace/.hidden')
  await expect(hiddenOption).toBeVisible()
  await pathInput.press('Tab')
  await expect(hiddenOption).toHaveAttribute('data-highlighted')
  await pathInput.press('Enter')
  await expect(pathInput).toHaveValue('/workspace/.hidden')

  // Without recents, tabbing past the last suggestion moves focus to the next toolbar control
  await pathInput.click()
  await page.getByRole('button', { name: 'Clear recents', exact: true }).click()
  await pathInput.fill('/workspace/.h')
  await expect(hiddenOption).toBeVisible()
  await pathInput.press('Tab')
  await expect(hiddenOption).toHaveAttribute('data-highlighted')
  await pathInput.press('Tab')
  await expect(
    dialog.getByRole('button', { name: 'New folder', exact: true }),
  ).toBeFocused()
  await expect(suggestions).toHaveCount(0)
})

test('context menu supports New folder, Rename, Delete, and keeps dialog open on Escape', async ({ page }) => {
  await page.getByRole('button', { name: 'Pick directory', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const listbox = dialog.getByRole('listbox', { name: 'Directories' })
  await expect(listbox.getByRole('option', { name: 'alpha' })).toBeVisible()

  // Escape dismisses open context menu without closing the picker dialog
  await listbox.getByRole('option', { name: 'alpha' }).click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(dialog).toBeVisible()

  // Right-click empty area -> New folder
  await listbox.click({ button: 'right', position: { x: 20, y: 220 } })
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: 'New folder' }).click()
  const createInput = dialog.getByRole('textbox', { name: 'New folder name' })
  await expect(createInput).toBeFocused()
  await createInput.fill('created-dir')
  await createInput.press('Enter')
  await expect(
    listbox.getByRole('option', { name: 'created-dir', exact: true }),
  ).toBeVisible()

  // Right-click row -> Rename
  await listbox
    .getByRole('option', { name: 'created-dir', exact: true })
    .click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Rename' }).click()
  const renameInput = dialog.getByRole('textbox', {
    name: 'Rename created-dir',
  })
  await expect(renameInput).toBeFocused()
  await renameInput.fill('renamed-dir')
  await renameInput.press('Enter')
  await expect(
    listbox.getByRole('option', { name: 'renamed-dir', exact: true }),
  ).toBeVisible()
  await expect(
    listbox.getByRole('option', { name: 'created-dir', exact: true }),
  ).toHaveCount(0)

  // Right-click row -> Delete -> confirm dialog removes item
  await listbox
    .getByRole('option', { name: 'renamed-dir', exact: true })
    .click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await expect(
    listbox.getByRole('option', { name: 'renamed-dir', exact: true }),
  ).toHaveCount(0)
  await expect(dialog).toBeVisible()
})

test('supports file mode with extension filtering and any mode for both files and folders', async ({ page }) => {
  const output = page.getByLabel('Selected path')

  // File mode with .json extension filter
  await page.getByRole('button', { name: 'Pick JSON file', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const listbox = dialog.getByRole('listbox', { name: 'Files and directories' })
  await expect(listbox.getByRole('option', { name: 'alpha' })).toBeVisible()
  await expect(
    listbox.getByRole('option', { name: 'package.json' }),
  ).toBeVisible()
  await expect(listbox.getByRole('option', { name: 'notes.txt' })).toHaveCount(
    0,
  )

  const confirmButton = dialog.getByRole('button', {
    name: 'Select file',
    exact: true,
  })
  await expect(confirmButton).toBeDisabled()

  // Single-clicking a directory in file mode descends into it
  await listbox.getByRole('option', { name: 'alpha' }).click()
  await expect(
    listbox.getByRole('option', { name: 'config.json' }),
  ).toBeVisible()
  await expect(listbox.getByRole('option', { name: 'README.md' })).toHaveCount(
    0,
  )

  // Single-clicking selects file and enables confirm button
  await listbox.getByRole('option', { name: 'config.json' }).click()
  await expect(confirmButton).toBeEnabled()
  await confirmButton.click()
  await expect(dialog).toHaveCount(0)
  await expect(output).toHaveText('/workspace/alpha/config.json')

  // Any mode selects folder on single-click without navigating, and opens on double-click
  await page.getByRole('button', { name: 'Pick any', exact: true }).click()
  await expect(dialog).toBeVisible()
  await listbox.getByRole('option', { name: 'beta' }).click()
  await expect(dialog.getByRole('combobox', { name: 'Path' })).toHaveValue(
    '/workspace/beta',
  )
  await dialog.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(output).toHaveText('/workspace/beta')
})
