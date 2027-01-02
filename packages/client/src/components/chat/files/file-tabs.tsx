import { useActiveSessionId } from '@/hooks/chat/session'
import { useIsAdmin } from '@/hooks/chat/tools'
import type { FileItem } from '@/hooks/file-previews'
import { toastError } from '@/lib/notifications'
import type { ReadingPosition } from '@/lib/viewer-pages'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type FileTarget, VIEWER_PATH, type ViewerFile } from '@cv/core/workspace/viewer'
import { useAction } from 'convex/react'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'

export type FileViewMode = 'rich' | 'source'

export type FileDraftState = {
  /** Unsaved LF-normalized buffer text. Undefined when clean. */
  content?: string
  /** Disk version that `content` was branched from. */
  baseVersion?: string
  /** Whether the loaded disk file ended with `\n`. */
  trailingNewline?: boolean
  /** Current Markdown editor view mode. */
  viewMode?: FileViewMode
  /** Word wrap preference for CodeMirror. */
  lineWrapping?: boolean
}

export type HostFileRequest = {
  source: 'picker' | 'link'
  sessionId: Id<'sessions'>
  target: FileTarget
}

export type AttachmentFileRequest = {
  source: 'attachment'
  key: string
  name: string
  sourceData: File | string
  mediaType?: string
  byteLength?: number
  downloadUrl?: string
}

export type HostFileTab = HostFileRequest & {
  id: string
  path: string
  name: string
  position: ReadingPosition
  takeInitial: () => ViewerFile | undefined
  patchDraft: (patch: Partial<FileDraftState>) => void
  requestId: string
  dirty: boolean
  draft: FileDraftState
}

export type AttachmentFileTab = AttachmentFileRequest & {
  id: string
  path: string
  position: ReadingPosition
  patchDraft: (patch: Partial<FileDraftState>) => void
  requestId: string
  dirty: false
  draft: FileDraftState
}

export type FileTab = HostFileTab | AttachmentFileTab

type FileHost = {
  openHost: (request: HostFileRequest) => void
  openAttachment: (request: AttachmentFileRequest) => void
}

const HostContext = createContext<React.MutableRefObject<FileHost | null> | null>(null)

/** Bridge message links, chat attachments, and the sidebar without subscribing messages to tab state. */
export function FileHostProvider({ children }: { children: ReactNode }) {
  const hostRef = useRef<FileHost | null>(null)
  return <HostContext.Provider value={hostRef}>{children}</HostContext.Provider>
}

export function useOpenFile() {
  const hostRef = useContext(HostContext)
  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  const admin = useIsAdmin()

  const open = useCallback(
    (source: HostFileRequest['source'], target: FileTarget) =>
      hostRef?.current?.openHost({ sessionId: sessionId!, source, target }),
    [hostRef, sessionId],
  )

  return hostRef && sessionId && admin ? open : undefined
}

/** Opens a chat text attachment inside the right-sidebar file pane for any session member. */
export function useOpenAttachment() {
  const hostRef = useContext(HostContext)
  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  if (!hostRef || !sessionId) return
  return (item: FileItem) => {
    const sourceData = item.originalFile ?? item.originalUrl ?? item.url
    const key = item.originalFile
      ? `local:${item.id}`
      : `url:${item.originalUrl ?? item.url}`
    hostRef.current?.openAttachment({
      source: 'attachment',
      key,
      name: item.file.name,
      sourceData,
      mediaType: item.file.type || undefined,
      byteLength: item.byteLength ?? item.file.size,
      downloadUrl: item.originalUrl,
    })
  }
}

export function useAuthorizeFile() {
  const picker = useAction(api.actions.workspaces.openPickerFile)
  const link = useAction(api.actions.workspaces.openLinkedFile)
  return useCallback((request: HostFileRequest, previous?: string) => {
    const open = request.source === 'picker' ? picker : link
    return open({ sessionId: request.sessionId, path: request.target.path, previous })
  }, [picker, link])
}

