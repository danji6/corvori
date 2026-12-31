import { ConfirmDialog, Dialog, RippleButton } from '@/components/ui'
import { ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, EyeIcon, EyeOffIcon, FolderPlusIcon, HomeIcon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { useFileBrowser } from '@/hooks/chat/file-browser'
import { rememberDirectory } from '@/lib/chat/recent-directory-store'
import { type FileBrowserEntry, type FilePickerMode, matchesExtension, normalizeExtensions } from '@cv/core/fs/browser'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import type { FilePickerDialogProps } from './file-picker-dialog'
import { type FilePickerEditingState, FilePickerList } from './file-picker-list'
import { FilePickerPathInput } from './file-picker-path-input'

const DEFAULT_TITLES: Record<FilePickerMode, string> = {
  directory: 'Choose a directory',
  file: 'Choose a file',
  any: 'Choose a file or folder',
}

const DEFAULT_CONFIRM_LABELS: Record<FilePickerMode, string> = {
  directory: 'Use this folder',
  file: 'Select file',
  any: 'Select',
}

const PATH_INPUT_LABELS: Record<FilePickerMode, string> = {
  directory: 'Folder path',
  file: 'File path',
  any: 'Path',
}

const PATH_INPUT_PLACEHOLDERS: Record<FilePickerMode, string> = {
  directory: '/path/to/project',
  file: '/path/to/file',
  any: '/path/to/file-or-folder',
}

/** Loaded body of {@link FilePickerDialog}; split into its own chunk so the
 * picker stays off the main bundle. */
export function FilePickerDialogView({
  open,
  onOpenChange,
  onSelect,
  readOnly,
  mode = 'directory',
  extensions,
  initialPath,
  title,
  confirmLabel,
  rememberRecent = true,
}: FilePickerDialogProps) {
  const userId = useAccountId()
  const {
    path,
    setPath,
    pathError,
    setPathError,
    list,
    busy,
    mutating,
    loadDirectories,
    refresh,
    showHidden,
    toggleShowHidden,
    canGoBack,
    goBack,
    goUp,
    goHome,
    createFolder,
    renameEntry,
    deleteEntry,
    cacheRevision,
  } = useFileBrowser({ mode, extensions })

  const listRef = useRef<HTMLDivElement | null>(null)
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([])
  const pendingFocus = useRef(false)
  const selectionVersion = useRef(0)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [selectedEntry, setSelectedEntry] = useState<FileBrowserEntry | null>(null)
  const [editing, setEditing] = useState<FilePickerEditingState>(null)
  const [deleteTarget, setDeleteTarget] = useState<FileBrowserEntry | null>(null)
  const pathErrorId = useId()

  const normalizedExtensions = useMemo(
    () => normalizeExtensions(extensions),
    [extensions],
  )

  const entries = useMemo(() => list?.entries ?? [], [list])
  const includeFiles = mode !== 'directory'
  const working = busy || mutating

  useEffect(() => {
    const version = selectionVersion.current
    if (open) {
      void loadDirectories(initialPath || undefined, true).then((loaded) => {
        if (version !== selectionVersion.current) return
        setEditing(null)
        setDeleteTarget(null)
        const match = loaded?.selectedPath
          ? loaded.entries.find((entry) => entry.path === loaded.selectedPath) ?? null
          : null
        setSelectedEntry(match)
      })
    }
    return () => {
      selectionVersion.current = version + 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Run once per open transition
  }, [open])

  // Preserve focus while navigating the list
  useEffect(() => {
    if (!pendingFocus.current) return
    pendingFocus.current = false
    const target = rowRefs.current[0] ?? listRef.current
    target?.focus()
  }, [list?.path])

  function handleOpenChange(next: boolean) {
    if (!next) {
      setEditing(null)
      setDeleteTarget(null)
      setSelectedEntry(null)
    }
    onOpenChange(next)
  }

  function confirmPath(chosenPath: string, recentDir: string) {
    onSelect(chosenPath)
    if (rememberRecent && recentDir) rememberDirectory(userId, recentDir)
    handleOpenChange(false)
  }

  function resetTransientState() {
    setEditing(null)
    setSelectedEntry(null)
  }

  function handleGoBack() {
    resetTransientState()
    goBack()
  }

  function handleGoUp() {
    resetTransientState()
    goUp()
  }

  function handleGoHome() {
    resetTransientState()
    goHome()
  }

  function navigate(target?: string) {
    pendingFocus.current = true
    setActiveIndex(0)
    resetTransientState()
    void loadDirectories(target).then((loaded) => {
      if (!loaded?.selectedPath) return
      const match = loaded.entries.find(
        (entry) => entry.path === loaded.selectedPath,
      )
      if (match) {
        setSelectedEntry(match)
        setActiveIndex(loaded.entries.indexOf(match))
      }
    })
  }

  function handleSelectEntry(entry: FileBrowserEntry) {
    setSelectedEntry(entry)
    setPath(entry.path)
    setPathError(null)
  }

  function handleOpenEntry(entry: FileBrowserEntry) {
    if (entry.kind === 'directory') {
      navigate(entry.path)
      return
    }
    if (mode !== 'directory' && list) {
      confirmPath(entry.path, list.path)
    }
  }

  async function handleConfirm() {
    if (working || !path.trim()) return
    const trimmed = path.trim()

    if (selectedEntry && selectedEntry.path === trimmed && list) {
      if (mode === 'file' && selectedEntry.kind !== 'file') {
        setPathError('Please select a file')
        return
      }
      const recentDir = selectedEntry.kind === 'directory'
        ? selectedEntry.path
        : list.path
      confirmPath(selectedEntry.path, recentDir)
      return
    }

    const version = selectionVersion.current
    const loaded = await loadDirectories(trimmed)
    if (!loaded || version !== selectionVersion.current) return

    if (mode === 'directory') {
      if (loaded.selectedPath) {
        setPathError('This path isn’t a directory')
        return
      }
      confirmPath(loaded.path, loaded.path)
      return
    }

    if (mode === 'file') {
      if (!loaded.selectedPath) {
        setPathError('Please select a file')
        return
      }
      const filename = loaded.selectedPath.split(/[/\\]/).at(-1) ?? ''
      if (!matchesExtension(filename, normalizedExtensions)) {
        setPathError(
          `File must match ${normalizedExtensions.join(', ')}`,
        )
        return
      }
      confirmPath(loaded.selectedPath, loaded.path)
      return
    }

    // mode === 'any'
    confirmPath(loaded.selectedPath ?? loaded.path, loaded.path)
  }

  async function handleCommitCreate(name: string) {
    const created = await createFolder(name)
    if (!created) return
    setEditing(null)
    if (mode !== 'directory') setSelectedEntry(created)
  }

  async function handleCommitRename(entry: FileBrowserEntry, newName: string) {
    const renamed = await renameEntry(entry, newName)
    if (!renamed) return
    setEditing(null)
    if (selectedEntry?.path === entry.path) {
      setSelectedEntry(renamed)
      setPath(renamed.path)
    }
  }

  async function handleConfirmDelete() {
    const target = deleteTarget
    if (!target) return
    setDeleteTarget(null)
    const deleted = await deleteEntry(target)
    if (deleted && selectedEntry?.path === target.path) {
      setSelectedEntry(null)
      if (list) setPath(list.path)
    }
  }

  const canConfirm = !working
    && Boolean(path.trim())
    && (mode !== 'file'
      || Boolean(selectedEntry?.kind === 'file' || path.trim() !== list?.path))

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <Dialog.Content className='sm:max-w-2xl' initialFocus={listRef}>
          <Dialog.Header>
            <Dialog.Title>{title ?? DEFAULT_TITLES[mode]}</Dialog.Title>
          </Dialog.Header>
          <div className='flex flex-col gap-3 py-2'>
            <div className='flex items-center gap-1'>
              <RippleButton
                size='icon'
                variant='input'
                disabled={!canGoBack || working}
                onClick={handleGoBack}
                aria-label='Back'
                title='Back'
              >
                <ArrowLeftIcon />
              </RippleButton>
              <RippleButton
                size='icon'
                variant='input'
                disabled={working || !list?.parent}
                onClick={handleGoUp}
                aria-label='Up'
                title='Up'
              >
                <ArrowUpIcon />
              </RippleButton>
              <RippleButton
                size='icon'
                variant='input'
                disabled={working}
                onClick={handleGoHome}
                aria-label='Home'
                title='Home'
              >
                <HomeIcon />
              </RippleButton>
              <FilePickerPathInput
                value={path}
                onChange={(next) => {
                  setPath(next)
                  if (selectedEntry && next !== selectedEntry.path) {
                    setSelectedEntry(null)
                  }
                }}
                onNavigate={navigate}
                showHidden={showHidden}
                includeFiles={includeFiles}
                extensions={normalizedExtensions}
                currentList={list}
                cacheRevision={cacheRevision}
                ariaLabel={PATH_INPUT_LABELS[mode]}
                placeholder={PATH_INPUT_PLACEHOLDERS[mode]}
                errorId={pathError ? pathErrorId : undefined}
              />
              {!readOnly && (
                <RippleButton
                  size='icon'
                  variant='input'
                  disabled={working || !list}
                  onClick={() => {
                    setPathError(null)
                    setEditing({ kind: 'create' })
                  }}
                  aria-label='New folder'
                  title='New folder'
                >
                  <FolderPlusIcon />
                </RippleButton>
              )}
              <RippleButton
                size='icon'
                variant='input'
                onClick={toggleShowHidden}
                aria-label={showHidden ? 'Hide hidden entries' : 'Show hidden entries'}
                title={showHidden ? 'Hide hidden entries' : 'Show hidden entries'}
              >
                {showHidden ? <EyeIcon /> : <EyeOffIcon />}
              </RippleButton>
              <RippleButton
                size='icon'
                variant='input'
                disabled={working || !path.trim()}
                onClick={() => navigate(path.trim())}
                aria-label='Go'
                title='Go'
              >
                <ArrowRightIcon />
              </RippleButton>
            </div>
            {pathError && (
              <p
                id={pathErrorId}
                role='alert'
                className='text-destructive px-3 text-xs'
              >
                {pathError}
              </p>
            )}
            <FilePickerList
              readOnly={readOnly}
              mode={mode}
              currentPath={list?.path}
              entries={entries}
              loaded={Boolean(list)}
              truncated={list?.truncated}
              activeIndex={activeIndex}
              onActiveIndexChange={setActiveIndex}
              selectedPath={selectedEntry?.path ?? null}
              editing={editing}
              busy={busy}
              mutating={mutating}
              listRef={listRef}
              rowRefs={rowRefs}
              onOpenEntry={handleOpenEntry}
              onSelectEntry={handleSelectEntry}
              onStartCreate={() => {
                setPathError(null)
                setEditing({ kind: 'create' })
              }}
              onStartRename={(entry) => {
                setPathError(null)
                setEditing({ kind: 'rename', entry })
              }}
              onCancelEdit={() => {
                setEditing(null)
                setPathError(null)
              }}
              onCommitCreate={handleCommitCreate}
              onCommitRename={handleCommitRename}
              onRequestDelete={(entry) => setDeleteTarget(entry)}
              onRefresh={() => void refresh()}
              onGoUp={handleGoUp}
              onValidationError={setPathError}
            />
          </div>
          <Dialog.Footer className='flex-row'>
            <RippleButton
              variant='input'
              onClick={() => handleOpenChange(false)}
              className='ml-auto w-32'
            >
              Cancel
            </RippleButton>
            <RippleButton
              variant='primary'
              disabled={!canConfirm}
              onClick={() => void handleConfirm()}
              className='w-32'
            >
              {confirmLabel ?? DEFAULT_CONFIRM_LABELS[mode]}
            </RippleButton>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog>
      <ConfirmDialog
        layer={60}
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null)
        }}
        variant='destructive'
        title={deleteTarget?.kind === 'directory'
          ? `Delete folder “${deleteTarget.name}”?`
          : `Delete file “${deleteTarget?.name ?? ''}”?`}
        description={deleteTarget?.kind === 'directory'
          ? 'This will permanently delete the folder and all of its contents. This cannot be undone.'
          : 'This will permanently delete the file. This cannot be undone.'}
        confirmText='Delete'
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  )
}
