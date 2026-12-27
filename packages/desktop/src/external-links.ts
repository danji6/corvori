import { browserUrl } from '@cv/core/browser'
import type { PromptFn } from './prompts'

/** Confirm the destination without displaying sign-in parameters or fragments. */
export async function openExternalLink(
  input: string,
  ask: PromptFn,
  open: (url: string) => Promise<void>,
) {
  const url = browserUrl(input)
  if (!url) return
  const confirmed = await ask({
    title: 'Open in your browser?',
    description: url.origin + url.pathname,
    copyLink: url.href,
    confirmText: 'Open',
  })
  if (confirmed) await open(url.href)
}