export function releaseFile(file: ViewerFile) {
  void fetch(VIEWER_PATH + file.token, { method: 'DELETE', keepalive: true })
    .catch(() => {})
}

function fileBasename(path: string): string {
  return path.split(/[\\/]/).at(-1) || path
}

function updateHostTabs(
  tabs: FileTab[],
  intent: HostFileRequest,
  file: ViewerFile,
  id: string,
) {
  const index = tabs.findIndex(
    (tab): tab is HostFileTab => tab.source !== 'attachment' && tab.path === file.path,
  )
  const current = index >= 0 ? (tabs[index] as HostFileTab) : undefined
  const position = !intent.target.start && !current?.target.start && current
    ? current.position
    : { pages: 1 }
  const draft: FileDraftState = current ? current.draft : {}
  const patchDraft = current?.patchDraft ?? ((patch: Partial<FileDraftState>) => {
    Object.assign(draft, patch)
  })
  let initial: ViewerFile | undefined = file
  const tab: HostFileTab = {
    ...intent,
    id: current?.id ?? id,
    path: file.path,
    name: fileBasename(file.path),
    position,
    requestId: id,
    dirty: current?.dirty ?? false,
    draft,
    patchDraft,
    takeInitial() {
      const result = initial
      initial = undefined
      return result
    },
  }
  const next = current
    ? tabs.map((item, i) => (i === index ? tab : item))
    : [...tabs, tab]

  return { next, selected: tab.id }
}

function updateAttachmentTabs(
  tabs: FileTab[],
  request: AttachmentFileRequest,
  id: string,
) {
  const index = tabs.findIndex(
    (tab): tab is AttachmentFileTab =>
      tab.source === 'attachment' && tab.key === request.key,
  )
  const current = index >= 0 ? (tabs[index] as AttachmentFileTab) : undefined
  const draft: FileDraftState = current?.draft ?? {}
  const patchDraft = current?.patchDraft ?? ((patch: Partial<FileDraftState>) => {
    Object.assign(draft, patch)
  })
  const tab: AttachmentFileTab = {
    ...request,
    id: current?.id ?? id,
    path: request.name,
    position: current?.position ?? { pages: 1 },
    requestId: id,
    dirty: false,
    draft,
    patchDraft,
  }
  const next = current
    ? tabs.map((item, i) => (i === index ? tab : item))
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

  const openHost = useCallback(async (intent: HostFileRequest) => {
    const request = ++sequence.current
    try {
      const file = await authorize(intent)
      if (sequence.current !== request) return releaseFile(file)
      const { next, selected } = updateHostTabs(
        current.current,
        intent,
        file,
        'file:' + request,
      )
      setTabs(next)
      activate(selected)
    } catch (error) {
      if (sequence.current === request) toastError(error, 'Cannot open file')
    }
  }, [activate, authorize])

  const openAttachment = useCallback((request: AttachmentFileRequest) => {
    const id = 'file:' + ++sequence.current
    const { next, selected } = updateAttachmentTabs(current.current, request, id)
    setTabs(next)
    activate(selected)
  }, [activate])

  useEffect(() => {
    if (!hostRef) return
    hostRef.current = { openHost, openAttachment }
    return () => {
      hostRef.current = null
    }
  }, [hostRef, openHost, openAttachment])
  useEffect(() => cancel, [cancel])

  const setDirty = useCallback((id: string, dirty: boolean) => {
    setTabs((all) => {
      const target = all.find((tab) => tab.id === id)
      if (!target || target.source === 'attachment' || target.dirty === dirty) {
        return all
      }
      return all.map((tab) =>
        tab.id === id && tab.source !== 'attachment' ? { ...tab, dirty } : tab
      )
    })
  }, [])

  const close = useCallback((id: string) => {
    cancel()
    setTabs((all) => all.filter((tab) => tab.id !== id))
  }, [cancel])

  const hasDirtyTabs = tabs.some((tab) => tab.dirty)

  return { tabs, close, cancel, setDirty, hasDirtyTabs }
}
