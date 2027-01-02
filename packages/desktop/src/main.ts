import { APP_NAME } from '@cv/core/const'
import { type DesktopPromptRequest, type Preferences, preferences, titlebarMode } from '@cv/core/desktop'
import { app, type BrowserWindow, clipboard, dialog, ipcMain, shell, type Tray } from 'electron'
import { connectBrowserHost, positionBrowser, stopBrowserHost } from './browser/host'
import { createLastViewTracker, restoredViewUrl } from './last-view'
import type { LauncherState } from './launcher'
import { launcherWindow, page, trustedSender } from './launcher-window'
import { installMenu, trayHostAvailable } from './menu'
import { loopback, remoteOrigin } from './policy'
import { chooseProfileMove, cleanup, scheduleMove } from './profile-actions'
import { allowStopPrompt, createPromptManager, httpServerPrompt, type PromptRequest, switchServerPrompt, terminalRunningPrompt } from './prompts'
import { desktopDev, type Ready, startRunner, StartupError } from './runner'
import { info, profile, save, saved, setLogin } from './settings'
import { check, update } from './updates'
import { restoreWindow, sameOriginUrl, workspace } from './windows'

let tray: Tray | undefined
let canHideToTray = false
let control: BrowserWindow
let view: BrowserWindow | undefined
let pendingView: BrowserWindow | undefined
let runner: ReturnType<typeof startRunner> | undefined
let local: Ready | undefined
let quitting = false
let changing = false
let background = false
let destination = saved.remote
let stage = ''
let launcherState: LauncherState | undefined

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  if (desktopDev) {
    process.on('disconnect', () => void quit())
    process.on('message', message => {
      if (message === 'restart') void quit()
      if (message === 'launcher') control?.reload()
      if (message === 'workspace') view?.reload()
    })
  }
  app.on('second-instance', open)
  app.on('activate', open)
  app.on('before-quit', event => {
    if (quitting) return
    event.preventDefault()
    void quit()
  })
  void app.whenReady().then(start).catch(failure)
}

function open() {
  background = false
  const win = control?.isVisible() ? control : view ?? control
  if (!win) return
  if (win.isDestroyed()) return
  reveal(win)
}

