import { extractErrorMessage } from '@/lib/errors'
import { readSse } from '@/lib/sse'
import { VIEWER_LEASE_MS, VIEWER_PATH, type ViewerFile } from '@cv/core/workspace/viewer'
import { useCallback, useEffect, useRef, useState } from 'react'

import { type FileTab, releaseFile, useAuthorizeFile } from './file-tabs'

type PreviewState = { file?: ViewerFile; error?: string; offline?: boolean }
type PreviewOptions = {
  tab: FileTab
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

/** Own a short-lived grant only while this panel is visible. */
function startPreview({ tab, authorize, publish }: PreviewOptions) {
  let current: ViewerFile | undefined
  let revision = 0
  let checking = false
  let controller: AbortController | undefined
  let reconnect: ReturnType<typeof setTimeout>

  function release() {
    revision++
    checking = false
    controller?.abort()
    clearTimeout(reconnect)
    if (current) releaseFile(current)
    current = undefined
  }

  function watch(file: ViewerFile) {
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    void observe(file, signal, event => {
      if (signal.aborted) return
      if (event === 'missing') {
        revision++
        checking = false
        publish({ error: 'File no longer exists.' })
        return
      }
      // Replacing a grant also ends its previous watch.
      if (event === 'revoked' && checking) return
      // Reconcile edits between the initial read and watcher readiness.
      if (event === 'ready' || event === 'change' || event === 'revoked') check()
    }).catch(() => {
      if (signal.aborted) return
      publish({ file, offline: true })
      reconnect = setTimeout(() => watch(file), 5000)
    })
  }

  function show(file: ViewerFile) {
    if (current?.token !== file.token) {
      release()
      current = file
      watch(file)
    }
    publish({ file: current })
  }

  function check() {
    checking = true
    const request = ++revision
    void authorize(tab, current?.token).then(file => {
      if (request !== revision) {
        if (current?.token !== file.token) releaseFile(file)
        return
      }
      checking = false
      show(file)
    }).catch(error => {
      if (request !== revision) return
      release()
      publish({ error: extractErrorMessage(error) })
    })
  }

  const initial = tab.takeInitial()
  if (initial) show(initial)
  else check()
  window.addEventListener('focus', check)
  const timer = setInterval(check, VIEWER_LEASE_MS / 2)
  return {
    refresh() {
      release()
      check()
    },
    stop() {
      release()
      clearInterval(timer)
      window.removeEventListener('focus', check)
    },
  }
}

export function usePreview(tab: FileTab) {
  const authorize = useAuthorizeFile()
  const [state, publish] = useState<PreviewState>({})
  const reload = useRef<() => void>(() => {})
  const refresh = useCallback(() => reload.current(), [])

  useEffect(() => {
    const preview = startPreview({ tab, authorize, publish })
    reload.current = preview.refresh
    return preview.stop
  }, [authorize, tab])

  return { ...state, refresh }
}
