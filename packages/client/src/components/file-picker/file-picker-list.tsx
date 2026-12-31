import { ContextMenu, Input } from '@/components/ui'
import { CopyIcon, FileIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon, PencilIcon, RefreshCwIcon, TrashIcon } from '@/components/ui/icons'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { type FileBrowserEntry, fileNameStemLength, type FilePickerMode, validateEntryName } from '@cv/core/fs/browser'
import { useEffect, useRef, useState } from 'react'

export type FilePickerEditingState =
  | { kind: 'create' }
  | { kind: 'rename'; entry: FileBrowserEntry }
  | null

type FilePickerListProps = {
  readOnly?: boolean
  mode: FilePickerMode
  currentPath?: string
  entries: FileBrowserEntry[]
  loaded: boolean
  truncated?: boolean
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  selectedPath: string | null
  editing: FilePickerEditingState
  busy: boolean
  mutating: boolean
  listRef: React.RefObject<HTMLDivElement | null>
  rowRefs: React.RefObject<(HTMLButtonElement | null)[]>
  onOpenEntry: (entry: FileBrowserEntry) => void
  onSelectEntry: (entry: FileBrowserEntry) => void
  onStartCreate: () => void
  onStartRename: (entry: FileBrowserEntry) => void
  onCancelEdit: () => void
  onCommitCreate: (name: string) => Promise<void>
  onCommitRename: (entry: FileBrowserEntry, name: string) => Promise<void>
  onRequestDelete: (entry: FileBrowserEntry) => void
  onRefresh: () => void
  onGoUp: () => void
  onValidationError: (message: string | null) => void
}

