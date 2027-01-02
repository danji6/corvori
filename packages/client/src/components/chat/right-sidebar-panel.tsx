import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { SettingsAlert } from '@/components/ui/settings-alert'
import { Sidebar, useSidebar } from '@/components/ui/sidebar'
import type { SidebarResize } from '@/components/ui/sidebar-resize'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useIsAdmin } from '@/hooks/chat/tools'
import { useWorkspaceFileIndex } from '@/hooks/chat/workspace'
import { useIsDarkMode } from '@/hooks/theme'
import { lazyWithPrefetch } from '@/lib/lazy'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type BrowserColorScheme, browserUrl } from '@cv/core/browser'
import type { FileTarget } from '@cv/core/workspace/viewer'
import { type ReactNode, Suspense, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { BrowserPanel, type Grant, useBrowser } from './browser/browser-panel'
import { sidebarPanelId, sidebarTabId, visibleBrowserTabs } from './browser/browser-tabs'
import { useFileTabs, useOpenFile } from './files/file-tabs'
import { RightSidebarNewTab } from './right-sidebar-new-tab'
import { RightSidebarTabBar } from './right-sidebar-tab-bar'
import { nextTabAfterBrowserClose, nextTabAfterSideChatClose, resolveRightSidebarTab, type RightSidebarSelectionIntent } from './right-sidebar-tabs'
import { sideChatIdFromTab, sideChatTabId, useOptionalSideChats } from './side-chats/side-chat-context'
import { SideChatPane } from './side-chats/side-chat-pane'

const FilePanel = lazyWithPrefetch(() =>
  import('./files/file-panel').then(mod => ({ default: mod.FilePanel }))
)

const emptyIds: readonly string[] = []
const emptySideChats: never[] = []
const emptyBrowserTabs: never[] = []

type RightSidebarPanelProps = {
  collapsed?: ReactNode
  session: ReactNode
  canStartSideChat?: boolean
  grant?: Grant
  resize: SidebarResize
}

export function RightSidebarPanel({
  collapsed,
  session,
  canStartSideChat = false,
  grant,
  resize,
}: RightSidebarPanelProps) {
  const { isExpanded, open, reveal } = useSidebar()
  const sideChats = useOptionalSideChats()
  const sideChatTabs = sideChats?.openTabs ?? emptySideChats
  const closeSideChatTab = sideChats?.closeSideChatTab
  const registerSidebarHost = sideChats?.registerSidebarHost
  const { state, epoch, image, clearFrame, send } = useBrowser(grant)
  const [intent, setIntent] = useState<RightSidebarSelectionIntent>()
  const [closing, setClosing] = useState<{ epoch: number; ids: string[] }>()
  const [pendingCloseFileId, setPendingCloseFileId] = useState<string | null>(null)
  const idPrefix = useId()

  const browserControl = grant?.access === 'control'
  const connected = Boolean(grant && state)
  const serverSelected = connected ? state?.selected : undefined
  const tabs = state?.tabs ?? emptyBrowserTabs
  const closingIds = closing?.epoch === epoch ? closing.ids : emptyIds

  const visibleTabs = useMemo(
    () => visibleBrowserTabs(connected, tabs, closingIds),
    [connected, tabs, closingIds],
  )
  const sideChatIds = useMemo(
    () => sideChatTabs.map((chat) => String(chat._id)),
    [sideChatTabs],
  )
  const canView = useIsAdmin()
  const sessionId = useActiveSessionId() as Id<'sessions'> | null
  const openFile = useOpenFile()

  const fileIndex = useWorkspaceFileIndex(
    openFile ? (sessionId ?? undefined) : undefined,
    Boolean(openFile),
  )
  const openWorkspaceFile = useMemo(
    () =>
      openFile
        ? (target: FileTarget) => openFile('link', target)
        : undefined,
    [openFile],
  )

  const activate = useCallback((id: string) => {
    reveal()
    setIntent({ base: serverSelected, target: id })
    if (serverSelected) send({ action: 'select', tabId: undefined })
  }, [reveal, send, serverSelected])

  const files = useFileTabs(activate)
  const cancelOpen = files.cancel

  const visibleFiles = useMemo(
    () =>
      canView
        ? files.tabs
        : files.tabs.filter((tab) => tab.source === 'attachment'),
    [canView, files.tabs],
  )
  const fileIds = useMemo(
    () => visibleFiles.map((tab) => tab.id),
    [visibleFiles],
  )

  const canOpenNewTab = canView
    || canStartSideChat
    || (connected && browserControl)
  const showTabBar = canView
    || canStartSideChat
    || connected
    || sideChatTabs.length > 0
    || visibleFiles.length > 0

  const selected = resolveRightSidebarTab({
    connected,
    serverSelected,
    browserTabs: visibleTabs,
    sideChatIds,
    fileIds,
    intent,
    canOpenNewTab,
  })

  const activeFile = visibleFiles.find((tab) => tab.id === selected)
  const pendingCloseFile = pendingCloseFileId
    ? visibleFiles.find((tab) => tab.id === pendingCloseFileId)
    : undefined
  const draft = canOpenNewTab && selected === 'new'
  const activeSideChatId = sideChatIdFromTab(selected)
  const activeBrowserTab = connected
    ? visibleTabs.find((tab) => tab.id === selected)
    : undefined
  const colorScheme: BrowserColorScheme = useIsDarkMode() ? 'dark' : 'light'

  const latestRef = useRef({
    selected,
    serverSelected,
    connected,
    sideChatIds,
    fileIds,
    visibleTabs,
    canOpenNewTab,
  })
  useLayoutEffect(() => {
    latestRef.current = {
      selected,
      serverSelected,
      connected,
      sideChatIds,
      fileIds,
      visibleTabs,
      canOpenNewTab,
    }
  })

  const syncColorScheme = useEffectEvent((scheme: BrowserColorScheme) => {
    send({ action: 'colorScheme', colorScheme: scheme })
  })

  useLayoutEffect(() => {
    if (connected) send({ action: 'visibility', visible: isExpanded })
  }, [connected, send, isExpanded])

  useEffect(() => {
    if (connected && browserControl) syncColorScheme(colorScheme)
  }, [connected, browserControl, colorScheme])

  const select = useCallback((value: string) => {
    const {
      selected: currentSelected,
      serverSelected: currentServerSelected,
      connected: isConnected,
    } = latestRef.current

    cancelOpen()
    const isSideChat = sideChatIdFromTab(value) !== null
    const isNonBrowser = value === 'session' || value === 'new' || isSideChat
      || value.startsWith('file:')
    const wake = !isNonBrowser && state?.sleeping
    if (value === currentSelected && !wake) return

    if (isNonBrowser) {
      setIntent({ base: currentServerSelected, target: value })
      if (isConnected && currentServerSelected !== undefined) {
        send({ action: 'select', tabId: undefined })
      }
      return
    }

    setIntent(currentServerSelected === value
      ? undefined
      : { base: currentServerSelected, target: value })
    send({ action: 'select', tabId: value })
  }, [send, state?.sleeping, cancelOpen])

  const handleCloseSideChat = useCallback((sessionId: string) => {
    const {
      selected: currentSelected,
      serverSelected: currentServerSelected,
      sideChatIds: currentSideChatIds,
      visibleTabs: currentBrowserTabs,
      canOpenNewTab: allowNew,
    } = latestRef.current
    const tabId = sideChatTabId(sessionId)

    if (currentSelected === tabId) {
      const next = nextTabAfterSideChatClose(
        currentSideChatIds,
        currentBrowserTabs,
        sessionId,
        allowNew,
        latestRef.current.fileIds,
      )
      setIntent({ base: currentServerSelected, target: next })
      if (
        next !== 'session'
        && next !== 'new'
        && !next.startsWith('file:')
        && sideChatIdFromTab(next) === null
      ) send({ action: 'select', tabId: next })
    }

    closeSideChatTab?.(sessionId)
  }, [closeSideChatTab, send])

  const handleCloseBrowserTab = useCallback((tabId: string) => {
    const {
      selected: currentSelected,
      serverSelected: currentServerSelected,
      sideChatIds: currentSideChatIds,
      visibleTabs: currentBrowserTabs,
      canOpenNewTab: allowNew,
    } = latestRef.current

    setClosing((current) => {
      const base = current?.epoch === epoch ? current.ids : []
      const live = base.filter((id) => tabs.some((tab) => tab.id === id))
      return { epoch, ids: live.includes(tabId) ? live : [...live, tabId] }
    })

    if (tabId === currentSelected) {
      const target = nextTabAfterBrowserClose(
        currentBrowserTabs,
        currentSideChatIds,
        tabId,
        allowNew,
        latestRef.current.fileIds,
      )
      if (target) setIntent({ base: currentServerSelected, target })
    }

    send({ action: 'close', tabId })
  }, [epoch, tabs, send])

  // Register imperative bridge so /btw, Branch menu, and message chips can open side chats.
  useEffect(() => {
    if (!registerSidebarHost) return

    registerSidebarHost({
      openTab: (tabId) => {
        reveal()
        select(tabId)
      },
      onTabClosed: (tabId) => {
        const {
          selected: currentSelected,
          serverSelected: currentServerSelected,
          sideChatIds: currentSideChatIds,
          visibleTabs: currentBrowserTabs,
          canOpenNewTab: allowNew,
        } = latestRef.current
        if (currentSelected !== tabId) return
        const closedSessionId = sideChatIdFromTab(tabId)
        const next = closedSessionId
          ? nextTabAfterSideChatClose(
            currentSideChatIds,
            currentBrowserTabs,
            closedSessionId,
            allowNew,
            latestRef.current.fileIds,
          )
          : 'session'
        setIntent({ base: currentServerSelected, target: next })
      },
    })

    return () => registerSidebarHost(null)
  }, [registerSidebarHost, reveal, select])

  useEffect(() => {
    if (!browserControl || !connected) return

    function click(event: MouseEvent) {
      if (
        event.defaultPrevented
        || event.button !== 0
        || event.ctrlKey
        || event.metaKey
        || event.shiftKey
        || event.altKey
        || !(event.target instanceof Element)
      ) return

      const link = event.target.closest<HTMLAnchorElement>(
        '[data-slot="message-row"] a[href]:not([download])',
      )
      if (!link || link.closest('[data-attachment-name]')) return
      const url = browserUrl(link.getAttribute('href') ?? '')
      if (!url || url.href.length > 4096) return

      event.preventDefault()
      event.stopPropagation()
      open()
      send({ action: 'open', url: url.href })
    }

    document.addEventListener('click', click, true)
    return () => document.removeEventListener('click', click, true)
  }, [browserControl, open, connected, send])

  useEffect(() => {
    if (!files.hasDirtyTabs) return
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [files.hasDirtyTabs])

  function closeFileNow(id: string) {
    if (selected === id) {
      const index = fileIds.indexOf(id)
      select(fileIds[index - 1] ?? fileIds[index + 1] ?? 'session')
    }
    files.close(id)
  }

  function closeFile(id: string) {
    const target = visibleFiles.find((tab) => tab.id === id)
    if (target?.dirty) {
      setPendingCloseFileId(id)
      return
    }
    closeFileNow(id)
  }

  const content = <Sidebar.Content>{session}</Sidebar.Content>

  return (
    <Sidebar.Panel
      className='[--sidebar-floating-top:var(--bar-height,4.5rem)]'
      resize={!showTabBar || selected === 'session' ? undefined : resize}
    >
      {collapsed && <Sidebar.Collapsed>{collapsed}</Sidebar.Collapsed>}
      <Sidebar.Expanded>
        {showTabBar
          ? (
            <div className='flex min-h-0 flex-1 flex-col'>
              <RightSidebarTabBar
                idPrefix={idPrefix}
                sideChats={sideChatTabs}
                files={visibleFiles}
                onCloseFile={closeFile}
                browserTabs={visibleTabs}
                selected={selected}
                draft={draft}
                browserControl={connected && browserControl}
                canOpenNewTab={canOpenNewTab}
                isOpen={isExpanded}
                onSelect={select}
                onCloseSideChat={handleCloseSideChat}
                onCloseBrowserTab={handleCloseBrowserTab}
                onReorderBrowserTabs={(tabId, index) =>
                  send({ action: 'reorder', tabId, index })}
                onNewTab={() => select('new')}
              />
              {connected && state?.error && (
                <SettingsAlert
                  inline
                  variant='error'
                  dismissible={false}
                  className='mx-3 mt-2 bg-transparent'
                  contentClassName='rounded-xl'
                >
                  <p role='alert'>{state.error}</p>
                </SettingsAlert>
              )}
              {selected === 'session' && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, 'session')}
                  aria-labelledby={sidebarTabId(idPrefix, 'session')}
                  className='flex min-h-0 flex-1 flex-col'
                >
                  {content}
                </div>
              )}
              {draft && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, 'new')}
                  aria-labelledby={sidebarTabId(idPrefix, 'new')}
                  className='flex min-h-0 flex-1 flex-col'
                >
                  <RightSidebarNewTab
                    canStartSideChat={canStartSideChat}
                    browserControl={connected && browserControl}
                    sendBrowser={connected ? send : undefined}
                    fileIndex={fileIndex}
                    onOpenFile={openWorkspaceFile}
                  />
                </div>
              )}
              {activeFile && isExpanded && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, selected)}
                  aria-labelledby={sidebarTabId(idPrefix, selected)}
                  className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
                >
                  <Suspense fallback={null}>
                    <FilePanel
                      key={activeFile.id}
                      tab={activeFile}
                      onDirtyChange={files.setDirty}
                    />
                  </Suspense>
                </div>
              )}
              {activeSideChatId && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, selected)}
                  aria-labelledby={sidebarTabId(idPrefix, selected)}
                  className='flex min-h-0 flex-1 flex-col overflow-hidden'
                >
                  <SideChatPane
                    key={activeSideChatId}
                    sessionId={activeSideChatId as Id<'sessions'>}
                  />
                </div>
              )}
              {activeBrowserTab && grant && state && isExpanded && (
                <div
                  role='tabpanel'
                  id={sidebarPanelId(idPrefix, activeBrowserTab.id)}
                  aria-labelledby={sidebarTabId(idPrefix, activeBrowserTab.id)}
                  className='flex min-h-0 flex-1 flex-col'
                >
                  <BrowserPanel
                    state={state}
                    tab={activeBrowserTab}
                    grant={grant}
                    send={send}
                    image={image}
                    clearFrame={clearFrame}
                    fileIndex={fileIndex}
                    onOpenFile={openWorkspaceFile}
                  />
                </div>
              )}
              <ConfirmDialog
                open={pendingCloseFile !== undefined}
                onOpenChange={(isOpen) => !isOpen && setPendingCloseFileId(null)}
                variant='destructive'
                title='Discard unsaved changes?'
                description={pendingCloseFile
                  ? `You have unsaved changes in ${pendingCloseFile.name} that will be lost.`
                  : undefined}
                confirmText='Discard'
                cancelText='Keep editing'
                onConfirm={() => {
                  if (pendingCloseFile) closeFileNow(pendingCloseFile.id)
                  setPendingCloseFileId(null)
                }}
              />
            </div>
          )
          : content}
      </Sidebar.Expanded>
    </Sidebar.Panel>
  )
}
