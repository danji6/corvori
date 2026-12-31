import { lazyWithPrefetch } from '@/lib/lazy'
import type { FilePickerMode } from '@cv/core/fs/browser'
import { Suspense, useState } from 'react'

export type FilePickerDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (path: string) => void
  /** Entry kind that may be selected. Defaults to `'directory'`. */
  readOnly?: boolean
  mode?: FilePickerMode
  /** Optional extension filter for files (e.g. `['.json', '.zip']`). Directories remain browsable. */
  extensions?: readonly string[]
  initialPath?: string
  title?: string
  confirmLabel?: string
  /** Whether to remember the confirmed folder (or file's parent folder) in recent directories. */
  rememberRecent?: boolean
}

const FilePickerDialogView = lazyWithPrefetch(() =>
  import('./file-picker-dialog-view').then((mod) => ({
    default: mod.FilePickerDialogView,
  }))
)

/** Warms the file picker chunk ahead of opening the dialog. */
export function prefetchFilePickerDialog() {
  FilePickerDialogView.prefetch()
}

/** General-purpose server-side file and directory picker dialog, loaded on first open. */
export function FilePickerDialog(props: FilePickerDialogProps) {
  const [mounted, setMounted] = useState(props.open)

  if (props.open && !mounted) setMounted(true)
  if (!mounted) return null

  return (
    <Suspense fallback={null}>
      <FilePickerDialogView {...props} />
    </Suspense>
  )
}
