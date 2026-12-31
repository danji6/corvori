import { useActiveSessionId } from '@/hooks/chat/session'
import { useIsAdmin } from '@/hooks/chat/tools'
import { toastError } from '@/lib/notifications'
import type { ReadingPosition } from '@/lib/viewer-pages'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type FileTarget, VIEWER_PATH, type ViewerFile } from '@cv/core/workspace/viewer'
import { useAction } from 'convex/react'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'

type FileRequest = {
  source: 'picker' | 'link'
  sessionId: Id<'sessions'>
  target: FileTarget
}

export type FileTab = FileRequest & {
  id: string
  path: string
  position: ReadingPosition
  takeInitial: () => ViewerFile | undefined
  requestId: string
}

type Host = (request: FileRequest) => void
const HostContext = createContext<React.MutableRefObject<Host | null> | null>(null)

/** Bridge message links and the sidebar without subscribing messages to tab state. */
export function FileHostProvider({ children }: { children: ReactNode }) {
  const hostRef = useRef<Host | null>(null)
  return <HostContext.Provider value={hostRef}>{children}</HostContext.Provider>
}

export function useOpenFile() {
  const hostRef = useContext(HostContext)
  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  const admin = useIsAdmin()
  if (!hostRef || !sessionId || !admin) return
  return (source: FileRequest['source'], target: FileTarget) =>
    hostRef.current?.({ sessionId, source, target })
}

export function useAuthorizeFile() {
  const picker = useAction(api.actions.workspaces.openPickerFile)
  const link = useAction(api.actions.workspaces.openLinkedFile)
  return useCallback((request: FileRequest, previous?: string) => {
    const open = request.source === 'picker' ? picker : link
    return open({ sessionId: request.sessionId, path: request.target.path, previous })
  }, [picker, link])
}

export function releaseFile(file: ViewerFile) {
  void fetch(VIEWER_PATH + file.token, { method: 'DELETE', keepalive: true })
    .catch(() => {})
}

function updateTabs(tabs: FileTab[], intent: FileRequest, file: ViewerFile, id: string) {
  const index = tabs.findIndex(tab => tab.path === file.path)
  const current = tabs[index]
  const position = !intent.target.start && !current?.target.start && current
    ? current.position
    : { pages: 1 }
  let initial: ViewerFile | undefined = file
  const tab = {
    ...intent,
    id: current?.id ?? id,
    path: file.path,
    position,
    requestId: id,
    takeInitial() {
      const result = initial
      initial = undefined
      return result
    },
  }
  const next = current
    ? tabs.map((item, i) => i === index ? tab : item)
    : [...tabs, tab]

  return { next, selected: tab.id }
}

export function useFileTabs(activate: (id: string) => void) {
  const hostRef = useContext(HostContext)
  const authorize = useAuthorizeFile()
  const [tabs, setTabs] = useState<FileTab[]>([])
  const sequence = useRef(0)

  const current = useRef(tabs)
  useEffect(() => {
    current.current = tabs
  }, [tabs])

  const cancel = useCallback(() => {
    sequence.current++
  }, [])

  const open = useCallback(async (intent: FileRequest) => {
    const request = ++sequence.current
    try {
      const file = await authorize(intent)
      if (sequence.current !== request) return releaseFile(file)
      const { next, selected } = updateTabs(current.current, intent, file,
        'file:' + request)
      setTabs(next)
      activate(selected)
    } catch (error) {
      if (sequence.current === request) toastError(error, 'Cannot open file')
    }
  }, [activate, authorize])

  useEffect(() => {
    if (!hostRef) return
    hostRef.current = open
    return () => {
      hostRef.current = null
    }
  }, [hostRef, open])
  useEffect(() => cancel, [cancel])

  function close(id: string) {
    cancel()
    setTabs(all => all.filter(tab => tab.id !== id))
  }
  return { tabs, close, cancel }
}
