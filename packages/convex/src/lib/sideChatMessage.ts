import type { Id } from '../_generated/dataModel'

export const SIDE_CHAT_MESSAGE_PART_TYPE = 'sidechat-message'

/** Prefix of the resolved side-chat message text block (see INJECTED_BLOCK_PREFIXES). */
export const SIDE_CHAT_MESSAGE_PREFIX = '[Message from side chat'

/**
 * A message sent from a side chat agent to its parent main session via `send_message`.
 */
export type SideChatMessagePart = {
  type: typeof SIDE_CHAT_MESSAGE_PART_TYPE
  sessionId: Id<'sessions'>
  agentName: string
  title?: string
  text: string
}

export function isSideChatMessagePart(
  part: unknown,
): part is SideChatMessagePart {
  return (
    typeof part === 'object'
    && part !== null
    && 'type' in part
    && part.type === SIDE_CHAT_MESSAGE_PART_TYPE
  )
}

/** Renders a side-chat message part as the text block the provider sees. */
export function toSideChatMessageBlock(part: SideChatMessagePart): string {
  const title = part.title ? ` "${part.title}"` : ''
  return `${SIDE_CHAT_MESSAGE_PREFIX}${title} (${part.agentName})]\n\n${part.text}`
}
