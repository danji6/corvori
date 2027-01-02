import { extractErrorMessage } from '@/lib/errors'
import { readSse } from '@/lib/sse'
import { VIEWER_LEASE_MS, VIEWER_PATH, type ViewerFile } from '@cv/core/workspace/viewer'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { type HostFileTab, releaseFile, useAuthorizeFile } from './file-tabs'

type PreviewState = {
  file?: ViewerFile
  error?: string
  offline?: boolean
  missing?: boolean
}

type PreviewOptions = {
  tab: HostFileTab
  authorize: ReturnType<typeof useAuthorizeFile>
  publish: (state: PreviewState) => void
}

async function observe(
  file: ViewerFile,
  signal: AbortSignal,
  notify: (event: string) => void,
) {
  const response = await fetch(VIEWER_PATH + file.token + '/watch', { signal })
  if (response.status === 404) return notify('revoked')
  if (response.status !== 200 || !response.body) throw new Error('Watch failed')
  for await (const { event } of readSse(response.body)) {
    if (signal.aborted) return
    if (event === 'unavailable') throw new Error('Watch failed')
    notify(event)
  }
  if (!signal.aborted) notify('revoked')
}

/** Own a short-lived lease while visible, pausing watchers in background tabs without unmounting editors. */
function startPreview({ tab, authorize, publish }: PreviewOptions) {
  let current: ViewerFile | undefined
  let revision = 0
  let checking = false
  let paused = document.hidden
  let controller: AbortController | undefined
  let reconnect: ReturnType<typeof setTimeout>
  let timer: ReturnType<typeof setInterval> | undefined

  function release() {
    revision++
    checking = false
    controller?.abort()
    clearTimeout(reconnect)
    if (current) releaseFile(current)
    current = undefined
  }

  function watch(file: ViewerFile) {
    if (paused) return
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller

    void observe(file, signal, (event) => {
      if (signal.aborted || paused) return
      if (event === 'missing') {
        revision++
        checking = false
        publish({ file: current, missing: true, error: 'File no longer exists.' })
        return
      }
      // Replacing a grant also ends its previous watch.
      if (event === 'revoked' && checking) return
      // Reconcile edits between the initial read and watcher readiness.
      if (event === 'ready' || event === 'change' || event === 'revoked') check()
    }).catch(() => {
      if (signal.aborted || paused) return
      publish({ file, offline: true })
      reconnect = setTimeout(() => watch(file), 5000)
    })
  }

  function show(file: ViewerFile) {
    const changedToken = current?.token !== file.token
    if (changedToken) {
      release()
      current = file
      watch(file)
    } else {
      current = file
    }
    publish({ file: current })
  }

  function check() {
    if (paused) return
    checking = true
    const request = ++revision

    void authorize(tab, current?.token).then((file) => {
      if (request !== revision) {
        if (current?.token !== file.token) releaseFile(file)
        return
      }
      checking = false
      show(file)
    }).catch((error) => {
      if (request !== revision) return
      release()
      publish({ error: extractErrorMessage(error) })
    })
  }

  function startTimer() {
    clearInterval(timer)
    timer = setInterval(check, VIEWER_LEASE_MS / 2)
  }

  function handleVisibility() {
    if (document.hidden) {
      paused = true
      clearInterval(timer)
      release()
      return
    }
    paused = false
    startTimer()
    check()
  }

  const initial = tab.takeInitial()
  if (initial) {
    if (paused) {
      current = initial
      publish({ file: initial })
    } else {
      show(initial)
    }
  } else if (!paused) {
    check()
  }

  if (!paused) startTimer()
  window.addEventListener('focus', check)
  document.addEventListener('visibilitychange', handleVisibility)

  return {
    refresh() {
      paused = false
      release()
      check()
    },
    async reauthorize(): Promise<ViewerFile> {
      const request = ++revision
      checking = true
      const file = await authorize(tab, current?.token)
      if (request === revision) {
        checking = false
        show(file)
      } else if (current?.token !== file.token) {
        releaseFile(file)
      }
      return file
    },
    markSaved(version: string, size: number) {
      if (!current) return
      current = { ...current, version, size }
      publish({ file: current })
    },
    stop() {
      release()
      clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', handleVisibility)
    },
  }
}

export function usePreview(tab: HostFileTab) {
  const authorize = useAuthorizeFile()
  const [state, publish] = useState<PreviewState>({})
  const tabRef = useRef(tab)
  useLayoutEffect(() => {
    tabRef.current = tab
  })

  const controls = useRef<{
    refresh: () => void
    reauthorize: () => Promise<ViewerFile>
    markSaved: (version: string, size: number) => void
  }>({
    refresh: () => {},
    reauthorize: () => Promise.reject(new Error('File viewer is not ready.')),
    markSaved: () => {},
  })

  // Keep the session stable across :line target updates to the same tab id.
  useEffect(() => {
    const preview = startPreview({
      tab: tabRef.current,
      authorize,
      publish,
    })
    controls.current = {
      refresh: preview.refresh,
      reauthorize: preview.reauthorize,
      markSaved: preview.markSaved,
    }
    return preview.stop
  }, [authorize, tab.id, tab.path])

  const refresh = useCallback(() => controls.current.refresh(), [])
  const reauthorize = useCallback(() => controls.current.reauthorize(), [])
  const markSaved = useCallback(
    (version: string, size: number) => controls.current.markSaved(version, size),
    [],
  )

  return { ...state, refresh, reauthorize, markSaved }
}
