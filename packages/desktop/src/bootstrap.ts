import { APP_NAME } from '@cv/core/const'
import { regularProfile } from '@cv/core/profile'
import { defaultProfileRoot, locateProfile, moveName } from '@cv/core/profile-location'
import { maintenanceName } from '@cv/core/profile-move'
import { app, dialog } from 'electron'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { launcherWindow, page } from './launcher-window'
import { runProfileWorker } from './profile-worker'

const request = join(defaultProfileRoot(), moveName)

app.commandLine.appendSwitch('disable-quic')
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')

function relaunch() {
  app.relaunch()
  app.exit()
}

async function recover(error: unknown) {
  while (true) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: 'Profile unavailable',
      detail: error instanceof Error ? error.message : 'Reconnect the profile drive.',
      buttons: ['Retry', 'Locate profile…', 'Quit'],
      cancelId: 2,
    })
    if (response === 2) return app.quit()
    try {
      if (response === 1) {
        const { filePaths } = await dialog.showOpenDialog({
          title: `Locate your existing ${APP_NAME} profile`,
          properties: ['openDirectory'],
        })
        if (!filePaths.length) continue
        locateProfile(filePaths[0])
      }
      regularProfile()
      return relaunch()
    } catch (reason) {
      error = reason
    }
  }
}

async function move() {
  const win = launcherWindow()
  win.on('close', event => event.preventDefault())
  const show = (percent: number) => {
    win.setProgressBar(percent / 100)
    win.webContents.send('state', {
      maintenance: true,
      stage: `Copying and verifying your profile… ${percent}%`,
    })
  }
  try {
    await win.loadFile(page)
    show(0)
    win.show()
    await runProfileWorker(['move'], show)
  } catch (error) {
    dialog.showErrorBox('Could not move profile',
      error instanceof Error ? error.message : 'The move was interrupted.')
  } finally {
    rmSync(request, { force: true })
  }
  relaunch()
}

// Keep Chromium away from both profiles during recovery and migration.
function maintenance(task: () => Promise<void>) {
  app.setPath('userData', join(defaultProfileRoot(), maintenanceName))
  if (!app.requestSingleInstanceLock()) return app.quit()
  void app.whenReady().then(task).catch(error => {
    dialog.showErrorBox(APP_NAME, String(error))
    app.exit(1)
  })
}

function bootstrap() {
  if (!process.env.CORVORI_PROFILE_DIR && existsSync(request)) return maintenance(move)
  try {
    const directory = app.isPackaged ? 'desktop' : 'desktop-dev'
    app.setPath('userData', join(regularProfile(), directory))
  } catch (error) {
    return maintenance(() => recover(error))
  }
  void import('./main')
}

bootstrap()
