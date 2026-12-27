import { cn } from '@/lib/utils'
import type { AlertDialog as AlertDialogPrimitive } from '@base-ui/react/alert-dialog'
import { useState } from 'react'

import { AlertDialog } from './alert-dialog'
import type { ButtonProps } from './button'

const actionClassName =
  'h-auto min-h-10 min-w-0 leading-snug wrap-anywhere whitespace-normal'

export type ConfirmDialogAction = {
  text: string
  onConfirm?: () => void
  variant?: ButtonProps['variant']
  disabled?: boolean
}

export type ConfirmDialogProps = Omit<AlertDialogPrimitive.Popup.Props, 'children'> & {
  variant?: ButtonProps['variant']
  title?: React.ReactNode
  description?: React.ReactNode
  confirmDisabled?: boolean
  confirmText?: string
  cancelText?: string
  onConfirm?: () => void
  onCancel?: () => void
  /** Optional second action rendered between Cancel and the primary action. */
  extraAction?: ConfirmDialogAction
  /** Stacking order of the dialog and its backdrop. */
  layer?: number
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onOpenChangeComplete?: (open: boolean) => void
  disabled?: boolean
  children?: React.ReactElement
}

export function ConfirmDialog({
  variant = 'primary',
  title,
  description,
  confirmText = 'Confirm',
  confirmDisabled,
  cancelText = 'Cancel',
  onConfirm,
  onCancel,
  extraAction,
  open,
  onOpenChange,
  onOpenChangeComplete,
  disabled,
  children,
  className,
  ...props
}: ConfirmDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const openState = open ?? internalOpen

  function handleOpenChange(value: boolean) {
    setInternalOpen(value)
    onOpenChange?.(value)
  }

  function handleCancel() {
    onCancel?.()
    handleOpenChange(false)
  }

  function handleConfirm() {
    onConfirm?.()
    handleOpenChange(false)
  }

  if (disabled) {
    return children
  }

  return (
    <AlertDialog
      open={openState}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      {children && <AlertDialog.Trigger render={children} />}
      <AlertDialog.Content
        className={cn(
          extraAction
            && '@container w-[calc(100%-2rem)] data-[size=default]:max-w-md data-[size=default]:sm:max-w-md',
          className,
        )}
        {...props}
      >
        {(title || description) && (
          <AlertDialog.Header>
            {title && <AlertDialog.Title>{title}</AlertDialog.Title>}
            {description && (
              <AlertDialog.Description>{description}</AlertDialog.Description>
            )}
          </AlertDialog.Header>
        )}
        <AlertDialog.Footer
          className={extraAction
            ? 'grid grid-cols-1 @xs:grid-cols-3'
            : 'grid grid-cols-2'}
        >
          <AlertDialog.Cancel
            className={actionClassName}
            onClick={handleCancel}
          >
            {cancelText}
          </AlertDialog.Cancel>
          {extraAction && (
            <AlertDialog.Action
              className={actionClassName}
              disabled={extraAction.disabled}
              variant={extraAction.variant ?? variant}
              onClick={() => {
                extraAction.onConfirm?.()
                handleOpenChange(false)
              }}
            >
              {extraAction.text}
            </AlertDialog.Action>
          )}
          <AlertDialog.Action
            variant={variant}
            className={actionClassName}
            disabled={confirmDisabled}
            onClick={handleConfirm}
          >
            {confirmText}
          </AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog>
  )
}
