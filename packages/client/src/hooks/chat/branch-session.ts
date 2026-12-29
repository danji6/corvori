import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useAction } from 'convex/react'
import { useCallback, useRef, useState } from 'react'

export type BranchSessionInput = {
  sessionId: Id<'sessions'>
  upToMessageId: Id<'messages'>
  title?: string
}

/** Branches a session up to a settled message and returns the new session ID. */
export function useBranchSession() {
  const branchAction = useAction(api.actions.sessions.branch)
  const pendingRef = useRef(false)
  const [isBranching, setIsBranching] = useState(false)

  const branch = useCallback(
    async (args: BranchSessionInput): Promise<Id<'sessions'> | null> => {
      if (pendingRef.current) return null
      pendingRef.current = true
      setIsBranching(true)
      try {
        const { sessionId } = await branchAction(args)
        return sessionId
      } catch (err) {
        toastError(err, 'Could not branch session')
        return null
      } finally {
        pendingRef.current = false
        setIsBranching(false)
      }
    },
    [branchAction],
  )

  return { branch, isBranching }
}
