import { useCachedQuery } from '@/hooks/convex-cache'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { FolderView } from '@cv/convex/model/session/types'
import { useAction } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useUserProfile } from './profile'
import { useSettings, useSettingsUpdate } from './settings'
import { useIsAdmin, useIsWorkspaceAdmin } from './tools'

const MAX_RECENT_WORKSPACES = 8
const FILE_INDEX_RESCAN_COOLDOWN_MS = 2_000

export function useRecentWorkspaces() {
  const settings = useSettings()
  const updateSettings = useSettingsUpdate()
  const recent = useMemo(
    () => settings?.recentWorkspaces ?? [],
    [settings?.recentWorkspaces],
  )

  const remember = useCallback(
    (root: string) => {
      const next = [root, ...recent.filter((item) => item !== root)].slice(
        0,
        MAX_RECENT_WORKSPACES,
      )
      void updateSettings({ patch: { recentWorkspaces: next } })
    },
    [recent, updateSettings],
  )

  const clear = useCallback(() => {
    void updateSettings({ patch: { recentWorkspaces: [] } })
  }, [updateSettings])

  return { recent, remember, clear }
}

export type WorkspaceFileIndex = {
  files: string[]
  ensureLoaded: () => void
  refresh: () => void
  enabled: boolean
}

/**
 * Lazily loads a flat file index for `@`-mention autocomplete. The index
 * is fetched on first {@link WorkspaceFileIndex.ensureLoaded} call and can
 * be refreshed in the background while the previous file list remains usable.
 */
function useLazyFileIndex(
  key: string | null,
  enabled: boolean,
  load: (key: string) => Promise<{ files: string[]; truncated: boolean }>,
): WorkspaceFileIndex {
  const [files, setFiles] = useState<string[]>([])
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const initialized = useRef(false)
  const loadingFor = useRef<string | null>(null)
  const requestId = useRef(0)
  const lastRefreshAt = useRef(0)

  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true
      return
    }
    setFiles([])
    setLoadedFor(null)
  }, [key])

  const loadIndex = useCallback(
    (force: boolean) => {
      if (!enabled || !key || loadingFor.current === key) return
      if (!force && loadedFor === key) return

      const now = Date.now()
      if (
        force
        && loadedFor === key
        && now - lastRefreshAt.current < FILE_INDEX_RESCAN_COOLDOWN_MS
      ) {
        return
      }

      if (force) lastRefreshAt.current = now
      loadingFor.current = key
      const currentRequestId = ++requestId.current
      const currentKey = key

      load(currentKey)
        .then((result) => {
          if (requestId.current !== currentRequestId) return
          setFiles(result.files)
          setLoadedFor(currentKey)
          lastRefreshAt.current = Date.now()
        })
        .catch((err) => {
          if (requestId.current !== currentRequestId) return
          toastError(err)
        })
        .finally(() => {
          if (requestId.current === currentRequestId) loadingFor.current = null
        })
    },
    [enabled, key, loadedFor, load],
  )

  const ensureLoaded = useCallback(() => {
    loadIndex(false)
  }, [loadIndex])

  const refresh = useCallback(() => {
    loadIndex(true)
  }, [loadIndex])

  return {
    files: loadedFor === key ? files : [],
    ensureLoaded,
    refresh,
    enabled: enabled && Boolean(key),
  }
}

/** File index for an active session. */
export function useWorkspaceFileIndex(
  sessionId: Id<'sessions'> | undefined,
  enabled: boolean,
): WorkspaceFileIndex {
  const session = useCachedQuery(
    api.sessions.get,
    sessionId ? { sessionId } : 'skip',
  )
  const isAdmin = useIsAdmin()
  const profile = useUserProfile()
  const listFiles = useAction(api.actions.workspaces.listFiles)

  const load = useCallback(
    () => listFiles({ sessionId: sessionId! }),
    [listFiles, sessionId],
  )

  return useLazyFileIndex(
    sessionId
      ? `${sessionId}:${session?.workspace?.workspaceId ?? ''}:${
        session?.workspace?.revision ?? 0
      }:${session?.activeAgentId ?? ''}`
      : null,
    enabled && isAdmin && !!profile && session?.ownerId === profile._id,
    load,
  )
}

/** File index that works without an active session. */
export function useWorkspaceFileIndexByRoot(
  root: string | null,
): WorkspaceFileIndex {
  const isAdmin = useIsWorkspaceAdmin()
  const listFilesByRoot = useAction(api.actions.workspaces.listFilesByRoot)
  const load = useCallback(
    (value: string) => listFilesByRoot({ root: value }),
    [listFilesByRoot],
  )
  return useLazyFileIndex(root, isAdmin, load)
}

export function useWorkspaceFileIndexByFolder(
  folder: FolderView | undefined,
): WorkspaceFileIndex {
  const isAdmin = useIsWorkspaceAdmin()
  const listFiles = useAction(api.actions.workspaces.listFilesByRoot)

  const load = useCallback(async () => {
    const sources = folder?.workspace?.sources ?? []
    const lists = await Promise.all(
      sources.map((source) => listFiles({ root: source.path })),
    )
    const files = new Map<string, string>()
    for (const [index, list] of lists.entries()) {
      for (const file of list.files) {
        const absolute = `${sources[index]!.path.replace(/\/$/, '')}/${file}`
        if (!files.has(absolute)) {
          files.set(absolute, index === 0 ? file : absolute)
        }
      }
    }
    return {
      files: [...files.values()].slice(0, 10000),
      truncated: files.size > 10000 || lists.some((list) => list.truncated),
    }
  }, [folder, listFiles])

  return useLazyFileIndex(
    folder?.workspace
      ? `${folder.workspace.workspaceId}:${folder.workspace.revision}`
      : null,
    isAdmin && Boolean(folder?.workspace),
    load,
  )
}
