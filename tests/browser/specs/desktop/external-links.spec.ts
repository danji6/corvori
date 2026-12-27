import type { DesktopPrompt, DesktopPromptResponse } from '@cv/core/desktop'
import { expect, test } from '@playwright/test'

type Response = [number, DesktopPromptResponse]

function installPrompt() {
  let notify: (prompt: DesktopPrompt | null) => void
  Object.assign(window, {
    corvori: {
      onPrompt(show: typeof notify) {
        notify = show
        show({
          id: 7,
          title: 'Open in your browser?',
          description: 'https://auth.example.test/api/accounts/authorize',
          confirmText: 'Open',
          canCopyLink: true,
        })
      },
      async respondPrompt(...response: Response) {
        const record = Reflect.get(window, 'recordResponse')
        await record(response)
        notify(null)
      },
    },
  })
}

test('browser prompt fits narrow windows and sends only the copy action', async ({ page }) => {
  const responses: Response[] = []
  await page.exposeFunction('recordResponse', (value: Response) => responses.push(value))
  await page.addInitScript(installPrompt)
  await page.goto('/?fixture=desktop-prompt')
  const dialog = page.getByRole('alertdialog')
  const buttons = dialog.getByRole('button')
  await expect(buttons).toHaveText(['Cancel', 'Copy Link', 'Open'])
  for (const width of [620, 440, 320, 220]) {
    await page.setViewportSize({ width, height: 480 })
    await expect.poll(() => buttons.evaluateAll(nodes => nodes.every(node => {
      const box = node.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth
        && box.top >= 0 && box.bottom <= innerHeight
        && node.scrollWidth <= node.clientWidth
    }))).toBe(true)
  }
  await dialog.getByRole('button', { name: 'Copy Link' }).click()
  await expect(dialog).toBeHidden()
  expect(responses).toEqual([[7, 'copyLink']])
})
