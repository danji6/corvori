import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useAccountId } from '@/hooks/account-scope'
import { useBranchSession } from '@/hooks/chat/branch-session'
import { createOptionalContext } from '@/hooks/context'
import { sessionPath } from '@/lib/chat/paths'
import { setSelectedSessionFolder } from '@/lib/ui-settings'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useCallback, useMemo, useState } from 'react'
import { useLocation } from 'wouter'

import { useOptionalSideChats } from '../side-chats/side-chat-context'

export type BranchActions = {
  branchAsSession: (messageId: string) => void
  branchAsSideChat?: (messageId: string) => void
}

const [BranchActionsContext, useBranchActions] = createOptionalContext<BranchActions>()

export { useBranchActions }

export function useConfirmBranch() {
  return useBranchActions()?.branchAsSession
}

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
  const sideChats = useOptionalSideChats()
  const userId = useAccountId()
  const [, navigate] = useLocation()

  const branchAsSession = useCallback(
    (messageId: string) => {
      if (!sessionId || isBranching) return
      setTargetMessageId(messageId)
    },
    [sessionId, isBranching],
  )

  const branchAsSideChat = useCallback(
    (messageId: string) => {
      if (!sessionId || !sideChats) return
      void sideChats.startSideChat({
        sourceSessionId: sessionId,
        upToMessageId: messageId as Id<'messages'>,
      })
    },
    [sessionId, sideChats],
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

  const actions = useMemo<BranchActions>(() => ({
    branchAsSession,
    branchAsSideChat: sideChats ? branchAsSideChat : undefined,
  }), [branchAsSession, branchAsSideChat, sideChats])

  const description = isBusy
    ? 'Wait for the current turn to finish before branching this session.'
    : 'Creates a new session with messages up to this point. Later messages will not be included.'

  return (
    <BranchActionsContext value={actions}>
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
    </BranchActionsContext>
  )
}
