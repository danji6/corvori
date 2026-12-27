import { FilePickerDialog } from '@/components/file-picker/file-picker-dialog'

export interface WorkspacePickerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (root: string) => void
  initialPath?: string
  title?: string
}

/** Directory-only wrapper around {@link FilePickerDialog} for workspace and folder selectors. */
export function WorkspacePickerDialog({
  open,
  onOpenChange,
  onSelect,
  initialPath,
  title = 'Choose a directory',
}: WorkspacePickerDialogProps) {
  return (
    <FilePickerDialog
      open={open}
      onOpenChange={onOpenChange}
      onSelect={onSelect}
      mode='directory'
      initialPath={initialPath}
      title={title}
    />
  )
}
