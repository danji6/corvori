import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { createLastViewTracker, LOCAL_VIEW_KEY, resolveViewUrl, restoredViewUrl, type SavedViews, type TrackedContents, type TrackedWindow, viewPathFromUrl, withLastView } from '~/packages/desktop/src/last-view'

function fakeWindow(initialUrl = '') {
  const events = new EventEmitter()
  let url = initialUrl
  let destroyed = false

  const webContents: TrackedContents = {
    isDestroyed: () => destroyed,
    getURL: () => url,
    on: (event, listener) => events.on(event, listener),
  }

  const win: TrackedWindow = {
    isDestroyed: () => destroyed,
    webContents,
  }

  return {
    win,
    navigate(nextUrl: string, httpResponseCode = 200) {
      url = nextUrl
      events.emit('did-navigate', {}, nextUrl, httpResponseCode)
    },
    navigateInPage(nextUrl: string, isMainFrame = true) {
      if (isMainFrame) url = nextUrl
      events.emit('did-navigate-in-page', {}, nextUrl, isMainFrame)
    },
    setUrl(nextUrl: string) {
      url = nextUrl
    },
    destroy() {
      destroyed = true
    },
  }
}

describe('desktop last-view URL helpers', () => {
  test('restores local views across port changes and isolates remote origins', () => {
    const saved: SavedViews = {
      [LOCAL_VIEW_KEY]: '/?id=chat-1&view=settings:behavior#top',
      'https://team.example': '/tasks/42',
    }

    expect(restoredViewUrl('http://localhost:4173', saved, true)).toBe(
      'http://localhost:4173/?id=chat-1&view=settings:behavior#top',
    )
    expect(restoredViewUrl('http://localhost:5999', saved, true)).toBe(
      'http://localhost:5999/?id=chat-1&view=settings:behavior#top',
    )
    expect(restoredViewUrl('https://team.example', saved, false)).toBe(
      'https://team.example/tasks/42',
    )
    expect(restoredViewUrl('https://other.example', saved, false)).toBe(
      'https://other.example',
    )
  })

  test('rejects unsafe, cross-origin, and corrupted saved view values', () => {
    const origin = 'https://app.example'
    for (
      const bad of [
        '',
        'relative',
        '//evil.example/phish',
        '/\\evil.example/phish',
        'https://evil.example/?id=1',
        'javascript:alert(1)',
        'file:///etc/passwd',
        '/?id=1\nSet-Cookie:x=1',
      ]
    ) {
      expect(resolveViewUrl(origin, bad)).toBe(origin)
    }

    expect(viewPathFromUrl('about:blank', origin)).toBeUndefined()
    expect(viewPathFromUrl('chrome-error://chromewebdata/', origin)).toBeUndefined()
    expect(viewPathFromUrl('https://other.example/?id=1', origin)).toBeUndefined()
    expect(viewPathFromUrl('https://user:pass@app.example/?id=1', origin)).toBeUndefined()
    expect(viewPathFromUrl('https://app.example//evil.example', origin)).toBeUndefined()

    expect(restoredViewUrl(origin, null, false)).toBe(origin)
    expect(restoredViewUrl(origin, ['/?id=1'], false)).toBe(origin)
    expect(restoredViewUrl(origin, { [origin]: 123 }, false)).toBe(origin)
  })

  test('clears root views, skips no-ops, and preserves local when evicting old remotes', () => {
    expect(withLastView(undefined, LOCAL_VIEW_KEY, '/')).toBeUndefined()

    const first = withLastView(undefined, LOCAL_VIEW_KEY, '/?id=a')
    expect(first).toEqual({ [LOCAL_VIEW_KEY]: '/?id=a' })
    expect(withLastView(first, LOCAL_VIEW_KEY, '/?id=a')).toBeUndefined()

    const withRemote = withLastView(first, 'https://one.example', '/tasks')
    expect(withRemote).toEqual({
      [LOCAL_VIEW_KEY]: '/?id=a',
      'https://one.example': '/tasks',
    })

    const clearedLocal = withLastView(withRemote, LOCAL_VIEW_KEY, '/')
    expect(clearedLocal).toEqual({ 'https://one.example': '/tasks' })

    let bounded: SavedViews | undefined = { [LOCAL_VIEW_KEY]: '/?id=local' }
    bounded = withLastView(bounded, 'https://r1.example', '/?id=1', 3)
    bounded = withLastView(bounded, 'https://r2.example', '/?id=2', 3)
    bounded = withLastView(bounded, 'https://r3.example', '/?id=3', 3)
    expect(bounded).toEqual({
      [LOCAL_VIEW_KEY]: '/?id=local',
      'https://r2.example': '/?id=2',
      'https://r3.example': '/?id=3',
    })
  })
})

