import { expect, type Page, test } from '@playwright/test'

const authorizationUrl = 'https://auth.example.test/authorize?state=fixture'

async function newChatGPTConnection(page: Page) {
  await page.goto('/?fixture=provider-connections')
  await page.getByRole('button', { name: 'Add connection' }).click()
  await page.getByText('Select provider…', { exact: true }).click()
  await page.getByRole('option', { name: 'OpenAI', exact: true }).click()
  await page.getByText('API key', { exact: true }).first().click()
  await page
    .getByRole('option', { name: 'ChatGPT subscription', exact: true })
    .click()
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
  await expect(signIn).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  return signIn
}

test('desktop sends the ChatGPT authorization URL to the external browser', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { corvori: {} }))
  const signIn = await newChatGPTConnection(page)
  const requests = await page.evaluateHandle(() => {
    const urls: string[] = []
    // Electron handles the URL externally and denies the popup.
    window.open = (url) => {
      urls.push(String(url))
      return null
    }
    return urls
  })
  await signIn.click()
  await expect.poll(() => requests.jsonValue()).toEqual([authorizationUrl])
  await expect(page).toHaveURL('/?fixture=provider-connections')
})

test('new ChatGPT connections expose sign-in before saving and stay expanded', async ({ page }) => {
  await page.context().route(authorizationUrl,
    route => route.fulfill({ body: 'Sign in' }))
  const signIn = await newChatGPTConnection(page)
  const popup = page.waitForEvent('popup')
  await signIn.click()
  await expect(await popup).toHaveURL(authorizationUrl)
  await expect(page.getByLabel('Saved connection count')).toHaveText('2')
  await expect(
    page
      .getByRole('button', { name: 'Cancel sign-in', exact: true })
      .or(page.getByRole('button', { name: 'Disconnect', exact: true })),
  ).toBeVisible()
  await expect(page.getByPlaceholder('e.g. OpenAI')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel settings' }).click()
  await expect(page.getByLabel('Saved connection count')).toHaveText('2')
  await expect(page.getByText('OpenAI', { exact: true }).first()).toBeVisible()
})
