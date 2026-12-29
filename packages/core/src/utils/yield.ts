/** Reason recorded when the user stops a turn during a pending handoff. */
export const ABORTED_YIELD_REASON =
  'The user stopped this turn before the request was accepted.'

export type MentionYieldPart = {
  type: 'mention-yield'
  yieldId: string
  targetAgentId: string
  targetName: string
  state: 'pending' | 'accepted' | 'declined'
  agent?: string
  reason?: string
}

/** Narrows a persisted segment part to an agent-mention handoff block. */
export function isMentionYieldPart(part: unknown): part is MentionYieldPart {
  const typed = part as Partial<MentionYieldPart>
  return (
    typed?.type === 'mention-yield'
    && typeof typed.yieldId === 'string'
    && typeof typed.targetAgentId === 'string'
    && typeof typed.targetName === 'string'
  )
}

/** Narrows a persisted segment part to an unsettled mention handoff block. */
export function isPendingMentionYieldPart(
  part: unknown,
): part is MentionYieldPart & { state: 'pending' } {
  return isMentionYieldPart(part) && part.state === 'pending'
}

/** Settles pending mention handoffs as declined when the user stops the turn. */
export function settleAbortedMentionYieldParts<T>(parts: readonly T[]): T[] {
  return parts.map((part) =>
    isPendingMentionYieldPart(part)
      ? ({
        ...part,
        state: 'declined',
        reason: ABORTED_YIELD_REASON,
      } as T)
      : part
  )
}
