import type { Placement } from './browser-engine'

export const SIDEBAR_COLLAPSED_WIDTH = 13 // Tailwind spacing units (4px each)
export const TITLEBAR_HEIGHT = SIDEBAR_COLLAPSED_WIDTH * 4

export type RunnerEvent =
  | { type: 'progress'; stage: string }
  | {
    type: 'ready'
    nativeBrowserToken?: string
    sidecarPort?: number
    port: number
    key: string
    dataDir: string
    setup: boolean
    lanEnabled: boolean
    publicDeployment: boolean
  }
  | { type: 'failed'; message: string; address?: string }
  | { type: 'activity'; busy: boolean | null }
  | { type: 'stopped' }

export type RunnerRequest = { type: 'stop' | 'snapshot' | 'activity' }

export type Preferences = {
  tray: boolean
  login: boolean
  minimized: boolean
  lanEnabled: boolean
  nativeDecorations: boolean
  customTitlebarButtons: boolean
}

export type DesktopInfo = Preferences & {
  version: string
  dataDir: string
  profileDir: string
  profileManaged: boolean
  isLocal: boolean
  publicDeployment: boolean
}

export type UpdateStatus = {
  current: string
  available: boolean
  latest?: string
  notes?: string
  publishedAt?: string
  url?: string
}

export type DesktopPromptRequest = {
  title: string
  description: string
  confirmText: string
  cancelText?: string
  variant?: 'primary' | 'destructive'
}

export type DesktopPrompt = DesktopPromptRequest & {
  id: number
  canCopyLink?: boolean
  copyFailed?: boolean
}

export type DesktopPromptResponse = boolean | 'copyLink'

export type BrowserShortcut =
  | { token: string; action: 'address' }
  | { token: string; action: 'open'; url: string }

export type DesktopBridge = {
  browserView: (bounds?: Placement) => Promise<boolean>
  onBrowserShortcut(listener: (shortcut: BrowserShortcut) => void): () => void
  info(): Promise<DesktopInfo>
  preference(key: keyof Preferences, value: boolean): Promise<void>
  folder(): Promise<void>
  changeDirectory(): Promise<void>
  changeServer(): Promise<void>
  check(): Promise<UpdateStatus>
  update(): Promise<void>
  onPrompt(listener: (prompt: DesktopPrompt | null) => void): () => void
  respondPrompt(id: number, response: DesktopPromptResponse): Promise<void>
}

export type WindowControlsBridge = {
  minimize(): Promise<void>
  toggleMaximize(): Promise<void>
  close(): Promise<void>
  isMaximized(): Promise<boolean>
  onMaximizedChange(listener: (maximized: boolean) => void): () => void
}

declare global {
  interface Window {
    corvori?: DesktopBridge
    corvoriWindow?: WindowControlsBridge
  }
}

export type SavedPreferences = Partial<Preferences> & { pendingLan?: boolean }

export type TitlebarMode = 'overlay' | 'custom' | 'native'

export function titlebarMode(
  prefs: Pick<Preferences, 'nativeDecorations' | 'customTitlebarButtons'>,
): TitlebarMode {
  if (prefs.nativeDecorations) return 'native'
  if (prefs.customTitlebarButtons) return 'custom'
  return 'overlay'
}

export function preferences(value: SavedPreferences): Preferences {
  return {
    tray: value.tray !== false,
    minimized: value.minimized === true,
    login: value.login === true,
    // An interrupted sharing change must restart on loopback.
    lanEnabled: value.pendingLan === undefined && value.lanEnabled === true,
    nativeDecorations: value.nativeDecorations === true,
    customTitlebarButtons: value.customTitlebarButtons === true,
  }
}
