import { RippleButton } from '@/components/ui'
import { FileIcon, FolderIcon, HistoryIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { useAccountId } from '@/hooks/account-scope'
import { usePathCompletions } from '@/hooks/chat/file-browser'
import { usePopupCollisionPadding } from '@/hooks/titlebar'
import { clearRecentDirectories, getRecentDirectories } from '@/lib/chat/recent-directory-store'
import { uiSettingsStore } from '@/lib/ui-settings'
import { cn } from '@/lib/utils'
import { useThemeScope } from '@/providers/theme-scope'
import { Autocomplete } from '@base-ui/react/autocomplete'
import { type FileBrowserListing, type FileEntryKind, looksLikePath } from '@cv/core/fs/browser'
import Fuse from 'fuse.js'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'

type SuggestionItem = {
  key: string
  path: string
  kind: FileEntryKind
  source: 'path' | 'recent'
}

type SuggestionGroup = {
  value: 'Suggestions' | 'Recent folders'
  items: SuggestionItem[]
}

export type FilePickerPathInputProps = {
  value: string
  onChange: (value: string) => void
  onNavigate: (path: string) => void
  showHidden: boolean
  includeFiles: boolean
  extensions?: readonly string[]
  currentList: FileBrowserListing | null
  cacheRevision: number
  ariaLabel?: string
  placeholder?: string
  errorId?: string
}

/** Address bar with live filesystem path autocomplete and recent folder suggestions. */
export function FilePickerPathInput({
  value,
  onChange,
  onNavigate,
  showHidden,
  includeFiles,
  extensions,
  currentList,
  cacheRevision,
  ariaLabel = 'Folder path',
  placeholder = '/path/to/project',
  errorId,
}: FilePickerPathInputProps) {
  const userId = useAccountId()
  const recent = useSyncExternalStore(uiSettingsStore(userId).subscribe,
    () => getRecentDirectories(userId))
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [userEdited, setUserEdited] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const portalContainer = useRef<HTMLDivElement>(null)
  const highlighted = useRef<SuggestionItem | undefined>(undefined)
  const themeScope = useThemeScope()
  const collisionPadding = usePopupCollisionPadding()

  const pathQueryActive = open && userEdited && looksLikePath(search)
  const { entries: pathMatches } = usePathCompletions({
    query: search,
    active: pathQueryActive,
    showHidden,
    includeFiles,
    extensions,
    currentList,
    cacheRevision,
  })

  const fuse = useMemo(
    () => new Fuse(recent, { threshold: 0.4, ignoreLocation: true }),
    [recent],
  )

  const pathItems = useMemo<SuggestionItem[]>(() => {
    return pathMatches.map((entry) => ({
      key: `path:${entry.path}`,
      path: entry.path,
      kind: entry.kind,
      source: 'path',
    }))
  }, [pathMatches])

  const recentItems = useMemo<SuggestionItem[]>(() => {
    const matched = userEdited && search.trim()
      ? fuse.search(search.trim()).map(({ item }) => item)
      : recent
    const seenPaths = new Set(pathItems.map((item) => item.path))
    return matched
      .filter((item) => !seenPaths.has(item))
      .map((item) => ({
        key: `recent:${item}`,
        path: item,
        kind: 'directory' as const,
        source: 'recent' as const,
      }))
  }, [fuse, pathItems, recent, search, userEdited])

  const groups = useMemo<SuggestionGroup[]>(() => {
    const next: SuggestionGroup[] = []
    if (pathItems.length > 0) {
      next.push({ value: 'Suggestions', items: pathItems })
    }
    if (recentItems.length > 0) {
      next.push({ value: 'Recent folders', items: recentItems })
    }
    return next
  }, [pathItems, recentItems])

  const flatItems = useMemo(
    () => groups.flatMap((group) => group.items),
    [groups],
  )

  const hasRecents = recent.length > 0
  const showPathMode = pathQueryActive && pathItems.length > 0
  const popupOpen = open && (pathQueryActive ? groups.length > 0 : hasRecents)

  function closePopup() {
    setOpen(false)
    setSearch('')
    setUserEdited(false)
    highlighted.current = undefined
  }

  function navigate(target: string) {
    closePopup()
    onNavigate(target)
  }

  function clearRecents() {
    inputRef.current?.focus()
    if (!pathQueryActive) closePopup()
    clearRecentDirectories(userId)
  }

  function dispatchNavigationKey(key: 'ArrowDown' | 'ArrowUp') {
    inputRef.current?.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    )
  }

  function handleTabKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    if (!popupOpen || flatItems.length === 0) return
    const activeIndex = highlighted.current
      ? flatItems.findIndex((item) => item.key === highlighted.current?.key)
      : -1

    if (event.shiftKey) {
      if (activeIndex < 0) return
      event.preventDefault()
      dispatchNavigationKey('ArrowUp')
      return
    }

    if (activeIndex < flatItems.length - 1) {
      event.preventDefault()
      dispatchNavigationKey('ArrowDown')
      return
    }

    // Clear the highlight on the last item as focus moves past the list.
    dispatchNavigationKey('ArrowDown')
  }

  function handleClearRecentsKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) {
    const isPlainShiftTab = event.key === 'Tab'
      && event.shiftKey
      && !event.ctrlKey
      && !event.altKey
      && !event.metaKey
    if (!isPlainShiftTab || flatItems.length === 0) return
    event.preventDefault()
    inputRef.current?.focus()
    dispatchNavigationKey('ArrowUp')
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Tab') {
      handleTabKey(event)
      return
    }
    if (event.key !== 'Enter') return
    if (popupOpen && highlighted.current !== undefined) return
    event.preventDefault()
    if (value.trim()) navigate(value.trim())
  }

  return (
    <Autocomplete.Root
      items={groups}
      filteredItems={groups}
      filter={null}
      itemToStringValue={(item) => item.path}
      value={value}
      onValueChange={(next, details) => {
        onChange(next)
        if (details.reason === 'input-change') {
          setSearch(next)
          setUserEdited(true)
          if (looksLikePath(next) || hasRecents) setOpen(true)
        }
      }}
      open={popupOpen}
      onOpenChange={(next) => {
        if (!next) {
          closePopup()
          return
        }
        if (hasRecents || (userEdited && looksLikePath(value))) {
          setOpen(true)
        }
      }}
      onItemHighlighted={(item) => {
        highlighted.current = item
      }}
      openOnInputClick
    >
      <Autocomplete.Input
        ref={inputRef}
        render={<Input size='sm' />}
        aria-label={ariaLabel}
        aria-invalid={!!errorId}
        aria-describedby={errorId}
        placeholder={placeholder}
        className='min-w-0 flex-1 font-mono text-xs'
        onKeyDown={handleKeyDown}
      />
      {/* Keep the popup action next to the input in the tab order. */}
      <div ref={portalContainer} className='contents' />
      {(hasRecents || pathQueryActive) && (
        <Autocomplete.Portal container={portalContainer} className='contents'>
          <Autocomplete.Positioner
            collisionPadding={collisionPadding}
            align='start'
            sideOffset={4}
            className={cn('z-55', themeScope)}
          >
            <Autocomplete.Popup className='bg-popover text-popover-foreground ring-foreground/10 popup-motion w-(--anchor-width) max-w-[calc(100dvw-2rem)] min-w-40 overflow-hidden rounded-lg p-1 shadow-md ring-1 outline-none'>
              <Autocomplete.Empty className='text-muted-foreground px-2 py-2 text-xs'>
                {pathQueryActive
                  ? 'No matching paths.'
                  : 'No matching recent folders.'}
              </Autocomplete.Empty>
              <Autocomplete.List
                aria-label={showPathMode ? 'Path suggestions' : 'Recent folders'}
                className='max-h-56 overflow-y-auto'
              >
                {(group: SuggestionGroup) => (
                  <Autocomplete.Group
                    key={group.value}
                    items={group.items}
                    className='not-first:mt-1'
                  >
                    <Autocomplete.GroupLabel className='text-muted-foreground px-2 py-1.5 text-xs font-medium'>
                      {group.value}
                    </Autocomplete.GroupLabel>
                    <Autocomplete.Collection>
                      {(item: SuggestionItem) => (
                        <SuggestionRow
                          key={item.key}
                          item={item}
                          onSelect={() => navigate(item.path)}
                        />
                      )}
                    </Autocomplete.Collection>
                  </Autocomplete.Group>
                )}
              </Autocomplete.List>
              {hasRecents && (
                <div className='flex justify-end pt-0.5'>
                  <RippleButton
                    variant='stealth'
                    size='sm'
                    className='text-muted-foreground h-6 px-2 text-xs'
                    onClick={clearRecents}
                    onKeyDown={handleClearRecentsKeyDown}
                  >
                    Clear recents
                  </RippleButton>
                </div>
              )}
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      )}
    </Autocomplete.Root>
  )
}

function SuggestionRow({
  item,
  onSelect,
}: {
  item: SuggestionItem
  onSelect: () => void
}) {
  const Icon = item.source === 'recent'
    ? HistoryIcon
    : item.kind === 'directory'
    ? FolderIcon
    : FileIcon

  return (
    <Autocomplete.Item
      value={item}
      title={item.path}
      onClick={onSelect}
      className='data-highlighted:bg-m3-surface-container-high flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-xs outline-none'
    >
      <Icon className='size-3.5 shrink-0' />
      <span className='truncate font-mono'>{item.path}</span>
    </Autocomplete.Item>
  )
}
