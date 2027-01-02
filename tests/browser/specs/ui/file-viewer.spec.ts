import { expect, test } from '@playwright/test'

test('file pane edits code in CodeMirror, markdown in TipTap, and opens chat attachments in tabs', async ({ page }) => {
  const lines = Array.from({ length: 280 }, (_, i) => `row ${i + 1}`)
  const docs = new Map<string, { content: string; version: string }>()
  let readmeContent =
    '# Heading\n\nInitial body\nSecond line\n\n- First item\n- Second item\n'
  let readmeVersion = '1'
  const savedPayloads: Array<
    { content: string; expectedVersion: string; force?: boolean }
  > = []
  let activeFile: 'notes' | 'readme' = 'notes'

  await page.route('**/_file-viewer/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.pathname.endsWith('/watch')) {
      return route.fulfill({ status: 204 })
    }
    if (!url.pathname.endsWith('/content')) {
      return route.fulfill({ status: 204 })
    }

    const token = url.pathname.split('/').at(-2)!
    if (!docs.has(token)) {
      docs.set(
        token,
        activeFile === 'readme'
          ? { content: readmeContent, version: readmeVersion }
          : { content: lines.join('\n'), version: '1' },
      )
    }

    if (req.method() === 'PUT') {
      const body = JSON.parse(req.postData() ?? '{}') as {
        content: string
        expectedVersion: string
        force?: boolean
      }
      savedPayloads.push(body)
      const nextVersion = String(Number(body.expectedVersion) + 1)
      docs.set(token, { content: body.content, version: nextVersion })
      if (activeFile === 'readme') {
        readmeContent = body.content
        readmeVersion = nextVersion
      }
      return route.fulfill({
        json: { version: nextVersion, size: body.content.length },
      })
    }

    const doc = docs.get(token)!
    if (url.searchParams.get('full') === '1') {
      return route.fulfill({
        json: {
          content: doc.content,
          version: doc.version,
          size: doc.content.length,
          lineEnding: '\n',
          trailingNewline: doc.content.endsWith('\n'),
        },
      })
    }

    const offset = Number(url.searchParams.get('offset') ?? '1')
    const content = lines.slice(offset - 1).join('\n')
    return route.fulfill({
      json: { content, truncated: false, offset, totalLines: lines.length },
    })
  })

  await page.goto('/?fixture=file-picker&viewer&id=session')

  // Open a text file from the picker in CodeMirror.
  await page.getByRole('button', { name: 'New tab' }).click()
  await page.getByRole('button', { name: /File View or edit a file/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'New folder' })).toHaveCount(0)
  await dialog.getByText('notes.txt', { exact: true }).dblclick()

  const notesTab = page.getByRole('tab', { name: 'notes.txt' })
  await expect(notesTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.cm-content')).toContainText('row 1')

  // Line targets highlight visibly and warn cleanly in CodeMirror without duplicating tabs.
  await page.getByRole('link', { name: 'Section (lines 275–290)' }).press('Enter')
  await expect(page.getByText(/ends at line 280/)).toBeVisible()
  const highlight = page.locator('[data-highlighted="true"]')
  await expect(highlight).toHaveCount(6)
  await expect(highlight.first()).toContainText('row 275')
  const rangeBg = await highlight.first().evaluate((el) =>
    getComputedStyle(el).backgroundColor
  )
  expect(rangeBg).not.toBe('rgba(0, 0, 0, 0)')

  await page.getByRole('link', { name: 'Gone (line 500)' }).click()
  await expect(page.getByText(/no longer contains line 500/)).toBeVisible()
  await expect(highlight).toHaveCount(0)

  await page.getByRole('link', { name: 'Start (line 2)' }).click()
  await expect(highlight).toHaveCount(1)
  await expect(highlight).toContainText('row 2')
  const singleBg = await highlight.first().evaluate((el) =>
    getComputedStyle(el).backgroundColor
  )
  expect(singleBg).not.toBe('rgba(0, 0, 0, 0)')

  await page.getByRole('link', { name: 'All' }).click()
  await expect(highlight).toHaveCount(0)
  await expect(notesTab).toHaveCount(1)

  // Open a Markdown file via ranged link -> defaults to TipTap and highlights matching blocks.
  activeFile = 'readme'
  await page.getByRole('link', { name: 'Readme range (lines 3–4)' }).click()
  const readmeTab = page.getByRole('tab', { name: 'README.md' })
  await expect(readmeTab).toHaveAttribute('aria-selected', 'true')
  const tiptap = page.locator('[data-slot="editor"]')
  await expect(tiptap).toBeVisible()
  const mdHighlight = tiptap.locator('[data-highlighted="true"]')
  await expect(mdHighlight).toHaveCount(2)
  await expect(mdHighlight.first()).toContainText('Initial body')
  await expect(mdHighlight.nth(1)).toContainText('Second line')
  const mdBg = await mdHighlight.first().evaluate((el) =>
    getComputedStyle(el).backgroundColor
  )
  expect(mdBg).not.toBe('rgba(0, 0, 0, 0)')

  await page.getByRole('link', { name: 'Readme item (line 6)' }).click()
  await expect(mdHighlight).toHaveCount(1)
  await expect(mdHighlight.first()).toContainText('First item')

  await page.getByRole('link', { name: 'Readme', exact: true }).click()
  await expect(mdHighlight).toHaveCount(0)
  await expect(tiptap).toContainText('Initial body')

  // Edit in TipTap -> marks tab dirty, survives tab switch, and toggles to Source preserving edits.
  await tiptap.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' edited')
  await expect(readmeTab.getByLabel('Unsaved changes')).toBeVisible()

  await page.getByRole('tab', { name: 'Session' }).click()
  await readmeTab.click()
  await expect(tiptap).toContainText('edited')

  // Toggle Rich -> Source and verify edits carry over to CodeMirror.
  await page.getByRole('button', { name: 'Switch to raw source' }).click()
  await expect(page.locator('.cm-content')).toContainText('edited')

  // Save via Save button -> sends PUT and clears dirty state.
  await page.getByRole('button', { name: 'Save file' }).click()
  await expect.poll(() => savedPayloads.length).toBe(1)
  expect(savedPayloads[0]).toMatchObject({ expectedVersion: '1' })
  expect(savedPayloads[0].content).toContain('edited')
  await expect(readmeTab.getByLabel('Unsaved changes')).toHaveCount(0)

  // Closing a dirty tab prompts for confirmation.
  await page.locator('.cm-content').click()
  await page.keyboard.type(' unsaved')
  await expect(readmeTab.getByLabel('Unsaved changes')).toBeVisible()
  await page.getByRole('button', { name: 'Close README.md' }).click()
  await expect(page.getByText('Discard unsaved changes?')).toBeVisible()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(readmeTab).toHaveCount(1)
  await page.getByRole('button', { name: 'Close README.md' }).click()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(readmeTab).toHaveCount(0)

  // Clicking chat text attachments opens read-only tabs in the file pane (no modal dialog).
  await page.getByRole('button', { name: 'Preview snippet.txt' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'snippet.txt' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.locator('.cm-content')).toContainText('some text')

  await page.getByRole('button', { name: 'Preview attached.md' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'attached.md' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.locator('[data-slot="editor"]')).toContainText('Attached Doc')

  // Open workspace files from the New Tab address bar via %file autocomplete and %path:line.
  activeFile = 'readme'
  await page.getByRole('button', { name: 'New tab' }).click()
  const address = page.getByLabel('New tab address')
  const picker = page.locator('[data-slot="file-mention-picker"]')
  await address.fill('@')
  await expect(picker).toHaveCount(0)
  await address.fill('%')
  await expect(picker).toBeVisible()
  await expect(picker).toContainText('alpha/')
  await expect(picker).toContainText('notes.txt')
  await address.press('Enter')
  await expect(address).toHaveValue('%alpha/')
  await expect(picker).toContainText('README.md')
  await address.press('ArrowDown')
  await address.press('Enter')
  await expect(readmeTab).toHaveAttribute('aria-selected', 'true')
  await expect(tiptap).toContainText('Initial body')

  activeFile = 'notes'
  await page.getByRole('button', { name: 'New tab' }).click()
  await address.fill('%notes.txt:2')
  await address.press('Enter')
  await expect(notesTab).toHaveAttribute('aria-selected', 'true')
  await expect(highlight).toHaveCount(1)
  await expect(highlight).toContainText('row 2')
})
