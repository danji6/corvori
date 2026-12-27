import { expect, type Locator, type Page, test } from '@playwright/test'
import { buffer } from 'node:stream/consumers'
import sharp from 'sharp'

const cors = { 'Access-Control-Allow-Origin': '*' }
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOh0AAAAASUVORK5CYII=',
  'base64',
)

test('copies and pastes public links, opens previews, and downloads originals by name', async ({ page, context }) => {
  const fileUrl = 'https://storage.example.test/api/storage/image'
  const pdf = Buffer.from('%PDF-1.7 card')
  await context.route(fileUrl,
    (route) => route.fulfill({ headers: cors, contentType: 'image/png', body: png }))
  await page.route('https://storage.example.test/published-pdf',
    (route) =>
      route.fulfill({ headers: cors, contentType: 'application/pdf', body: pdf }))
  await page.addInitScript(() => {
    let clipboard = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          clipboard = value
        },
        readText: async () => clipboard,
      },
    })
  })
  await page.goto('/?fixture=attachment-download')

  const sourceImage = page.getByRole('img', { name: 'image.png' })
  await sourceImage.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Copy image',
    'Download',
    'Save as…',
    'Copy Link',
  ])
  await menu.getByRole('menuitem', { name: 'Copy Link' }).click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toBe(fileUrl + '#attachment=image')

  const composer = page.getByRole('region', { name: 'Receiving session' })
  const editor = composer.locator('[data-slot="editor"]')
  await paste(editor, copied)
  await expect(composer.getByRole('img', { name: 'image.png' })).toBeVisible()
  await expect(editor).toHaveText('')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.getByRole('alertdialog', { name: 'Embed attachments?' })
    .getByRole('button', { name: 'Keep local' }).click()

  const message = page.getByTestId('sent-message')
  await expect(message).toHaveText('')
  await expect(message.getByRole('link')).toHaveCount(0)
  await message.getByRole('button', { name: 'Open image.png' }).click()
  const gallery = page.getByRole('dialog', { name: 'Media viewer' })
  await expect(
    gallery.getByRole('img', { name: 'image.png' }),
  ).toHaveJSProperty('naturalWidth', 1)
  await page.keyboard.press('Escape')
  await expect(gallery).toBeHidden()

  const cases = [
    {
      preview: page.getByRole('link', { name: 'Open processed.pdf' }),
      filename: 'processed.pdf',
      bytes: pdf,
    },
    {
      preview: message.getByRole('img', { name: 'image.png' }),
      filename: 'image.png',
      bytes: png,
    },
  ]
  const url = page.url()
  for (const { preview, filename: name, bytes } of cases) {
    await expect(
      page.getByRole('button', { name: `Download ${name}` }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: `Copy link to ${name}` }),
    ).toHaveCount(0)
    await preview.click({ button: 'right' })
    await expect(menu.getByRole('menuitem')).toHaveText([
      ...(name === 'image.png' ? ['Copy image'] : []),
      'Download',
      'Save as…',
      'Copy Link',
    ])
    const event = page.waitForEvent('download')
    await menu.getByRole('menuitem', { name: 'Download' }).click()
    const download = await event

    expect(download.suggestedFilename()).toBe(name)
    expect(await buffer(await download.createReadStream())).toEqual(bytes)
    expect(page.url()).toBe(url)
    expect(context.pages()).toHaveLength(1)
  }
})

test('converts mixed pastes and leaves unmatched URLs editable', async ({ page }) => {
  const fileUrl = 'https://storage.example.test/api/storage/image'
  await page.route(fileUrl,
    (route) => route.fulfill({ headers: cors, contentType: 'image/png', body: png }))
  await page.goto('/?fixture=attachment-download')
  const composer = page.getByRole('region', { name: 'Receiving session' })
  const editor = composer.locator('[data-slot="editor"]')
  const forged = fileUrl.replace('/image', '/wrong') + '#attachment=image'
  const shared = fileUrl + '#attachment=image'
  await paste(editor, forged)
  await expect(editor).toHaveText(forged)
  const card = composer.getByRole('button', { name: 'Remove file image.png' })
  await expect(card).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+a')
  await paste(editor, `See ${shared} and ${shared} today. Also ${fileUrl}`)
  await expect(editor).toHaveText(`See and today. Also ${fileUrl}`)
  await expect(composer.getByRole('img', { name: 'image.png' })).toHaveCount(1)
  await card.click()
  await expect(card).toHaveCount(0)
  await expect(editor).toHaveText(`See and today. Also ${fileUrl}`)
})

