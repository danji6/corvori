import { directoryBrowseError, fileOperationError } from '@/lib/chat/directory-browse-error'
import { api } from '@cv/convex/_generated/api'
import { type FileBrowserEntry, type FileBrowserListing, type FilePickerMode, looksLikePath, normalizeExtensions, splitPathForCompletion } from '@cv/core/fs/browser'
import { useAction } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const COMPLETION_DEBOUNCE_MS = 120
const MAX_COMPLETION_CACHE = 32

type UseFileBrowserOptions = {
  mode: FilePickerMode
  extensions?: readonly string[]
}

/** Manages server-side directory/file browsing, history, and CRUD mutations. */
export function useFileBrowser({ mode, extensions }: UseFileBrowserOptions) {
  const listDirectories = useAction(api.actions.workspaces.listDirectories)
  const createDirectoryAction = useAction(api.actions.workspaces.createDirectory)
  const renameEntryAction = useAction(api.actions.workspaces.renameEntry)
  const deleteEntryAction = useAction(api.actions.workspaces.deleteEntry)

  const [path, setPath] = useState('')
  const [pathError, setPathError] = useState<string | null>(null)
  const [list, setList] = useState<FileBrowserListing | null>(null)
  const [busy, setBusy] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [showHidden, setShowHidden] = useState(false)
  const [history, setHistory] = useState<string[]>([])
  const [cacheRevision, setCacheRevision] = useState(0)
  const currentRef = useRef<string | null>(null)

  const includeFiles = mode !== 'directory'
  const extKey = useMemo(
    () => normalizeExtensions(extensions).join('\0'),
    [extensions],
  )
  const normalizedExtensions = useMemo(
    () => (extKey ? extKey.split('\0') : undefined),
    [extKey],
  )

  const show = useCallback((result: FileBrowserListing) => {
    currentRef.current = result.path
    setList(result)
    setPath(result.selectedPath ?? result.path)
    setPathError(null)
  }, [])

  const editPath = useCallback((value: string) => {
    setPath(value)
    setPathError(null)
  }, [])

  const fetchList = useCallback(
    async (nextPath?: string) => {
      const result = await listDirectories({
        path: nextPath,
        showHidden,
        ...(includeFiles ? { includeFiles: true } : {}),
        ...(includeFiles && normalizedExtensions
          ? { extensions: normalizedExtensions }
          : {}),
      })
      return normalizeListing(result)
    },
    [includeFiles, listDirectories, normalizedExtensions, showHidden],
  )

  // Lists `nextPath`, or the sidecar's default directory.
  // `fallback` retries from the default when the requested path is gone.
  // `record` pushes the previous directory onto the back history.
  const load = useCallback(
    async (nextPath?: string, fallback = false, record = true) => {
      const from = currentRef.current
      setBusy(true)
      setPathError(null)
      if (nextPath) setPath(nextPath)
      try {
        const result = await fetchList(nextPath)
        if (record && from && from !== result.path) {
          setHistory((h) => [...h, from])
        }
        show(result)
        return result
      } catch (err) {
        setPathError(directoryBrowseError(err))
        if (nextPath && fallback) {
          try {
            show(await fetchList())
          } catch (fallbackError) {
            setPathError(directoryBrowseError(fallbackError))
          }
        }
      } finally {
        setBusy(false)
      }
    },
    [fetchList, show],
  )

  const loadDirectories = useCallback(
    (nextPath?: string, fallback = false) => load(nextPath, fallback),
    [load],
  )

  const refresh = useCallback(async () => {
    setCacheRevision((rev) => rev + 1)
    if (!currentRef.current) return
    return load(currentRef.current, false, false)
  }, [load])

  const goBack = useCallback(() => {
    const target = history.at(-1)
    if (!target || busy) return
    setHistory((h) => h.slice(0, -1))
    void load(target, false, false)
  }, [busy, history, load])

  const goUp = useCallback(() => {
    const parent = list?.parent
    if (!parent) return
    void load(parent)
  }, [list, load])

  const goHome = useCallback(() => {
    void load('~')
  }, [load])

  // Refetch the current listing when hidden visibility or mode/filter flips
  const prevQueryKey = useRef(`${showHidden}|${includeFiles}|${extKey}`)
  useEffect(() => {
    const nextKey = `${showHidden}|${includeFiles}|${extKey}`
    if (prevQueryKey.current === nextKey) return
    prevQueryKey.current = nextKey
    if (!currentRef.current) return
    void load(currentRef.current, false, false)
  }, [extKey, includeFiles, load, showHidden])

  const createFolder = useCallback(
    async (name: string): Promise<FileBrowserEntry | null> => {
      const parentPath = currentRef.current
      if (!parentPath) return null
      setMutating(true)
      setPathError(null)
      try {
        const created = await createDirectoryAction({ parentPath, name })
        setCacheRevision((rev) => rev + 1)
        await load(parentPath, false, false)
        return created
      } catch (err) {
        setPathError(fileOperationError(err, 'Couldn’t create folder'))
        return null
      } finally {
        setMutating(false)
      }
    },
    [createDirectoryAction, load],
  )

  const renameEntry = useCallback(
    async (
      entry: FileBrowserEntry,
      newName: string,
    ): Promise<FileBrowserEntry | null> => {
      const parentPath = currentRef.current
      setMutating(true)
      setPathError(null)
      try {
        const renamed = await renameEntryAction({ path: entry.path, newName })
        setCacheRevision((rev) => rev + 1)
        if (parentPath) await load(parentPath, false, false)
        return renamed
      } catch (err) {
        setPathError(fileOperationError(err, 'Couldn’t rename item'))
        return null
      } finally {
        setMutating(false)
      }
    },
    [load, renameEntryAction],
  )

  const deleteEntry = useCallback(
    async (entry: FileBrowserEntry): Promise<boolean> => {
      const parentPath = currentRef.current
      setMutating(true)
      setPathError(null)
      try {
        await deleteEntryAction({ path: entry.path })
        setCacheRevision((rev) => rev + 1)
        if (parentPath) await load(parentPath, false, false)
        return true
      } catch (err) {
        setPathError(fileOperationError(err, 'Couldn’t delete item'))
        return false
      } finally {
        setMutating(false)
      }
    },
    [deleteEntryAction, load],
  )

  return {
    path,
    setPath: editPath,
    pathError,
    setPathError,
    list,
    busy,
    mutating,
    loadDirectories,
    refresh,
    showHidden,
    toggleShowHidden: useCallback(() => setShowHidden((v) => !v), []),
    canGoBack: history.length > 0,
    goBack,
    goUp,
    goHome,
    createFolder,
    renameEntry,
    deleteEntry,
    cacheRevision,
  }
}

