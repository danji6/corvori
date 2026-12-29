import { APP_NAME } from '@cv/core/const'
import { TITLEBAR_HEIGHT, type TitlebarMode } from '@cv/core/desktop'
import { colord } from 'colord'
import { app, type BrowserWindow, type BrowserWindowConstructorOptions, nativeTheme } from 'electron'
import { join } from 'node:path'

const height = TITLEBAR_HEIGHT

function overlay(dark: boolean) {
  return {
    height,
    color: '#00000000',
    symbolColor: dark ? '#e5e3eb' : '#27252c',
  }
}

function baseWindowOptions(): BrowserWindowConstructorOptions {
  const icon = process.platform === 'linux'
    ? join(app.getAppPath(), 'icon.png')
    : undefined
  return {
    icon,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
  }
}

export function launcherOptions(
  width: number,
  height: number,
): BrowserWindowConstructorOptions {
  return {
    ...baseWindowOptions(),
    width,
    height,
    minWidth: width,
    minHeight: height,
    maxWidth: width,
    maxHeight: height,
    frame: false,
    resizable: false,
    maximizable: false,
  }
}

export function windowOptions(
  mode: TitlebarMode = 'overlay',
): BrowserWindowConstructorOptions {
  const base = baseWindowOptions()
  if (mode === 'native') return base
  if (mode === 'custom') {
    return {
      ...base,
      titleBarStyle: 'hidden',
      titleBarOverlay: false,
    }
  }
  return {
    ...base,
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(nativeTheme.shouldUseDarkColors),
    trafficLightPosition: { x: 16, y: Math.round((TITLEBAR_HEIGHT - 14) / 2) },
  }
}

export function configureLauncherWindow(win: BrowserWindow) {
  win.webContents.on('did-change-theme-color', (_, color) => {
    if (color) win.setBackgroundColor(color)
  })
}

function notifyMaximized(win: BrowserWindow) {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return
  win.webContents.send('window-maximized', win.isMaximized() || win.isFullScreen())
}

export function configureTitlebar(
  win: BrowserWindow,
  mode: TitlebarMode = 'overlay',
) {
  const contents = win.webContents
  contents.on('did-change-theme-color', (_, color) => {
    if (!color) return
    win.setBackgroundColor(color)
    if (mode === 'overlay' && process.platform !== 'darwin') {
      win.setTitleBarOverlay(overlay(colord(color).isDark()))
    }
  })
  if (mode === 'native') return
  if (mode === 'custom') {
    if (process.platform === 'darwin') win.setWindowButtonVisibility(false)
    win.on('maximize', () => notifyMaximized(win))
    win.on('unmaximize', () => notifyMaximized(win))
    win.on('enter-full-screen', () => notifyMaximized(win))
    win.on('leave-full-screen', () => notifyMaximized(win))
  }
  // Advertise the layout to both local and remote clients without a remote bridge.
  contents.setUserAgent(
    contents.getUserAgent() + ` ${APP_NAME}Desktop/` + process.platform,
  )
}