test('highlights only the attachment under the context menu', async ({ page }) => {
  await page.route('https://storage.example.test/*.png',
    (route) => route.fulfill({ headers: cors, contentType: 'image/png', body: png }))
  await page.goto('/?fixture=attachment-download&gallery')

  const text = page.getByText('Gallery message', { exact: true })
  const message = page.locator('[data-message-id="gallery"]')
  const highlight = page.locator('[data-slot="message-highlight"]')
  const inline = page.getByRole('link', { name: 'Inline attachment' })

  await text.click({ button: 'right' })
  await expectHighlightAround(highlight, message)

  const first = page.getByRole('button', { name: 'Open first.png' })
  await first.click({ button: 'right', position: { x: 12, y: 110 } })
  await expectHighlightAround(highlight, first)

  const second = page.getByRole('button', { name: 'Open second.png' })
  await second.click({ button: 'right' })
  await expectHighlightAround(highlight, second)

  await inline.click({ button: 'right' })
  await expectHighlightAround(highlight, inline)

  await text.click({ button: 'right' })
  await expectHighlightAround(highlight, message)

  await first.click({ button: 'right', position: { x: 12, y: 110 } })
  await expectHighlightAround(highlight, first)
  await page.keyboard.press('Escape')
  await expect(highlight).toHaveCount(0)
})

async function expectHighlightAround(highlight: Locator, target: Locator) {
  const bounds = (await target.boundingBox())!
  await expect
    .poll(async () => {
      const surface = await highlight.boundingBox()
      if (!surface) return null
      return [
        bounds.x - surface.x,
        bounds.y - surface.y,
        surface.x + surface.width - (bounds.x + bounds.width),
        surface.y + surface.height - (bounds.y + bounds.height),
      ].map(Math.round)
    })
    .toEqual([12, 12, 12, 12])
}

async function captureImages(page: Page) {
  await page.addInitScript(() => {
    const images: ClipboardItem[] = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: async ([item]: ClipboardItem[]) => images.push(item),
        read: async () => images,
      },
    })
  })
  return () => page.evaluate(async () => {
    const items = await navigator.clipboard.read()
    return Promise.all(items.map(async (item) => {
      const image = await createImageBitmap(await item.getType('image/png'))
      const ctx = new OffscreenCanvas(1, 1).getContext('2d')!
      ctx.drawImage(image, 0, 0)
      const red = ctx.getImageData(0, 0, 1, 1).data[0]
      const width = image.width
      image.close()
      return { width, red }
    }))
  })
}

test('copies only the first frame and saves the animated original', async ({ page }) => {
  const gif = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
    raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
  }).gif({ delay: [100, 100] }).toBuffer()
  const copied = await captureImages(page)
  await page.goto('/?fixture=empty-chat')
  await page.locator('input[type="file"][name="attachment"]').setInputFiles({
    name: 'animated.gif',
    mimeType: 'image/gif',
    buffer: gif,
  })
  await page.getByRole('button', { name: 'Open animated.gif' }).click()
  const dialog = page.getByRole('dialog', { name: 'Media viewer' })
  const image = dialog.getByRole('img', { name: 'animated.gif' })
  await image.click({ button: 'right' })
  await expect(dialog.getByRole('menuitem', { name: 'Copy Link' })).toHaveCount(0)
  await dialog.getByRole('menuitem', { name: 'Copy image' }).click()
  await expect.poll(copied).toEqual([{ width: 1, red: 255 }])
  await image.click({ button: 'right' })
  await page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
  })
  page.once('dialog', (prompt) => prompt.accept('renamed.gif'))
  const saving = page.waitForEvent('download')
  await dialog.getByRole('menuitem', { name: 'Save as…' }).click()
  const saved = await saving
  expect(saved.suggestedFilename()).toBe('renamed.gif')
  expect(await buffer(await saved.createReadStream())).toEqual(gif)
})

