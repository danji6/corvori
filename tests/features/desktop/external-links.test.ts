import { expect, mock, test } from 'bun:test'
import { openExternalLink } from '~/packages/desktop/src/external-links'

test('keeps sign-in parameters out of the prompt and opens the complete URL', async () => {
  const destination = 'https://auth.example.test/authorize'
  const url = destination + '?state=fixture&redirect_uri=http%3A%2F%2Flocalhost#token'
  const open = mock(async () => {})

  await openExternalLink(url, async prompt => {
    expect(prompt.description).toBe(destination)
    expect(open).not.toHaveBeenCalled()
    return true
  }, open)

  expect(open).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledWith(url)
})

test('cancelling an attachment leaves the browser closed', async () => {
  const url = 'http://localhost:3210/api/storage/attachment'
  const open = mock(async () => {})
  const ask = mock(async () => false)
  await openExternalLink(url, ask, open)
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ description: url }))
  expect(open).not.toHaveBeenCalled()
})

test('rejects unsafe popup targets before asking for confirmation', async () => {
  const open = mock(async () => {})
  const ask = mock(async () => true)
  for (const url of ['about:blank', 'file:///example', 'https://user@example.test/']) {
    await openExternalLink(url, ask, open)
  }
  expect(ask).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})