/** Scrollable directory/file listbox with keyboard navigation, inline edit, and context menu. */
export function FilePickerList({
  readOnly,
  mode,
  currentPath,
  entries,
  loaded,
  truncated,
  activeIndex,
  onActiveIndexChange,
  selectedPath,
  editing,
  busy,
  mutating,
  listRef,
  rowRefs,
  onOpenEntry,
  onSelectEntry,
  onStartCreate,
  onStartRename,
  onCancelEdit,
  onCommitCreate,
  onCommitRename,
  onRequestDelete,
  onRefresh,
  onGoUp,
  onValidationError,
}: FilePickerListProps) {
  const [menuEntry, setMenuEntry] = useState<FileBrowserEntry | null>(null)
  const disabled = busy || mutating

  function move(delta: number) {
    if (entries.length === 0) return
    const next = activeIndex < 0
      ? delta > 0
        ? 0
        : entries.length - 1
      : Math.min(entries.length - 1, Math.max(0, activeIndex + delta))
    onActiveIndexChange(next)
    const el = rowRefs.current[next]
    el?.focus()
    el?.scrollIntoView({ block: 'nearest' })
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (editing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      move(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      move(-1)
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      onGoUp()
    } else if (!readOnly && event.key === 'F2') {
      const target = entries[activeIndex]
      if (!target || disabled) return
      event.preventDefault()
      onStartRename(target)
    } else if (!readOnly && event.key === 'Delete') {
      const target = entries[activeIndex]
      if (!target || disabled) return
      event.preventDefault()
      onRequestDelete(target)
    } else if (event.key === 'Enter' && mode === 'any') {
      const target = entries[activeIndex]
      if (!target || disabled) return
      event.preventDefault()
      onOpenEntry(target)
    }
  }

  function handleRowClick(entry: FileBrowserEntry, index: number) {
    onActiveIndexChange(index)
    if (mode === 'directory') {
      onOpenEntry(entry)
      return
    }
    if (mode === 'file') {
      if (entry.kind === 'directory') onOpenEntry(entry)
      else onSelectEntry(entry)
      return
    }
    onSelectEntry(entry)
  }

  function handleRowDoubleClick(entry: FileBrowserEntry) {
    if (mode === 'directory') return
    if (mode === 'file' && entry.kind === 'directory') return
    onOpenEntry(entry)
  }

  function handleContextMenuOpen(target: Element | null) {
    const rowEl = target?.closest('[data-entry-path]')
    const entryPath = rowEl?.getAttribute('data-entry-path')
    const found = entryPath
      ? entries.find((entry) => entry.path === entryPath) ?? null
      : null
    setMenuEntry(found)
  }

  function copyPath(pathToCopy: string) {
    void writeClipboardText(pathToCopy).catch((error) =>
      toastError(error, 'Failed to copy path')
    )
  }

  return (
    <ContextMenu
      disabled={readOnly || !currentPath || Boolean(editing)}
      onOpen={({ target }) => handleContextMenuOpen(target)}
    >
      <ContextMenu.Trigger>
        <div
          ref={listRef}
          tabIndex={-1}
          role='listbox'
          aria-label={mode === 'directory' ? 'Directories' : 'Files and directories'}
          onKeyDown={handleKeyDown}
          className='border-border/50 h-72 overflow-auto rounded-md border outline-none'
        >
          {editing?.kind === 'create' && (
            <InlineNameRow
              kind='directory'
              initialValue=''
              placeholder='New folder name'
              ariaLabel='New folder name'
              disabled={mutating}
              onSubmit={onCommitCreate}
              onCancel={onCancelEdit}
              onValidationError={onValidationError}
            />
          )}
          {entries.map((entry, index) => {
            const isRenaming = editing?.kind === 'rename'
              && editing.entry.path === entry.path
            if (isRenaming) {
              return (
                <InlineNameRow
                  key={entry.path}
                  kind={entry.kind}
                  initialValue={entry.name}
                  placeholder='New name'
                  ariaLabel={`Rename ${entry.name}`}
                  disabled={mutating}
                  onSubmit={(nextName) => onCommitRename(entry, nextName)}
                  onCancel={onCancelEdit}
                  onValidationError={onValidationError}
                />
              )
            }
            const isSelected = selectedPath === entry.path
            return (
              <EntryRow
                key={entry.path}
                ref={(el) => {
                  rowRefs.current[index] = el
                }}
                entry={entry}
                active={index === activeIndex}
                selected={isSelected}
                onClick={() => handleRowClick(entry, index)}
                onDoubleClick={() => handleRowDoubleClick(entry)}
              />
            )
          })}
          {loaded && entries.length === 0 && !editing && (
            <p className='text-muted-foreground flex h-full items-center justify-center p-3 text-xs'>
              Empty
            </p>
          )}
          {truncated && (
            <p className='text-muted-foreground border-border/50 border-t px-3 py-1.5 text-xs'>
              Showing first {entries.length}{' '}
              entries. Type in the address bar to jump directly.
            </p>
          )}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Content inline className='z-60 min-w-44'>
        {menuEntry && (
          <>
            <ContextMenu.Item
              disabled={disabled}
              onSelect={() => onOpenEntry(menuEntry)}
            >
              <FolderOpenIcon />
              {menuEntry.kind === 'directory' ? 'Open' : 'Select'}
            </ContextMenu.Item>
            <ContextMenu.Item
              disabled={disabled}
              onSelect={() => onStartRename(menuEntry)}
            >
              <PencilIcon />
              Rename
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={() => copyPath(menuEntry.path)}>
              <CopyIcon />
              Copy path
            </ContextMenu.Item>
            <ContextMenu.Separator />
          </>
        )}
        <ContextMenu.Item disabled={disabled} onSelect={onStartCreate}>
          <FolderPlusIcon />
          New folder
        </ContextMenu.Item>
        <ContextMenu.Item disabled={disabled} onSelect={onRefresh}>
          <RefreshCwIcon />
          Refresh
        </ContextMenu.Item>
        {!menuEntry && currentPath && (
          <ContextMenu.Item onSelect={() => copyPath(currentPath)}>
            <CopyIcon />
            Copy path
          </ContextMenu.Item>
        )}
        {menuEntry && (
          <>
            <ContextMenu.Separator />
            <ContextMenu.Item
              variant='destructive'
              disabled={disabled}
              onSelect={() => onRequestDelete(menuEntry)}
            >
              <TrashIcon />
              Delete
            </ContextMenu.Item>
          </>
        )}
      </ContextMenu.Content>
    </ContextMenu>
  )
}

function EntryRow({
  ref,
  entry,
  active,
  selected,
  onClick,
  onDoubleClick,
}: {
  ref?: React.Ref<HTMLButtonElement>
  entry: FileBrowserEntry
  active: boolean
  selected: boolean
  onClick: () => void
  onDoubleClick: () => void
}) {
  const Icon = entry.kind === 'directory' ? FolderIcon : FileIcon
  return (
    <button
      ref={ref}
      type='button'
      role='option'
      data-entry-path={entry.path}
      data-entry-kind={entry.kind}
      title={entry.name}
      aria-selected={selected || active}
      className={cn(
        'focus-visible:border-ring hover:bg-m3-surface-container-high flex w-full items-center gap-2 rounded-md border border-transparent px-3 py-1.5 text-left text-xs outline-0',
        active && 'bg-m3-surface-container-high',
        selected && 'bg-m3-secondary-container text-m3-on-secondary-container',
      )}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <Icon className='size-3.5 shrink-0' />
      <span className='truncate font-mono'>{entry.name}</span>
    </button>
  )
}

function InlineNameRow({
  kind,
  initialValue,
  placeholder,
  ariaLabel,
  disabled,
  onSubmit,
  onCancel,
  onValidationError,
}: {
  kind: 'directory' | 'file'
  initialValue: string
  placeholder: string
  ariaLabel: string
  disabled: boolean
  onSubmit: (name: string) => Promise<void>
  onCancel: () => void
  onValidationError: (message: string | null) => void
}) {
  const [value, setValue] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  const Icon = kind === 'directory' ? FolderIcon : FileIcon

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    if (initialValue) {
      input.setSelectionRange(0, fileNameStemLength(initialValue, kind))
    }
  }, [initialValue, kind])

  function submit() {
    if (disabled) return
    const trimmed = value.trim()
    const validationError = validateEntryName(trimmed)
    if (validationError) {
      onValidationError(validationError)
      inputRef.current?.focus()
      return
    }
    if (initialValue && trimmed === initialValue) {
      onCancel()
      return
    }
    onValidationError(null)
    void onSubmit(trimmed)
  }

  return (
    <div className='bg-m3-surface-container-high flex items-center gap-2 rounded-md px-3 py-1'>
      <Icon className='size-3.5 shrink-0' />
      <Input
        ref={inputRef}
        size='sm'
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onValueChange={(next) => {
          setValue(next)
          onValidationError(null)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            submit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onCancel()
          }
        }}
        className='h-6 flex-1 font-mono text-xs'
      />
    </div>
  )
}
