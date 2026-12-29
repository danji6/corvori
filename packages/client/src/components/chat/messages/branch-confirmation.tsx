import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useAccountId } from '@/hooks/account-scope'
import { useBranchSession } from '@/hooks/chat/branch-session'
import { createOptionalContext } from '@/hooks/context'
import { sessionPath } from '@/lib/chat/paths'
import { setSelectedSessionFolder } from '@/lib/ui-settings'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useCallback, useState } from 'react'
import { useLocation } from 'wouter'

const [ConfirmBranchContext, useConfirmBranch] = createOptionalContext<
  (messageId: string) => void
>()

export { useConfirmBranch }

export type BranchConfirmationProviderProps = {
  sessionId?: Id<'sessions'>
  folderId?: Id<'sessionFolders'>
  isBusy?: boolean
  onBranched?: (sessionId: Id<'sessions'>) => void
  children: React.ReactNode
}

/** Keeps the branch confirmation dialog mounted outside virtualized rows. */
export function BranchConfirmationProvider({
  sessionId,
  folderId,
  isBusy = false,
  onBranched,
  children,
}: BranchConfirmationProviderProps) {
  const [targetMessageId, setTargetMessageId] = useState<string | null>(null)
  const { branch, isBranching } = useBranchSession()
  const userId = useAccountId()
  const [, navigate] = useLocation()

  const requestBranch = useCallback(
    (messageId: string) => {
      if (!sessionId || isBranching) return
      setTargetMessageId(messageId)
    },
    [sessionId, isBranching],
  )

  const handleConfirm = useCallback(() => {
    if (!sessionId || !targetMessageId || isBusy) return
    const upToMessageId = targetMessageId as Id<'messages'>
    void branch({ sessionId, upToMessageId }).then((newSessionId) => {
      if (!newSessionId) return
      if (onBranched) {
        onBranched(newSessionId)
        return
      }
      setSelectedSessionFolder(userId, folderId ?? null)
      navigate(sessionPath(newSessionId))
    })
  }, [sessionId, targetMessageId, isBusy, branch, onBranched, userId, folderId, navigate])

  const description = isBusy
    ? 'Wait for the current turn to finish before branching this session.'
    : 'Creates a new session with messages up to this point. Later messages will not be included.'

  return (
    <ConfirmBranchContext value={requestBranch}>
      {children}
      <ConfirmDialog
        open={targetMessageId !== null}
        onOpenChange={(open) => {
          if (!open) setTargetMessageId(null)
        }}
        title='Branch session?'
        description={description}
        confirmText='Branch'
        confirmDisabled={isBusy || isBranching}
        onConfirm={handleConfirm}
      />
    </ConfirmBranchContext>
  )
}
