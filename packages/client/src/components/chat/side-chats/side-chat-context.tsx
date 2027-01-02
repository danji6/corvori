import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useAccountId } from '@/hooks/account-scope'
import { useRouteSessionId } from '@/hooks/chat/session'
import { createOptionalContext } from '@/hooks/context'
import { useCachedQuery } from '@/hooks/convex-cache'
import { sessionPath } from '@/lib/chat/paths'
import { toastError } from '@/lib/notifications'
import { getOpenSideChatTabs, setOpenSideChatTabs } from '@/lib/ui-settings'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { SideChatListItem } from '@cv/convex/model/session/sideChats'
import { useMutation } from 'convex/react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearch } from 'wouter'

import { SessionRenameDialog } from '../sessions/session-rename-dialog'

export const SIDE_CHAT_TAB_PREFIX = 'chat:'
export const SIDE_CHAT_URL_PARAM = 'sideChat'

export function sideChatLabel(chat: SideChatListItem) {
  return chat.title || chat.firstMessagePreview || 'Side chat'
}

export function sideChatTabId(sessionId: string) {
  return `${SIDE_CHAT_TAB_PREFIX}${sessionId}`
}

export function sideChatIdFromTab(tabId: string): string | null {
  return tabId.startsWith(SIDE_CHAT_TAB_PREFIX)
    ? tabId.slice(SIDE_CHAT_TAB_PREFIX.length)
    : null
}

export type StartSideChatArgs = {
  sourceSessionId?: Id<'sessions'>
  upToMessageId?: Id<'messages'>
  prompt?: string
}

type SideChatDialog = {
  kind: 'rename' | 'delete'
  sessionId: Id<'sessions'>
}

type SidebarHost = {
  openTab: (tabId: string) => void
  onTabClosed: (tabId: string) => void
}

export type SideChatContextValue = {
  parentSessionId: Id<'sessions'> | null
  sideChats: SideChatListItem[]
  openTabs: SideChatListItem[]
  isCreating: boolean
  startSideChat: (args?: StartSideChatArgs) => Promise<Id<'sessions'> | null>
  openSideChat: (sessionId: string) => void
  closeSideChatTab: (sessionId: string) => void
  promoteSideChat: (sessionId: Id<'sessions'>) => Promise<void>
  openSideChatDialog: (dialog: SideChatDialog) => void
  registerSidebarHost: (host: SidebarHost | null) => void
}

const [SideChatContext, useOptionalSideChats] = createOptionalContext<
  SideChatContextValue
>()

export { useOptionalSideChats }

export function useSideChats(): SideChatContextValue {
  const ctx = useOptionalSideChats()
  if (!ctx) throw new Error('useSideChats must be used within SideChatProvider')
  return ctx
}

const EMPTY_SIDE_CHATS: SideChatListItem[] = []

