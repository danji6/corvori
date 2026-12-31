import type { BrowserTabInfo } from '@cv/core/browser'

import { sideChatIdFromTab, sideChatTabId } from './side-chats/side-chat-context'

export type RightSidebarSelectionIntent = {
  base?: string
  target: string
}

export type ResolveRightSidebarTabArgs = {
  connected: boolean
  serverSelected: string | undefined
  browserTabs: readonly BrowserTabInfo[]
  fileIds?: readonly string[]
  sideChatIds: readonly string[]
  intent?: RightSidebarSelectionIntent
  canOpenNewTab: boolean
}

/**
 * Resolves the active right-sidebar tab across Session, Side Chats, Browser tabs,
 * and the unified New Tab page without flickering while browser selection switches are in flight.
 */
export function resolveRightSidebarTab({
  connected,
  serverSelected,
  browserTabs,
  sideChatIds,
  fileIds,
  intent,
  canOpenNewTab,
}: ResolveRightSidebarTabArgs): string {
  const liveBrowser = connected
      && serverSelected
      && browserTabs.some((tab) => tab.id === serverSelected)
    ? serverSelected
    : undefined

  if (!intent) return liveBrowser ?? 'session'

  const serverChanged = connected && serverSelected !== intent.base
  if (serverChanged && liveBrowser) return liveBrowser

  const { target } = intent
  if (fileIds?.includes(target)) return target
  if (target === 'session') return 'session'
  if (target === 'new') return canOpenNewTab ? 'new' : (liveBrowser ?? 'session')

  const sideChatId = sideChatIdFromTab(target)
  if (sideChatId !== null) {
    if (sideChatIds.includes(sideChatId)) return target
    return liveBrowser ?? 'session'
  }

  if (connected && browserTabs.some((tab) => tab.id === target)) {
    return target
  }
  return liveBrowser ?? 'session'
}

/** Picks the tab to focus after closing a side-chat tab. */
export function nextTabAfterSideChatClose(
  sideChatIds: readonly string[],
  browserTabs: readonly BrowserTabInfo[],
  closedSessionId: string,
  canOpenNewTab: boolean,
  fileIds: readonly string[] = [],
): string {
  const index = sideChatIds.indexOf(closedSessionId)
  const remaining = sideChatIds.filter((id) => id !== closedSessionId)
  if (remaining.length > 0) {
    const neighbor = remaining[index > 0 ? index - 1 : 0]
    if (neighbor) return sideChatTabId(neighbor)
  }
  if (fileIds.length) return fileIds[0]!
  if (browserTabs.length > 0) return browserTabs[0]!.id
  return canOpenNewTab ? 'new' : 'session'
}

/** Picks the tab to focus after closing a browser tab. */
export function nextTabAfterBrowserClose(
  browserTabs: readonly BrowserTabInfo[],
  sideChatIds: readonly string[],
  closedBrowserTabId: string,
  canOpenNewTab: boolean,
  fileIds: readonly string[] = [],
): string | undefined {
  const index = browserTabs.findIndex((tab) => tab.id === closedBrowserTabId)
  if (index === -1) return undefined
  const remaining = browserTabs.filter((tab) => tab.id !== closedBrowserTabId)
  if (remaining.length > 0) {
    return remaining[index > 0 ? index - 1 : 0]?.id
  }
  if (fileIds.length) return fileIds.at(-1)
  const lastSideChat = sideChatIds.at(-1)
  if (lastSideChat) return sideChatTabId(lastSideChat)
  return canOpenNewTab ? 'new' : 'session'
}
