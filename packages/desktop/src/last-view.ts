export const LOCAL_VIEW_KEY = 'local'

const MAX_SAVED_VIEWS = 32
const DEFAULT_SAVE_DELAY_MS = 300

function hasControlChar(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

export type SavedViews = Record<string, string>

export type SavedViewUpdate =
  | { changed: false }
  | { changed: true; lastViews: SavedViews | undefined }

export type TrackedContents = {
  isDestroyed(): boolean
  getURL(): string
  on(
    event: 'did-navigate',
    listener: (event: unknown, url: string, httpResponseCode: number) => void,
  ): unknown
  on(
    event: 'did-navigate-in-page',
    listener: (event: unknown, url: string, isMainFrame: boolean) => void,
  ): unknown
}

export type TrackedWindow = {
  isDestroyed(): boolean
  webContents: TrackedContents
}

type WindowState = {
  origin: string
  key: string
  loaded: boolean
  lastPath?: string
  timer?: ReturnType<typeof setTimeout>
}

type TrackerOptions = {
  getSavedViews: () => unknown
  persist: (views: SavedViews | undefined) => void
  isCurrent: (win: TrackedWindow) => boolean
  delayMs?: number
}

/** Identifies the storage bucket for a workspace's last view. */
export function viewKey(origin: string, isLocal: boolean) {
  return isLocal ? LOCAL_VIEW_KEY : origin
}

/** Reads a sanitized map of saved view paths from untrusted settings data. */
export function readSavedViews(raw: unknown): SavedViews {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const views: SavedViews = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') views[key] = value
  }
  return views
}

/** Extracts a restorable same-origin relative path (pathname + search + hash). */
export function viewPathFromUrl(url: string, origin: string): string | undefined {
  if (!url) return undefined
  const parsed = URL.parse(url)
  const expected = URL.parse(origin)
  if (!parsed || !expected || parsed.origin !== expected.origin) return undefined
  if (parsed.username || parsed.password) return undefined
  if (parsed.pathname.startsWith('//')) return undefined
  const path = parsed.pathname + parsed.search + parsed.hash
  if (hasControlChar(path)) return undefined
  return path
}

/** Resolves a saved relative path against the workspace origin, falling back safely. */
export function resolveViewUrl(origin: string, savedPath?: string): string {
  const expected = URL.parse(origin)
  if (!expected) return origin
  if (
    typeof savedPath !== 'string'
    || !savedPath.startsWith('/')
    || savedPath.startsWith('//')
    || hasControlChar(savedPath)
  ) {
    return origin
  }
  const resolved = URL.parse(savedPath, expected)
  if (!resolved || resolved.origin !== expected.origin) return origin
  if (resolved.username || resolved.password) return origin
  return resolved.href
}

/** Computes the initial URL to load for a local or remote workspace. */
export function restoredViewUrl(
  origin: string,
  savedViews: unknown,
  isLocal: boolean,
): string {
  const views = readSavedViews(savedViews)
  return resolveViewUrl(origin, views[viewKey(origin, isLocal)])
}

/** Returns an updated saved-views map when the path changed, or undefined if unchanged. */
export function withLastView(
  current: unknown,
  key: string,
  path: string,
  limit = MAX_SAVED_VIEWS,
): SavedViews | undefined {
  const entries = readSavedViews(current)
  if ((entries[key] ?? '/') === path) return undefined

  const next: SavedViews = {}
  for (const [existingKey, value] of Object.entries(entries)) {
    if (existingKey !== key) next[existingKey] = value
  }
  if (path !== '/') next[key] = path

  const keys = Object.keys(next)
  while (keys.length > limit) {
    const oldest = keys.find(candidate => candidate !== LOCAL_VIEW_KEY) ?? keys[0]
    delete next[oldest]
    keys.splice(keys.indexOf(oldest), 1)
  }
  return next
}

function normalizeSavedViews(views: SavedViews): SavedViews | undefined {
  return Object.keys(views).length ? views : undefined
}

function clearTimer(state: WindowState) {
  if (!state.timer) return
  clearTimeout(state.timer)
  state.timer = undefined
}

function latestPath(win: TrackedWindow, state: WindowState): string | undefined {
  if (state.loaded && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    const live = viewPathFromUrl(win.webContents.getURL(), state.origin)
    if (live) return live
  }
  return state.lastPath
}

/** Tracks workspace navigations and persists the last visited view per server. */
export function createLastViewTracker({
  getSavedViews,
  persist,
  isCurrent,
  delayMs = DEFAULT_SAVE_DELAY_MS,
}: TrackerOptions) {
  const states = new WeakMap<TrackedWindow, WindowState>()

  function computeUpdate(win: TrackedWindow, state: WindowState): SavedViewUpdate {
    const path = latestPath(win, state)
    if (!path) return { changed: false }
    const next = withLastView(getSavedViews(), state.key, path)
    if (!next) return { changed: false }
    return { changed: true, lastViews: normalizeSavedViews(next) }
  }

  function record(win: TrackedWindow, state: WindowState, url: string) {
    const path = viewPathFromUrl(url, state.origin)
    if (!path) return
    state.loaded = true
    state.lastPath = path
    if (!isCurrent(win)) return

    clearTimer(state)
    if (!withLastView(getSavedViews(), state.key, path)) return
    state.timer = setTimeout(() => {
      state.timer = undefined
      if (!isCurrent(win) || states.get(win) !== state) return
      const update = computeUpdate(win, state)
      if (!update.changed) return
      try {
        persist(update.lastViews)
      } catch {
        // A disconnected profile drive must not interrupt navigation.
      }
    }, delayMs)
  }

  function track(win: TrackedWindow, origin: string, isLocal: boolean) {
    const state: WindowState = {
      origin,
      key: viewKey(origin, isLocal),
      loaded: false,
    }
    states.set(win, state)
    win.webContents.on('did-navigate', (_event, url, httpResponseCode) => {
      if (states.get(win) !== state || httpResponseCode >= 400) return
      record(win, state, url)
    })
    win.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || states.get(win) !== state) return
      record(win, state, url)
    })
  }

  function flush(win: TrackedWindow): SavedViewUpdate {
    const state = states.get(win)
    if (!state) return { changed: false }
    clearTimer(state)
    return computeUpdate(win, state)
  }

  function cancel(win: TrackedWindow) {
    const state = states.get(win)
    if (!state) return
    clearTimer(state)
    states.delete(win)
  }

  function detach(win: TrackedWindow): SavedViewUpdate {
    const update = flush(win)
    cancel(win)
    return update
  }

  return { track, flush, cancel, detach }
}