/** Ensure older fixture responses without `kind` default entries to `'directory'`. */
function normalizeListing(
  result: Omit<FileBrowserListing, 'entries'> & {
    entries: Array<{ name: string; path: string; kind?: 'directory' | 'file' }>
  },
): FileBrowserListing {
  return {
    ...result,
    entries: result.entries.map((entry) => ({
      name: entry.name,
      path: entry.path,
      kind: entry.kind ?? 'directory',
    })),
  }
}

type UsePathCompletionsOptions = {
  query: string
  active: boolean
  showHidden: boolean
  includeFiles: boolean
  extensions?: readonly string[]
  currentList: FileBrowserListing | null
  cacheRevision: number
}

/**
 * Provides debounced, parent-directory-cached filesystem path completions
 * for the address bar without spamming sidecar requests on every keystroke.
 */
export function usePathCompletions({
  query,
  active,
  showHidden,
  includeFiles,
  extensions,
  currentList,
  cacheRevision,
}: UsePathCompletionsOptions) {
  const completePath = useAction(api.actions.workspaces.completePath)
  const [cache, setCache] = useState<Map<string, FileBrowserEntry[]>>(
    () => new Map(),
  )
  const requestIdRef = useRef(0)

  const extKey = useMemo(
    () => normalizeExtensions(extensions).join('\0'),
    [extensions],
  )
  const normalizedExtensions = useMemo(
    () => (extKey ? extKey.split('\0') : undefined),
    [extKey],
  )

  const split = useMemo(
    () => (active && looksLikePath(query) ? splitPathForCompletion(query) : null),
    [active, query],
  )
  const effectiveShowHidden = Boolean(showHidden || split?.prefix.startsWith('.'))
  const cacheKey = split
    ? `${cacheRevision}|${split.dir}|${effectiveShowHidden}|${includeFiles}|${extKey}`
    : null
  const narrowedKey = split && cacheKey ? `${cacheKey}|${split.prefix}` : null

  // Reuse already-loaded current listing or cached parent listing synchronously
  const directEntries = useMemo(() => {
    if (!split || !cacheKey) return null
    const cached = cache.get(cacheKey)
    if (cached) return cached
    if (
      currentList
      && currentList.path === split.dir
      && !currentList.truncated
      && (showHidden || !effectiveShowHidden)
    ) {
      return currentList.entries
    }
    return null
  }, [cache, cacheKey, currentList, effectiveShowHidden, showHidden, split])

  const narrowedEntries = narrowedKey ? cache.get(narrowedKey) : undefined

  useEffect(() => {
    if (!split || !cacheKey || directEntries || narrowedEntries) return
    const currentRequest = ++requestIdRef.current
    const dirQuery = split.dir.endsWith('/') || split.dir.endsWith('\\')
      ? split.dir
      : `${split.dir}/`
    const fullQuery = query.trim()

    const storeEntries = (key: string, entries: FileBrowserEntry[]) => {
      setCache((prev) => {
        const next = new Map(prev)
        if (next.size >= MAX_COMPLETION_CACHE) {
          const oldest = next.keys().next().value
          if (oldest !== undefined) next.delete(oldest)
        }
        next.set(key, entries)
        return next
      })
    }

    const timer = setTimeout(() => {
      const fetchCompletions = (targetQuery: string) =>
        completePath({
          query: targetQuery,
          showHidden: effectiveShowHidden,
          ...(includeFiles ? { includeFiles: true } : {}),
          ...(includeFiles && normalizedExtensions
            ? { extensions: normalizedExtensions }
            : {}),
          limit: 100,
        })

      void fetchCompletions(dirQuery)
        .then(async (result) => {
          if (requestIdRef.current !== currentRequest) return
          const normalized = result.entries.map((entry) => ({
            ...entry,
            kind: entry.kind ?? 'directory',
          }))
          // Cache by parent dir when all entries fit inside the 100-entry cap.
          if (normalized.length < 100) {
            storeEntries(cacheKey, normalized)
            return
          }
          // Huge directory: query with the user's prefix so entries past 100 are found.
          if (split.prefix && narrowedKey) {
            const narrowed = await fetchCompletions(fullQuery)
            if (requestIdRef.current !== currentRequest) return
            storeEntries(
              narrowedKey,
              narrowed.entries.map((entry) => ({
                ...entry,
                kind: entry.kind ?? 'directory',
              })),
            )
            return
          }
          storeEntries(cacheKey, normalized)
        })
        .catch(() => {
          if (requestIdRef.current !== currentRequest) return
          storeEntries(narrowedKey ?? cacheKey, [])
        })
    }, COMPLETION_DEBOUNCE_MS)

    return () => clearTimeout(timer)
  }, [
    cacheKey,
    completePath,
    directEntries,
    effectiveShowHidden,
    includeFiles,
    narrowedEntries,
    narrowedKey,
    normalizedExtensions,
    query,
    split,
  ])

  const pool = directEntries ?? narrowedEntries
  const pending = Boolean(split && cacheKey && pool === undefined)

  const entries = useMemo(() => {
    if (!split || !pool) return []
    return filterCompletions(pool, split.prefix)
  }, [pool, split])

  return {
    entries,
    isPathQuery: Boolean(split),
    pending,
  }
}

/** Rank matching entries by prefix match first, then directories before files. */
function filterCompletions(
  pool: readonly FileBrowserEntry[],
  prefix: string,
): FileBrowserEntry[] {
  const needle = prefix.toLowerCase()
  const matched = needle
    ? pool.filter((entry) => entry.name.toLowerCase().includes(needle))
    : [...pool]

  matched.sort((a, b) => {
    if (needle) {
      const aStarts = a.name.toLowerCase().startsWith(needle)
      const bStarts = b.name.toLowerCase().startsWith(needle)
      if (aStarts !== bStarts) return aStarts ? -1 : 1
    }
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return matched.slice(0, 50)
}
