import type { WorkspaceFileIndex } from '@/hooks/chat/workspace'
import { parseAddressFileQuery } from '@/lib/chat/address-file-query'
import { filterMentions, type MentionEntry } from '@/lib/chat/file-mentions'
import type { FileTarget } from '@cv/core/workspace/viewer'
import type { KeyboardEvent } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type UseAddressBarFilesOptions = {
  draft: string | undefined
  setDraft: (next: string | undefined) => void
  filesOnly: boolean
  enabled: boolean
  fileIndex?: WorkspaceFileIndex
  onOpenFile?: (target: FileTarget) => void
}

/** Manages `%file` workspace autocomplete, navigation, and opening inside `AddressBar`. */
export function useAddressBarFiles({
  draft,
  setDraft,
  filesOnly,
  enabled,
  fileIndex,
  onOpenFile,
}: UseAddressBarFilesOptions) {
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null)
  const fileQuery = useMemo(
    () => (enabled && draft !== undefined
      ? parseAddressFileQuery(draft, filesOnly)
      : null),
    [draft, enabled, filesOnly],
  )

  const matches = useMemo(
    () =>
      fileQuery && fileIndex
        ? filterMentions(fileIndex.files, fileQuery.query)
        : [],
    [fileIndex, fileQuery],
  )

  const [selectedIndex, setSelectedIndex] = useState(0)
  const [previousMatches, setPreviousMatches] = useState(matches)
  if (previousMatches !== matches) {
    setPreviousMatches(matches)
    setSelectedIndex(0)
  }

  const active = fileQuery !== null
  const open = active && matches.length > 0 && dismissedQuery !== fileQuery.query

  const ensureFiles = fileIndex?.ensureLoaded
  const refreshFiles = fileIndex?.refresh
  const refreshedInSession = useRef(false)

  useEffect(() => {
    if (!active) {
      refreshedInSession.current = false
      return
    }
    if (refreshedInSession.current) return
    refreshedInSession.current = true
    ensureFiles?.()
    refreshFiles?.()
  }, [active, ensureFiles, refreshFiles])

  const warmIndex = useCallback(() => {
    if (enabled) ensureFiles?.()
  }, [enabled, ensureFiles])

  const openPath = useCallback(
    (path: string, start?: number, end?: number) => {
      onOpenFile?.({
        path,
        ...(start !== undefined ? { start, end } : {}),
      })
      setDismissedQuery(null)
      setDraft(undefined)
    },
    [onOpenFile, setDraft],
  )

  const selectEntry = useCallback(
    (entry: MentionEntry, mode: 'activate' | 'complete' = 'activate') => {
      if (!fileQuery) return
      if (entry.isDir || mode === 'complete') {
        setDismissedQuery(null)
        setDraft(`${fileQuery.prefix}${entry.path}`)
        return
      }
      openPath(entry.path, fileQuery.start, fileQuery.end)
    },
    [fileQuery, openPath, setDraft],
  )

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): boolean => {
      if (!open || event.nativeEvent.isComposing) return false

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSelectedIndex((index) => (index + 1) % matches.length)
        return true
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSelectedIndex((index) => (index - 1 + matches.length) % matches.length)
        return true
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        selectEntry(matches[selectedIndex] ?? matches[0]!, 'complete')
        return true
      }
      if (event.key === 'Enter') {
        const entry = matches[selectedIndex] ?? matches[0]!
        if (!entry.isDir && fileQuery?.invalidLine) return false
        event.preventDefault()
        selectEntry(entry, 'activate')
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedQuery(fileQuery?.query ?? '')
        return true
      }
      return false
    },
    [fileQuery, matches, open, selectEntry, selectedIndex],
  )

  const submitQuery = useCallback(
    (input: HTMLInputElement): boolean => {
      if (!fileQuery) return false
      if (fileQuery.invalidLine) {
        input.setCustomValidity(
          'Enter a valid line number or range (e.g. :14 or :14-20).',
        )
        input.reportValidity()
        return true
      }
      if (!fileQuery.query || fileQuery.query.endsWith('/')) {
        input.setCustomValidity('Choose a file to open.')
        input.reportValidity()
        return true
      }
      openPath(fileQuery.query, fileQuery.start, fileQuery.end)
      return true
    },
    [fileQuery, openPath],
  )

  const reset = useCallback(() => {
    setDismissedQuery(null)
  }, [])

  return {
    open,
    matches,
    selectedIndex,
    setSelectedIndex,
    selectEntry,
    handleKeyDown,
    submitQuery,
    warmIndex,
    reset,
  }
}
