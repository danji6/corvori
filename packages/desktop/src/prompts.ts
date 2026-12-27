import { APP_NAME } from '@cv/core/const'
import type { DesktopPrompt, DesktopPromptRequest } from '@cv/core/desktop'

export type PromptRequest = DesktopPromptRequest & { copyLink?: string }
export type PromptFn = (request: PromptRequest) => Promise<boolean>

export type PromptContents = {
  isDestroyed(): boolean
  send(channel: string, payload: DesktopPrompt | null): void
  once(
    event: 'render-process-gone' | 'did-start-navigation',
    listener: () => void,
  ): unknown
  off(
    event: 'render-process-gone' | 'did-start-navigation',
    listener: () => void,
  ): unknown
}

export type PromptWindow = {
  isDestroyed(): boolean
  webContents: PromptContents
  once(event: 'hide' | 'closed', listener: () => void): unknown
  off(event: 'hide' | 'closed', listener: () => void): unknown
}

type PendingPrompt = {
  prompt: DesktopPrompt
  copyLink?: string
  copying?: boolean
  target: PromptWindow
  settle: (confirmed: boolean) => void
  cleanup: () => void
}

/** Coordinates in-app confirmation prompts between Electron main and trusted windows. */
export function createPromptManager(
  fallback: PromptFn,
  copy?: (url: string) => Promise<void>,
) {
  let nextId = 1
  let pending: PendingPrompt | undefined

  function clear(confirmed: boolean, notifyRenderer = true) {
    const active = pending
    if (!active) return
    pending = undefined
    active.cleanup()
    if (
      notifyRenderer && !active.target.isDestroyed()
      && !active.target.webContents.isDestroyed()
    ) {
      active.target.webContents.send('prompt', null)
    }
    active.settle(confirmed)
  }

  function ask(target: PromptWindow | undefined, request: PromptRequest) {
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) {
      return fallback(request)
    }
    clear(false)
    // Keep the full authorization URL in the main process.
    const { copyLink, ...details } = request
    const prompt: DesktopPrompt = { ...details, id: nextId++ }
    if (copyLink && copy) prompt.canCopyLink = true
    return new Promise<boolean>(resolve => {
      const cancel = () => clear(false)
      target.once('hide', cancel)
      target.once('closed', cancel)
      target.webContents.once('render-process-gone', cancel)
      target.webContents.once('did-start-navigation', cancel)
      pending = {
        prompt,
        copyLink,
        target,
        settle: resolve,
        cleanup() {
          if (!target.isDestroyed()) {
            target.off('hide', cancel)
            target.off('closed', cancel)
          }
          if (!target.webContents.isDestroyed()) {
            target.webContents.off('render-process-gone', cancel)
            target.webContents.off('did-start-navigation', cancel)
          }
        },
      }
      target.webContents.send('prompt', prompt)
    })
  }

  function current(sender: unknown) {
    return pending && pending.target.webContents === sender ? pending.prompt : null
  }

  async function copyLink(active: PendingPrompt) {
    if (!active.copyLink || !copy) return
    active.copying = true
    try {
      await copy(active.copyLink)
    } catch {
      if (pending !== active) return
      active.copying = false
      active.prompt = { ...active.prompt, copyFailed: true }
      active.target.webContents.send('prompt', active.prompt)
      return
    }
    if (pending === active) clear(false)
  }

  function respond(sender: unknown, id: unknown, response: unknown) {
    const valid = typeof response === 'boolean' || response === 'copyLink'
    if (typeof id !== 'number' || !valid) {
      throw new Error('Invalid prompt response')
    }
    if (!pending || pending.prompt.id !== id || pending.target.webContents !== sender) {
      return
    }
    if (pending.copying) return
    if (response === 'copyLink') return copyLink(pending)
    clear(response)
  }

  return {
    ask,
    hasPending: () => !!pending,
    current,
    respond,
    cancelAll: () => clear(false),
  }
}

export function allowStopPrompt(
  busy: boolean | null,
  action: string,
): DesktopPromptRequest {
  return {
    title: busy ? 'Work is still running' : 'Could not check for active work',
    description: 'Stopping the server will interrupt ongoing activity.',
    confirmText: action,
    variant: 'destructive',
  }
}

export function switchServerPrompt(busy: boolean | null): DesktopPromptRequest {
  if (busy === true) {
    return {
      title: 'Work is still running',
      description:
        'Switching servers will stop the local server and interrupt ongoing activity.',
      confirmText: 'Switch server',
      variant: 'destructive',
    }
  }
  return {
    title: 'Stop the server?',
    description: busy === null
      ? 'Could not check for active work. Switching servers will stop the local server and could interrupt ongoing activity.'
      : 'Switching servers will stop the local server on this computer.',
    confirmText: 'Switch server',
    variant: busy === null ? 'destructive' : undefined,
  }
}

export function httpServerPrompt(origin: string): DesktopPromptRequest {
  return {
    title: 'Connect to ' + origin + '?',
    description:
      'Traffic on this server is unencrypted and sensitive data could be exposed to anyone intercepting it.',
    confirmText: 'Connect anyway',
    variant: 'destructive',
  }
}

export function terminalRunningPrompt(address: string): DesktopPromptRequest {
  return {
    title: `${APP_NAME} is running in a terminal`,
    description: address,
    confirmText: 'Open in browser',
  }
}