export function SideChatProvider({ children }: { children: ReactNode }) {
  const userId = useAccountId()
  const routeSessionId = useRouteSessionId() as Id<'sessions'> | null
  const [, navigate] = useLocation()
  const search = useSearch()
  const urlSideChatId = useMemo(
    () => new URLSearchParams(search).get(SIDE_CHAT_URL_PARAM),
    [search],
  )

  const routeSession = useCachedQuery(
    api.sessions.get,
    routeSessionId ? { sessionId: routeSessionId } : 'skip',
  )
  const rawSideChats = useCachedQuery(
    api.sessions.listSideChats,
    routeSessionId ? { sessionId: routeSessionId } : 'skip',
  )
  const sideChats = rawSideChats ?? EMPTY_SIDE_CHATS

  const createMutation = useMutation(api.sessions.createSideChat)
  const promoteMutation = useMutation(api.sessions.promoteSideChat)
  const removeMutation = useMutation(api.sessions.remove)

  const hostRef = useRef<SidebarHost | null>(null)
  const pendingOpenRef = useRef<string | null>(null)
  const creatingRef = useRef(false)
  const [isCreating, setIsCreating] = useState(false)

  // Redirect direct URLs / notifications targeting a side chat to its parent + sideChat param.
  useEffect(() => {
    const parentId = routeSession?.sideChat?.parentSessionId
    if (!routeSession || !parentId) return
    const params = new URLSearchParams({
      id: parentId,
      [SIDE_CHAT_URL_PARAM]: routeSession._id,
    })
    navigate(`/?${params}`, { replace: true })
  }, [routeSession, navigate])

  const [tabState, setTabState] = useState<{
    parentId: string | null
    ids: string[]
  }>(() => ({
    parentId: routeSessionId,
    ids: routeSessionId ? getOpenSideChatTabs(userId, routeSessionId) : [],
  }))

  if (tabState.parentId !== routeSessionId) {
    const initial = routeSessionId ? getOpenSideChatTabs(userId, routeSessionId) : []
    setTabState({
      parentId: routeSessionId,
      ids: urlSideChatId && !initial.includes(urlSideChatId)
        ? [...initial, urlSideChatId]
        : initial,
    })
  } else if (urlSideChatId && !tabState.ids.includes(urlSideChatId)) {
    setTabState({
      parentId: routeSessionId,
      ids: [...tabState.ids, urlSideChatId],
    })
  }

  const updateOpenIds = useCallback(
    (updater: (current: string[]) => string[]) => {
      if (!routeSessionId) return
      setTabState((current) => {
        const base = current.parentId === routeSessionId ? current.ids : []
        const next = updater(base)
        setOpenSideChatTabs(userId, routeSessionId, next)
        return { parentId: routeSessionId, ids: next }
      })
    },
    [routeSessionId, userId],
  )

  // Keep persisted localStorage list tidy once live side chats load (openTabs already filters).
  const loadedSideChats = rawSideChats !== undefined
  const openTabs = useMemo(() => {
    const byId = new Map(sideChats.map((item) => [String(item._id), item]))
    return tabState.ids
      .map((id) => byId.get(id))
      .filter((item): item is SideChatListItem => item !== undefined)
  }, [sideChats, tabState.ids])

  useEffect(() => {
    if (!loadedSideChats || !routeSessionId) return
    const valid = new Set(sideChats.map((item) => String(item._id)))
    const pruned = tabState.ids.filter((id) => valid.has(id))
    if (pruned.length !== tabState.ids.length) {
      setOpenSideChatTabs(userId, routeSessionId, pruned)
    }
  }, [loadedSideChats, routeSessionId, sideChats, tabState.ids, userId])

  const openSideChat = useCallback(
    (sessionId: string) => {
      updateOpenIds((ids) => (ids.includes(sessionId) ? ids : [...ids, sessionId]))
      const tabId = sideChatTabId(sessionId)
      if (hostRef.current) {
        hostRef.current.openTab(tabId)
      } else {
        pendingOpenRef.current = tabId
      }
    },
    [updateOpenIds],
  )

  const registerSidebarHost = useCallback((host: SidebarHost | null) => {
    hostRef.current = host
    if (host && pendingOpenRef.current) {
      const target = pendingOpenRef.current
      pendingOpenRef.current = null
      host.openTab(target)
    }
  }, [])

  // Handle `?sideChat=<id>` URL handoff (e.g. from notification clicks).
  useEffect(() => {
    if (!routeSessionId || !urlSideChatId) return
    setOpenSideChatTabs(
      userId,
      routeSessionId,
      tabState.ids.includes(urlSideChatId)
        ? tabState.ids
        : [...tabState.ids, urlSideChatId],
    )
    const tabId = sideChatTabId(urlSideChatId)
    if (hostRef.current) {
      hostRef.current.openTab(tabId)
    } else {
      pendingOpenRef.current = tabId
    }
    const params = new URLSearchParams(search)
    params.delete(SIDE_CHAT_URL_PARAM)
    const query = params.toString()
    navigate(query ? `/?${query}` : '/', { replace: true })
  }, [routeSessionId, urlSideChatId, search, userId, tabState.ids, navigate])

  const closeSideChatTab = useCallback(
    (sessionId: string) => {
      updateOpenIds((ids) => ids.filter((id) => id !== sessionId))
      hostRef.current?.onTabClosed(sideChatTabId(sessionId))
    },
    [updateOpenIds],
  )

  const startSideChat = useCallback(
    async (args: StartSideChatArgs = {}): Promise<Id<'sessions'> | null> => {
      const sourceSessionId = args.sourceSessionId ?? routeSessionId
      if (!sourceSessionId || creatingRef.current) return null
      creatingRef.current = true
      setIsCreating(true)
      try {
        const result = await createMutation({
          sessionId: sourceSessionId,
          ...(args.upToMessageId && { upToMessageId: args.upToMessageId }),
          ...(args.prompt?.trim() && { prompt: args.prompt.trim() }),
        })
        openSideChat(result.sessionId)
        return result.sessionId
      } catch (err) {
        toastError(err, 'Could not start side chat')
        return null
      } finally {
        creatingRef.current = false
        setIsCreating(false)
      }
    },
    [routeSessionId, createMutation, openSideChat],
  )

  const promoteSideChat = useCallback(
    async (sessionId: Id<'sessions'>) => {
      try {
        await promoteMutation({ sessionId })
        closeSideChatTab(sessionId)
        navigate(sessionPath(sessionId))
      } catch (err) {
        toastError(err, 'Could not promote side chat')
      }
    },
    [promoteMutation, closeSideChatTab, navigate],
  )

  const [dialog, setDialog] = useState<SideChatDialog>()
  const target = dialog && sideChats.find(chat => chat._id === dialog.sessionId)
  if (dialog && !target) setDialog(undefined)

  async function confirmDelete() {
    if (!target) return
    const sessionId = target._id
    try {
      await removeMutation({ sessionId })
      closeSideChatTab(sessionId)
    } catch (err) {
      toastError(err, 'Could not delete side chat')
    }
  }

  const value = useMemo<SideChatContextValue>(
    () => ({
      parentSessionId: routeSessionId,
      sideChats,
      openTabs,
      isCreating,
      startSideChat,
      openSideChat,
      closeSideChatTab,
      promoteSideChat,
      openSideChatDialog: setDialog,
      registerSidebarHost,
    }),
    [
      routeSessionId,
      sideChats,
      openTabs,
      isCreating,
      startSideChat,
      openSideChat,
      closeSideChatTab,
      promoteSideChat,
      registerSidebarHost,
    ],
  )

  return (
    <SideChatContext value={value}>
      {children}
      {dialog?.kind === 'rename' && target && (
        <SessionRenameDialog
          key={target._id}
          sessionId={target._id}
          initialValue={target.title ?? target.firstMessagePreview}
          onClose={() => setDialog(undefined)}
        />
      )}
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={open => {
          if (!open) setDialog(undefined)
        }}
        title='Delete side chat?'
        description={
          <>
            This permanently deletes “{target && sideChatLabel(target)}” and its messages.
            Your main session will not be affected.
          </>
        }
        confirmText='Delete'
        variant='destructive'
        onConfirm={confirmDelete}
      />
    </SideChatContext>
  )
}
