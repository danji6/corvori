import { APP_NAME } from '@cv/core/const'
import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { installWindowContextMenu } from './menu'
import { loopback } from './policy'
import { configureLauncherWindow, launcherOptions } from './titlebar'

const LAUNCHER_WIDTH = 440
const LAUNCHER_HEIGHT = 580

export const page = join(app.getAppPath(), 'renderer', 'index.html')

export function launcherWindow() {
  const win = new BrowserWindow({
    ...launcherOptions(LAUNCHER_WIDTH, LAUNCHER_HEIGHT),
    show: false,
    title: `${APP_NAME} Launcher`,
    webPreferences: {
      preload: join(app.getAppPath(), 'launcher.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'launcher',
    },
  })
  configureLauncherWindow(win)
  installWindowContextMenu(win)
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return win
}

export function trustedSender(
  event: Electron.IpcMainInvokeEvent,
  control: BrowserWindow,
  view?: BrowserWindow,
  port?: number,
) {
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame) throw new Error('Unknown frame')
  const launcher = event.sender === control.webContents
    && frame.url === pathToFileURL(page).href
  if (launcher) return 'launcher'
  const trusted = port && event.sender === view?.webContents
    && new URL(frame.url).origin === loopback(port)
  if (!trusted) throw new Error('Untrusted sender')
  return 'workspace'
}