function reveal(win: BrowserWindow) {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function sendState() {
  if (launcherState) control.webContents.send('state', launcherState)
}

function show(message = '', settings = false) {
  if (!control || control.isDestroyed()) return
  launcherState = {
    message,
    stage,
    settings,
    destination,
    recovery: saved.pendingLan !== undefined,
  }
  control.setTitle(settings ? 'Desktop settings' : `${APP_NAME} Launcher`)
  sendState()
  if (!background || message || settings) reveal(control)
}

function changeServer() {
  background = false
  show()
}

function close(win: BrowserWindow) {
  win.on('close', event => {
    if (quitting) return
    event.preventDefault()
    if (win === control && view) {
      control.hide()
      return
    }
    if (!preferences(saved).tray) return void quit()
    if (win === view) flushLastView(win)
    if (win === control && stage) background = true
    if (canHideToTray) win.hide()
    else win.minimize()
  })
}

async function createLauncher() {
  const win = launcherWindow()
  close(win)
  win.webContents.on('did-finish-load', () => {
    if (control === win) sendState()
  })
  await win.loadFile(page)
  return win
}

async function start() {
  ipcMain.handle('desktop', handle)
  ipcMain.handle('window-controls', handleWindowControls)
  control = await createLauncher()
  const trayHost = await trayHostAvailable()
  tray = installMenu({
    open,
    changeServer,
    settings: () => show('', true),
    quit: () => void quit(),
  })
  canHideToTray = !!tray && trayHost
  background = saved.minimized === true && !!saved.mode
  if (!desktopDev) void check().catch(() => {})
  const mode = saved.mode ?? (desktopDev ? 'local' : undefined)
  if (mode === 'local') await transition(() => startLocal())
  else if (mode === 'remote' && destination) {
    await transition(() => connect(destination))
  } else show()
  if (!local && !prompts.current(control.webContents)) {
    await transition(() => cleanup(askWorkspace, false))
  }
}

async function changeDirectory(sender: PromptSurface) {
  const move = await chooseProfileMove(request => ask(sender, request), !!runner)
  if (!move || quitting) return
  if (!await allowStop('Move and restart', sender) || quitting) return
  await stop()
  if (quitting) return
  quitting = true
  try {
    scheduleMove(move)
  } catch (error) {
    quitting = false
    throw error
  }
}

async function fallbackPrompt(request: DesktopPromptRequest) {
  const { response } = await dialog.showMessageBox({
    message: request.title,
    detail: request.description,
    buttons: [request.cancelText ?? 'Cancel', request.confirmText],
    cancelId: 0,
    defaultId: 0,
  })
  return response === 1
}

const prompts = createPromptManager(fallbackPrompt, url => clipboard.writeText(url))

const lastViews = createLastViewTracker({
  getSavedViews: () => saved.lastViews,
  persist: views => save({ lastViews: views }),
  isCurrent: win => win === view,
})

function flushLastView(win: BrowserWindow) {
  const update = lastViews.flush(win)
  if (!update.changed) return
  try {
    save({ lastViews: update.lastViews })
  } catch {
    // A disconnected profile drive must not block hiding the window.
  }
}

type PromptSurface = 'launcher' | 'workspace'

function canPrompt(win: BrowserWindow | undefined): win is BrowserWindow {
  return !!win && !win.isDestroyed() && !win.webContents.isDestroyed()
    && !win.webContents.isCrashed()
}

function promptTarget(preferred: PromptSurface) {
  const activeView = preferred === 'workspace' && local ? view : undefined
  if (canPrompt(activeView) && activeView.isVisible()) {
    reveal(activeView)
    return activeView
  }
  if (canPrompt(control)) {
    background = false
    if (!launcherState || (view && !control.isVisible())) show()
    else reveal(control)
    return control
  }
  return undefined
}

function ask(preferred: PromptSurface, request: DesktopPromptRequest) {
  return prompts.ask(promptTarget(preferred), request)
}

/** Use the trusted launcher for remote workspaces and hide it after the prompt. */
async function askWorkspace(request: PromptRequest) {
  const hidden = view && canPrompt(control) && !control.isVisible()
  const target = promptTarget('workspace')
  const confirmed = await prompts.ask(target, request)
  const restore = hidden && target === control && view && canPrompt(control)
  if (restore && !prompts.current(control.webContents)) control.hide()
  return confirmed
}

async function allowStop(action: string, target: PromptSurface) {
  if (!runner) return true
  const busy = await runner.busy()
  return busy === false || ask(target, allowStopPrompt(busy, action))
}

async function confirmSwitchServer() {
  if (!runner) return true
  return ask('launcher', switchServerPrompt(await runner.busy()))
}

function discardView() {
  const current = view
  view = undefined
  if (!current) return
  const viewUpdate = lastViews.detach(current)
  const destroyed = current.isDestroyed()
  if (!destroyed || viewUpdate.changed) {
    try {
      save({
        ...(!destroyed && { bounds: current.getNormalBounds() }),
        ...(viewUpdate.changed && { lastViews: viewUpdate.lastViews }),
      })
    } catch {
      // A disconnected profile drive must not prevent service shutdown.
    }
  }
  if (!destroyed) current.destroy()
}

async function stop(snapshot = false) {
  const showProgress = !quitting
    || [control, view].some(win => win?.isVisible() && !win.isMinimized())
  discardView()
  local = undefined
  const owned = runner
  if (!owned) return
  stage = snapshot ? 'Backing up workspace…' : 'Shutting down...'
  if (showProgress) show()
  try {
    await owned.stop(snapshot)
  } finally {
    stopBrowserHost()
    if (owned === runner) runner = undefined
  }
}

let quitTask: Promise<void> | undefined

function quit() {
  return quitTask ??= (async () => {
    quitting = true
    prompts.cancelAll()
    try {
      await stop()
      app.quit()
    } catch (error) {
      quitting = false
      failure(error)
      quitTask = undefined
    }
  })()
}

function failure(error: unknown) {
  if (quitting) return
  const previous = stage
  stage = ''
  background = false
  const message = error instanceof Error ? error.message : `Could not start ${APP_NAME}.`
  if (!control) {
    dialog.showErrorBox(APP_NAME, message)
    app.exit(1)
    return
  }
  show(previous ? previous + ' — ' + message : message)
  const address = error instanceof StartupError ? error.address : undefined
  if (address && /^http:\/\/127\.0\.0\.1:\d+$/.test(address)) {
    void ask('launcher', terminalRunningPrompt(address)).then(ok => {
      if (ok) void shell.openExternal(address)
    })
  }
}

async function transition(task: () => Promise<void>) {
  if (changing || quitting) return
  changing = true
  try {
    await task()
  } catch (error) {
    failure(error)
  } finally {
    changing = false
  }
}

function createWorkspace(
  origin: string,
  bounds?: Electron.Rectangle,
  key?: string,
) {
  async function askLink(request: PromptRequest) {
    if (win !== view || !win.isVisible()) return false
    // A popup must never replace a pending desktop confirmation.
    if (quitting || prompts.hasPending()) return false
    return askWorkspace(request)
  }

  const mode = titlebarMode(preferences(saved))
  const win = workspace(origin, askLink, bounds, key, mode)
  lastViews.track(win, origin, Boolean(key))
  close(win)
  win.on('page-title-updated', event => {
    if (!key) event.preventDefault()
  })
  win.webContents.on('render-process-gone', () => {
    if (view === win) {
      discardView()
      failure(new Error('Workspace closed unexpectedly. Reconnect to continue.'))
    }
  })
  return win
}

async function recreateWorkspace(focus: boolean) {
  const previous = view
  if (!previous || previous.isDestroyed()) return
  const origin = local ? loopback(local.port) : destination
  if (!origin) return
  const key = local?.key
  const bounds = previous.getNormalBounds()
  const state = {
    visible: previous.isVisible(),
    minimized: previous.isMinimized(),
    maximized: previous.isMaximized(),
  }
  const next = createWorkspace(origin, bounds, key)
  pendingView = next
  try {
    await next.loadURL(sameOriginUrl(previous.webContents.getURL(), origin))
  } catch (error) {
    lastViews.cancel(next)
    next.destroy()
    throw error
  } finally {
    if (pendingView === next) pendingView = undefined
  }
  if (quitting || view !== previous) {
    lastViews.cancel(next)
    return next.destroy()
  }
  lastViews.cancel(previous)
  view = next
  const viewUpdate = lastViews.flush(next)
  save({
    bounds,
    ...(viewUpdate.changed && { lastViews: viewUpdate.lastViews }),
  })
  restoreWindow(next, state, focus)
  if (!previous.isDestroyed()) previous.destroy()
}

async function applyDecorations(fromControl: boolean) {
  await recreateWorkspace(!fromControl)
  if (fromControl && control.isVisible() && !control.isMinimized()) {
    control.focus()
  }
}

async function display(origin: string, key?: string) {
  const win = createWorkspace(origin, saved.bounds, key)
  view = win
  try {
    await win.loadURL(restoredViewUrl(origin, saved.lastViews, Boolean(key)))
    if (view !== win || quitting) return
    stage = ''
    control.hide()
    if (!background) open()
    else if (!canHideToTray) {
      win.show()
      win.minimize()
    }
  } catch {
    if (view === win) discardView()
    throw new Error(
      'Connection failed. Check the address and certificate, then retry.',
    )
  }
}

async function launchRunner(lan?: boolean) {
  // Keep the runner's detailed stage for startup errors only.
  let startupStage = stage
  const owned = startRunner(next => {
    startupStage = next
  }, error => {
    if (owned === runner) {
      runner = undefined
      local = undefined
      discardView()
      failure(error)
    }
  }, lan)
  runner = owned
  try {
    const ready = await owned.ready
    if (!quitting && runner === owned) return ready
  } catch (error) {
    if (runner === owned) {
      runner = undefined
      stage = startupStage
    }
    throw error
  }
}

async function startLocal(lan?: boolean) {
  if (local && view && lan === undefined) {
    control.hide()
    open()
    return
  }

  // Reopen a crashed renderer without interrupting the running services.
  if (!local || lan !== undefined || saved.pendingLan !== undefined) {
    await stop()
    if (quitting) return
    stage = 'Starting up...'
    show()
    const ready = await launchRunner(lan)
    if (!ready) return
    if (ready.setup) background = false
    if (ready.nativeBrowserToken && ready.sidecarPort) {
      await connectBrowserHost(ready.sidecarPort, ready.nativeBrowserToken, ready.dataDir)
    }
    local = ready
  }

  await display(loopback(local.port), local.key)
  if (view) {
    save({
      mode: 'local',
      lanEnabled: local.lanEnabled,
      pendingLan: undefined,
    })
    await cleanup(askWorkspace, true)
  }
}

async function connect(input?: string) {
  if (input === undefined) return startLocal()
  const origin = remoteOrigin(input)
  if (origin.startsWith('http:') && !await ask('launcher', httpServerPrompt(origin))) {
    background = false
    show()
    return
  }
  if (!await confirmSwitchServer()) return
  destination = origin
  await stop()
  if (quitting) return
  stage = 'Connecting to ' + origin
  show()
  await display(origin)
  if (view) save({ mode: 'remote', remote: origin })
}

async function preference(
  key: keyof Preferences,
  value: boolean,
  sender: 'launcher' | 'workspace',
) {
  const known = typeof key === 'string' && Object.hasOwn(preferences({}), key)
  if (!known || typeof value !== 'boolean') {
    throw new Error('Invalid preference')
  }
  if (key === 'login') {
    setLogin(value)
  }
  if (key === 'nativeDecorations' || key === 'customTitlebarButtons') {
    await transition(async () => {
      const previous = titlebarMode(preferences(saved))
      save({ [key]: value })
      if (titlebarMode(preferences(saved)) !== previous) {
        await applyDecorations(sender === 'launcher')
      }
    })
    return
  }
  if (key !== 'lanEnabled') {
    save({ [key]: value })
    return
  }
  if (!local) {
    throw new Error('Only available on this computer.')
  }
  if (local.publicDeployment) {
    throw new Error('Network sharing is disabled when a public URL is configured.')
  }
  await transition(async () => {
    if (!await allowStop('Restart', sender) || quitting) return
    save({ pendingLan: value })
    await startLocal(value)
  })
}

async function prepareUpdate(target: PromptSurface) {
  if (!await allowStop('Restart', target) || quitting) return false
  await stop(true)
  return true
}

function handleWindowControls(
  event: Electron.IpcMainInvokeEvent,
  action: string,
) {
  const win = event.sender === view?.webContents
    ? view
    : event.sender === pendingView?.webContents
    ? pendingView
    : undefined
  if (!win || win.isDestroyed()) throw new Error('Untrusted sender')
  const frame = event.senderFrame
  const origin = local ? loopback(local.port) : destination
  const url = frame ? URL.parse(frame.url) : null
  if (!frame || frame !== event.sender.mainFrame || !origin || url?.origin !== origin) {
    throw new Error('Untrusted sender')
  }
  if (titlebarMode(preferences(saved)) !== 'custom') {
    throw new Error('Custom titlebar buttons are disabled')
  }
  switch (action) {
    case 'minimize':
      win.minimize()
      return
    case 'toggleMaximize':
      if (win.isFullScreen()) win.setFullScreen(false)
      else if (win.isMaximized()) win.unmaximize()
      else win.maximize()
      return
    case 'close':
      win.close()
      return
    case 'isMaximized':
      return win.isMaximized() || win.isFullScreen()
    default:
      throw new Error('Unknown window operation')
  }
}

async function handle(
  event: Electron.IpcMainInvokeEvent,
  action: string,
  ...args: unknown[]
) {
  const sender = trustedSender(event, control, view, local?.port)
  if (action === 'browserView' && sender === 'workspace' && view) {
    return positionBrowser(view, args[0])
  }
  if (sender === 'launcher') {
    if (action === 'quit') return quit()
    if (action === 'settings') return show('', true)
    if (action === 'cancel') {
      if (!view && launcherState?.settings) return show()
      return control.close()
    }
    if (action === 'connect') {
      return transition(() => connect(args[0] as string | undefined))
    }
  }
  switch (action) {
    case 'info':
      return info(local)
    case 'changeDirectory':
      return transition(() => changeDirectory(sender))
    case 'folder': {
      const error = await shell.openPath(profile.root)
      if (error) throw new Error(error)
      return
    }
    case 'preference':
      return preference(args[0] as keyof Preferences, args[1] as boolean, sender)
    case 'change':
      return changeServer()
    case 'check':
      return check()
    case 'prompt':
      return prompts.current(event.sender)
    case 'prompt:respond':
      return prompts.respond(event.sender, args[0], args[1])
    case 'update':
      return transition(() =>
        update(
          () => prepareUpdate(sender),
          () => {
            quitting = true
          },
          request => ask(sender, request),
        )
      )
    default:
      throw new Error('Unknown desktop operation')
  }
}