describe('desktop last-view tracker', () => {
  test('debounces rapid SPA navigations and ignores subframes and HTTP errors', async () => {
    let savedViews: SavedViews | undefined
    const writes: Array<SavedViews | undefined> = []
    const origin = 'http://localhost:4173'
    const page = fakeWindow()
    const tracker = createLastViewTracker({
      getSavedViews: () => savedViews,
      persist(next) {
        savedViews = next
        writes.push(next)
      },
      isCurrent: win => win === page.win,
      delayMs: 15,
    })

    tracker.track(page.win, origin, true)
    page.navigate(`${origin}/`, 200)
    page.navigateInPage(`${origin}/?id=first`, true)
    page.navigateInPage('https://embed.example/frame', false)
    page.navigateInPage(`${origin}/?id=subframe`, false)
    page.navigate(`${origin}/error`, 502)
    page.navigateInPage(`${origin}/?id=second&view=settings:general`, true)

    await Bun.sleep(40)
    expect(writes).toEqual([{ [LOCAL_VIEW_KEY]: '/?id=second&view=settings:general' }])

    // Navigating back to root clears the saved entry.
    page.navigateInPage(`${origin}/`, true)
    await Bun.sleep(40)
    expect(writes).toEqual([
      { [LOCAL_VIEW_KEY]: '/?id=second&view=settings:general' },
      undefined,
    ])
    expect(savedViews).toBeUndefined()
  })

  test('flushes immediately on detach, cancels pending timers, and survives renderer crash', async () => {
    let savedViews: SavedViews | undefined = { [LOCAL_VIEW_KEY]: '/?id=old' }
    const writes: Array<SavedViews | undefined> = []
    const origin = 'http://localhost:4173'
    const page = fakeWindow()
    const tracker = createLastViewTracker({
      getSavedViews: () => savedViews,
      persist(next) {
        savedViews = next
        writes.push(next)
      },
      isCurrent: win => win === page.win,
      delayMs: 50,
    })

    tracker.track(page.win, origin, true)
    page.navigate(`${origin}/?id=old`, 200)
    page.navigateInPage(`${origin}/?id=crashed`, true)
    // Simulate renderer crash where live URL becomes unusable before discardView runs.
    page.setUrl('chrome-error://chromewebdata/')
    page.destroy()

    const detached = tracker.detach(page.win)
    expect(detached).toEqual({
      changed: true,
      lastViews: { [LOCAL_VIEW_KEY]: '/?id=crashed' },
    })

    // Cancelled timer must not persist after detach.
    await Bun.sleep(80)
    expect(writes).toEqual([])
  })

  test('preserves existing saved view when a new window fails before loading its origin', () => {
    const origin = 'https://remote.example'
    const savedViews: SavedViews = { [origin]: '/?id=keep-me' }
    const page = fakeWindow('chrome-error://chromewebdata/')
    const tracker = createLastViewTracker({
      getSavedViews: () => savedViews,
      persist() {
        throw new Error('should not persist')
      },
      isCurrent: win => win === page.win,
      delayMs: 10,
    })

    tracker.track(page.win, origin, false)
    expect(tracker.detach(page.win)).toEqual({ changed: false })
  })

  test('does not persist for inactive replacement windows until promoted and flushed', async () => {
    let savedViews: SavedViews | undefined = { [LOCAL_VIEW_KEY]: '/?id=old' }
    let activeWin: TrackedWindow | undefined
    const writes: Array<SavedViews | undefined> = []
    const origin = 'http://localhost:4173'
    const previous = fakeWindow()
    const next = fakeWindow()
    activeWin = previous.win

    const tracker = createLastViewTracker({
      getSavedViews: () => savedViews,
      persist(updated) {
        savedViews = updated
        writes.push(updated)
      },
      isCurrent: win => win === activeWin,
      delayMs: 15,
    })

    tracker.track(previous.win, origin, true)
    tracker.track(next.win, origin, true)

    previous.navigate(`${origin}/?id=old`, 200)
    previous.navigateInPage(`${origin}/?id=unsaved`, true)
    // Replacement window loads while previous is still active.
    next.navigate(`${origin}/?id=unsaved`, 200)

    tracker.cancel(previous.win)
    activeWin = next.win
    const flushed = tracker.flush(next.win)
    expect(flushed).toEqual({
      changed: true,
      lastViews: { [LOCAL_VIEW_KEY]: '/?id=unsaved' },
    })
    savedViews = flushed.changed ? flushed.lastViews : savedViews

    await Bun.sleep(40)
    expect(writes).toEqual([])

    // Future navigations on the promoted window persist normally.
    next.navigateInPage(`${origin}/tasks`, true)
    await Bun.sleep(40)
    expect(writes).toEqual([{ [LOCAL_VIEW_KEY]: '/tasks' }])
  })
})