test('copies the original image from the thumbnail and lightbox', async ({ page }) => {
  const original = await solidPng(320, 400)
  const preview = await solidPng(80, 100)
  await page.route('https://storage.example.test/*.png', (route) =>
    route.fulfill({
      headers: cors,
      contentType: 'image/png',
      body: route.request().url().endsWith('-preview.png') ? preview : original,
    }))
  const copied = await captureImages(page)
  await page.goto('/?fixture=attachment-download&gallery')
  const first = page.getByRole('button', { name: 'Open first.png' })
  await expect(first.getByRole('img')).toHaveJSProperty('naturalWidth', 80)
  const copy = page.getByRole('menuitem', { name: 'Copy image' })
  await first.click({ button: 'right' })
  await copy.click()
  await expect.poll(copied).toEqual([{ width: 320, red: 0 }])
  await first.click()
  const dialog = page.getByRole('dialog', { name: 'Media viewer' })
  const image = dialog.getByRole('img', { name: 'first.png' })
  await image.click({ button: 'right' })
  await copy.click()
  await expect.poll(copied).toEqual([{ width: 320, red: 0 }, { width: 320, red: 0 }])
  await image.click({ button: 'right' })
  const saving = page.waitForEvent('download')
  await dialog.getByRole('menuitem', { name: 'Download' }).click()
  const saved = await saving
  expect(saved.suggestedFilename()).toBe('first.png')
  expect(await buffer(await saved.createReadStream())).toEqual(original)
  await expect(dialog).toBeVisible()
})

test('opens visible thumbnails and displays the selected preview while originals load', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 })
  const originals = Promise.withResolvers<void>()
  const [firstPreview, firstOriginal, secondPreview, secondOriginal] = await Promise.all([
    solidPng(80, 100),
    solidPng(320, 400),
    solidPng(80, 120),
    solidPng(1200, 1800),
  ])
  await page.route('https://storage.example.test/*-preview.png',
    (route) =>
      route.fulfill({
        headers: cors,
        contentType: 'image/png',
        body: route.request().url().endsWith('first-preview.png')
          ? firstPreview
          : secondPreview,
      }))
  await page.route(
    'https://storage.example.test/second-original.png',
    async (route) => {
      await originals.promise
      await route.fulfill({
        headers: cors,
        contentType: 'image/png',
        body: secondOriginal,
      })
    },
  )
  await page.route('https://storage.example.test/first-original.png',
    (route) =>
      route.fulfill({
        headers: cors,
        contentType: 'image/png',
        body: firstOriginal,
      }))
  await page.goto('/?fixture=attachment-download&gallery')

  const first = page.getByRole('button', { name: 'Open first.png' })
  const second = page.getByRole('button', { name: 'Open second.png' })
  const firstThumb = first.getByRole('img')
  const secondThumb = second.getByRole('img')
  const dialog = page.getByRole('dialog', { name: 'Media viewer' })
  const preview = dialog.locator('[data-slot="lightbox-preview"]')
  const nextImage = dialog.getByRole('img', { name: 'second.png' })
  try {
    await expect(firstThumb).toHaveJSProperty('naturalWidth', 80)
    await expect(secondThumb).toHaveJSProperty('naturalWidth', 80)
    const secondSrc = await secondThumb.getAttribute('src')

    await first.click()
    const firstImage = dialog.getByRole('img', { name: 'first.png' })
    await expect(firstImage).toHaveJSProperty('naturalWidth', 320)

    await dialog.getByRole('button', { name: 'Next media' }).click()
    await expect(preview).toHaveAttribute('src', secondSrc!)
    await expect(preview).toHaveJSProperty('naturalWidth', 80)
    await expect(preview).toBeVisible()
    await expect(preview).toHaveCSS('filter', /blur\(/)
    await expect(preview).toHaveCSS('opacity', '1')
    await expect(nextImage).toHaveCSS('opacity', '0')
  } finally {
    originals.resolve()
  }

  await expect(nextImage).toHaveJSProperty('naturalWidth', 1200)
  await expect(nextImage).toHaveCSS('opacity', '1')
  await expect(preview).toHaveCount(0)
})

function solidPng(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: 'blue' } })
    .png()
    .toBuffer()
}

async function paste(editor: Locator, value: string) {
  await editor.evaluate((node, text) => {
    node.focus()
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    node.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, clipboardData }),
    )
  }, value)
}

test('Save as streams the original thumbnail file to the chosen destination', async ({ page }) => {
  await page.route('https://storage.example.test/api/storage/image', (route) =>
    route.fulfill({ headers: cors, contentType: 'image/png', body: png }))
  await page.goto('/?fixture=attachment-download')
  await page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async ({ suggestedName }: { suggestedName: string }) => ({
        createWritable: () => {
          const bytes: number[] = []
          return new WritableStream<Uint8Array>({
            write(chunk) {
              bytes.push(...chunk)
            },
            close() {
              document.body.dataset.saved = JSON.stringify({ suggestedName, bytes })
            },
          })
        },
      }),
    })
  })
  await page.getByRole('img', { name: 'image.png' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Save as…' }).click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-saved',
    JSON.stringify({ suggestedName: 'image.png', bytes: [...png] }),
  )
})
