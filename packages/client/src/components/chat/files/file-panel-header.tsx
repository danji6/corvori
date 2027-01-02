import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { CheckIcon, CodeIcon, CopyIcon, DownloadIcon, FileTextIcon, RefreshCwIcon, SaveIcon, TextWrapIcon, TriangleAlertIcon } from '@/components/ui/icons'
import { QuickTooltip } from '@/components/ui/quick-tooltip'
import { RippleButton } from '@/components/ui/ripple-button'
import { downloadAttachment } from '@/lib/chat/attachment-download'
import { writeClipboardText } from '@/lib/clipboard'
import { toast, toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { formatByteLength } from '@cv/core/utils/size'
import { lineLabel } from '@cv/core/workspace/viewer'
import { useState } from 'react'

import type { FileTab, FileViewMode } from './file-tabs'

export type FilePanelHeaderProps = {
  tab: FileTab
  size?: number
  writable: boolean
  readonlyLabel?: string
  markdown: boolean
  viewMode: FileViewMode
  showEditorControls: boolean
  showWrapToggle: boolean
  lineWrapping: boolean
  dirty: boolean
  saving: boolean
  savedNotice: boolean
  onToggleViewMode: () => void
  onToggleLineWrapping: () => void
  onSave: () => void
  onRefresh?: () => void
  onCopy?: () => string
}

export function FilePanelHeader({
  tab,
  size,
  writable,
  readonlyLabel,
  markdown,
  viewMode,
  showEditorControls,
  showWrapToggle,
  lineWrapping,
  dirty,
  saving,
  savedNotice,
  onToggleViewMode,
  onToggleLineWrapping,
  onSave,
  onRefresh,
  onCopy,
}: FilePanelHeaderProps) {
  const target = tab.source === 'attachment' ? '' : lineLabel(tab.target)
  const downloadUrl = tab.source === 'attachment' ? tab.downloadUrl : undefined

  return (
    <div className='border-border flex min-w-0 items-center gap-1.5 border-b px-3 py-1.5 text-xs'>
      {dirty && (
        <span
          aria-label='Unsaved changes'
          title='Unsaved changes'
          className='bg-primary size-2 shrink-0 rounded-full'
        />
      )}
      <span dir='rtl' title={tab.path} className='min-w-0 flex-1 truncate text-left'>
        <bdi>{tab.path}</bdi>
      </span>
      {target && <span className='text-primary shrink-0'>{target}</span>}
      {savedNotice && !dirty && (
        <span className='text-primary inline-flex shrink-0 items-center gap-1'>
          <CheckIcon className='size-3.5' />
          Saved
        </span>
      )}
      {readonlyLabel && (
        <span className='bg-m3-surface-container-high text-muted-foreground shrink-0 rounded-full px-2 py-0.5 text-[11px]'>
          {readonlyLabel}
        </span>
      )}
      {size !== undefined && size > 0 && (
        <span className='text-muted-foreground shrink-0'>
          {formatByteLength(size)}
        </span>
      )}
      <div className='flex shrink-0 items-center gap-1'>
        {showEditorControls && markdown && (
          <QuickTooltip
            text={viewMode === 'rich'
              ? 'Switch to raw source'
              : 'Switch to rich Markdown'}
          >
            <RippleButton
              variant='surface'
              size='icon-sm'
              aria-label={viewMode === 'rich'
                ? 'Switch to raw source'
                : 'Switch to rich Markdown'}
              onClick={onToggleViewMode}
            >
              {viewMode === 'rich'
                ? <CodeIcon className='size-3.5' />
                : <FileTextIcon className='size-3.5' />}
            </RippleButton>
          </QuickTooltip>
        )}
        {showEditorControls && showWrapToggle && (
          <QuickTooltip text={lineWrapping ? 'Disable word wrap' : 'Enable word wrap'}>
            <RippleButton
              variant='surface'
              size='icon-sm'
              aria-label={lineWrapping ? 'Disable word wrap' : 'Enable word wrap'}
              aria-pressed={lineWrapping}
              className={cn(lineWrapping && 'text-primary')}
              onClick={onToggleLineWrapping}
            >
              <TextWrapIcon className='size-3.5' />
            </RippleButton>
          </QuickTooltip>
        )}
        {showEditorControls && writable && (
          <QuickTooltip text='Save (Ctrl+S)'>
            <RippleButton
              variant={dirty ? 'primary' : 'surface'}
              size='icon-sm'
              aria-label='Save file'
              disabled={!dirty || saving}
              onClick={onSave}
            >
              <SaveIcon className='size-3.5' />
            </RippleButton>
          </QuickTooltip>
        )}
        {showEditorControls && !writable && onCopy && (
          <QuickTooltip text='Copy content'>
            <RippleButton
              variant='surface'
              size='icon-sm'
              aria-label='Copy content'
              onClick={() => {
                void writeClipboardText(onCopy())
                  .then(() => toast.success('Copied to clipboard'))
                  .catch((error) => toastError(error, 'Failed to copy'))
              }}
            >
              <CopyIcon className='size-3.5' />
            </RippleButton>
          </QuickTooltip>
        )}
        {downloadUrl && (
          <QuickTooltip text={`Download ${tab.name}`}>
            <RippleButton
              variant='surface'
              size='icon-sm'
              aria-label={`Download ${tab.name}`}
              onClick={() => void downloadAttachment(downloadUrl, tab.name)}
            >
              <DownloadIcon className='size-3.5' />
            </RippleButton>
          </QuickTooltip>
        )}
        {onRefresh && <RefreshAction dirty={dirty} onRefresh={onRefresh} />}
      </div>
    </div>
  )
}

function RefreshAction({
  dirty,
  onRefresh,
}: {
  dirty: boolean
  onRefresh: () => void
}) {
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <QuickTooltip text='Refresh file'>
        <RippleButton
          variant='surface'
          size='icon-sm'
          aria-label='Refresh file'
          onClick={() => (dirty ? setConfirming(true) : onRefresh())}
        >
          <RefreshCwIcon className='size-3.5' />
        </RippleButton>
      </QuickTooltip>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        variant='destructive'
        title='Discard unsaved changes?'
        description='Refreshing will reload the file from disk and discard your unsaved edits.'
        confirmText='Discard & reload'
        cancelText='Keep editing'
        onConfirm={onRefresh}
      />
    </>
  )
}

