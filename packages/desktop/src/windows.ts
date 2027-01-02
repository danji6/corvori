import { APP_NAME } from '@cv/core/const'
import type { TitlebarMode } from '@cv/core/desktop'
import { app, BrowserWindow, screen, session as sessions, shell } from 'electron'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { openExternalLink } from './external-links'
import { installWindowContextMenu } from './menu'
import { allowedRequest, allowedWorkspacePermission } from './policy'
import type { PromptFn } from './prompts'
import { desktopDev } from './runner'
import { configureTitlebar, windowOptions } from './titlebar'
import { CUSTOM_TITLEBAR_ARG } from './window-controls'

export type WindowVisibility = {
  visible: boolean
  minimized: boolean
  maximized?: boolean
}

export function restoreWindow(
  win: BrowserWindow,
  state: WindowVisibility,
  focus: boolean,
) {
  if (!state.visible) return
  if (state.minimized) {
    win.showInactive()
    win.minimize()
    return
  }
  if (focus) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  } else {
    win.showInactive()
  }
  if (state.maximized) win.maximize()
}

export function sameOriginUrl(currentUrl: string, origin: string) {
  try {
    return currentUrl && new URL(currentUrl).origin === origin ? currentUrl : origin
  } catch {
    return origin
  }
}

export function windowBounds(saved?: Electron.Rectangle) {
  if (saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) {
    const area = screen.getDisplayMatching(saved).workArea
    const width = Math.min(area.width, Math.max(620, saved.width))
    const height = Math.min(area.height, Math.max(470, saved.height))
    return {
      width,
      height,
      x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    }
  }
  return { width: 1180, height: 810 }
}

export function workspace(
  origin: string,
  ask: PromptFn,
  bounds?: Electron.Rectangle,
  key?: string,
  mode: TitlebarMode = 'overlay',
) {
  const partition = key
    ? 'persist:local'
    : 'persist:remote-' + createHash('sha256').update(origin).digest('hex')
  // Vite caches optimized modules indefinitely, but each proof is single-use.
  const options = desktopDev && key ? { cache: false } : undefined
  const session = sessions.fromPartition(partition, options)
  const preload = key
    ? join(app.getAppPath(), 'preload.cjs')
    : mode === 'custom'
    ? join(app.getAppPath(), 'window-controls-preload.cjs')
    : undefined
  const additionalArguments = key && mode === 'custom'
    ? [CUSTOM_TITLEBAR_ARG]
    : undefined

  const win = new BrowserWindow({
    ...windowBounds(bounds),
    ...windowOptions(mode),
    minWidth: 620,
    minHeight: 470,
    show: false,
    title: APP_NAME,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      session,
      preload,
      additionalArguments,
    },
  })

  configureTitlebar(win, mode)
  installWindowContextMenu(win)

  const contents = win.webContents

  session.setPermissionCheckHandler((_, permission, _origin, details) =>
    allowedWorkspacePermission(origin, permission, details)
  )
  session.setPermissionRequestHandler((_, permission, callback, details) => {
    callback(allowedWorkspacePermission(origin, permission, details))
  })

  session.webRequest.onBeforeRequest((details, callback) => {
    // Electron loads its bundled inspector in a separate WebContents.
    const bundledDevTools = details.webContents?.getType() === 'remote'
      && details.url.startsWith('devtools://devtools/bundled/')
    if (bundledDevTools) return callback({ cancel: false })

    const main = details.resourceType === 'mainFrame'
    callback({
      cancel: key
        ? main && new URL(details.url).origin !== origin
        : !allowedRequest(origin, details.url, main),
    })
  })

  if (key) verifyLocal(session, origin, key)

  contents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    void openExternalLink(url, ask, shell.openExternal).catch(() => {
      console.warn('Could not open the link in the default browser.')
    })
    return { action: 'deny' }
  })

  return win
}

const verifiedSessions = new WeakMap<Electron.Session, string>()

/** Authenticate each local document and asset before Chromium can execute it. */
function verifyLocal(session: Electron.Session, origin: string, key: string) {
  const signature = `${origin}\0${key}`
  if (verifiedSessions.get(session) === signature) return
  verifiedSessions.set(session, signature)
  const expected = new Map<number, string>()
  const filter = { urls: [origin + '/*'] }
  const requests = session.webRequest
  requests.onBeforeSendHeaders(filter, (details, callback) => {
    const challenge = randomBytes(32).toString('hex')
    expected.set(details.id, createHmac('sha256', key).update(challenge).digest('hex'))
    callback({
      requestHeaders: { ...details.requestHeaders, 'X-Corvori-Challenge': challenge },
    })
  })
  requests.onHeadersReceived(filter, (details, callback) => {
    const proof = Object.entries(details.responseHeaders ?? {}).find(([name]) =>
      name.toLowerCase() === 'x-corvori-proof'
    )?.[1][0]
    callback({ cancel: !proof || expected.get(details.id) !== proof })
    expected.delete(details.id)
  })
  requests.onErrorOccurred(filter, details => {
    expected.delete(details.id)
  })
}
