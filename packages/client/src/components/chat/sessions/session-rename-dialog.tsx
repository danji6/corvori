import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useAction, useMutation } from 'convex/react'

import { SessionTitleEditor } from './session-title-editor'

type SessionRenameDialogProps = {
  sessionId: Id<'sessions'>
  initialValue?: string
  onClose: () => void
}

export function SessionRenameDialog({
  sessionId,
  initialValue,
  onClose,
}: SessionRenameDialogProps) {
  const updateSession = useMutation(api.sessions.update)
  const regenerateTitle = useAction(api.actions.sessions.regenerateTitle)

  async function save(title: string) {
    try {
      await updateSession({ sessionId, title })
      onClose()
    } catch (error) {
      toastError(error, 'Could not rename session')
    }
  }

  async function regenerate() {
    try {
      return await regenerateTitle({ sessionId })
    } catch (error) {
      toastError(error, 'Could not regenerate title')
    }
  }

  return (
    <SessionTitleEditor
      show
      initialValue={initialValue}
      onClose={onClose}
      onConfirm={save}
      onRegenerate={regenerate}
    />
  )
}