export type FilePanelBannersProps = {
  offline?: boolean
  externalConflict: boolean
  deletedWhileDirty: boolean
  pagedNotice?: string
  lineWarning?: string
  saving: boolean
  onReload: () => void
  onOverwrite: () => void
  onCopy: () => string
}

export function FilePanelBanners({
  offline,
  externalConflict,
  deletedWhileDirty,
  pagedNotice,
  lineWarning,
  saving,
  onReload,
  onOverwrite,
  onCopy,
}: FilePanelBannersProps) {
  return (
    <>
      {offline && (
        <p
          role='status'
          className='border-border text-muted-foreground border-b px-3 py-1.5 text-xs'
        >
          Live updates unavailable. Refresh to check for changes.
        </p>
      )}
      {deletedWhileDirty && (
        <div
          role='alert'
          className='border-border bg-m3-error-container/30 flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs'
        >
          <span className='inline-flex items-center gap-1.5'>
            <TriangleAlertIcon className='text-destructive size-3.5 shrink-0' />
            This file was deleted on disk. Your unsaved edits are still shown below.
          </span>
          <RippleButton
            variant='surface'
            size='sm'
            onClick={() => {
              void writeClipboardText(onCopy())
                .then(() => toast.success('Copied to clipboard'))
                .catch((error) => toastError(error, 'Failed to copy'))
            }}
          >
            Copy content
          </RippleButton>
        </div>
      )}
      {externalConflict && !deletedWhileDirty && (
        <div
          role='alert'
          className='border-border bg-m3-surface-container-high flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs'
        >
          <span className='inline-flex items-center gap-1.5'>
            <TriangleAlertIcon className='text-warning size-3.5 shrink-0' />
            This file changed on disk.
          </span>
          <div className='flex items-center gap-1.5'>
            <RippleButton variant='surface' size='sm' onClick={onReload}>
              Reload
            </RippleButton>
            <RippleButton
              variant='primary'
              size='sm'
              disabled={saving}
              onClick={onOverwrite}
            >
              Overwrite
            </RippleButton>
          </div>
        </div>
      )}
      {pagedNotice && (
        <p
          role='status'
          className='border-border text-muted-foreground border-b px-3 py-1.5 text-xs'
        >
          {pagedNotice}
        </p>
      )}
      {lineWarning && (
        <p
          role='status'
          className='border-border text-muted-foreground border-b px-3 py-1.5 text-xs'
        >
          {lineWarning}
        </p>
      )}
    </>
  )
}

export function FileFullscreenControls({
  name,
  markdown,
  viewMode,
  writable,
  dirty,
  saving,
  onToggleViewMode,
  onSave,
}: {
  name: string
  markdown: boolean
  viewMode: FileViewMode
  writable: boolean
  dirty: boolean
  saving: boolean
  onToggleViewMode: () => void
  onSave: () => void
}) {
  return (
    <div className='hidden items-center gap-1.5 group-data-fullscreen/fullscreen:flex'>
      <span className='text-muted-foreground mr-1 max-w-64 truncate text-xs font-medium'>
        {dirty ? `${name} •` : name}
      </span>
      {markdown && (
        <RippleButton
          variant='surface'
          size='sm'
          onClick={onToggleViewMode}
        >
          {viewMode === 'rich' ? 'Source' : 'Markdown'}
        </RippleButton>
      )}
      {writable && (
        <RippleButton
          variant={dirty ? 'primary' : 'surface'}
          size='sm'
          disabled={!dirty || saving}
          onClick={onSave}
        >
          {saving ? 'Saving…' : 'Save'}
        </RippleButton>
      )}
    </div>
  )
}
