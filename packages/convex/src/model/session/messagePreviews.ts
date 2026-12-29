import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { isShellToolPart } from '../../lib/userShell'
import { withParts } from '../messageContents'
import { messagePreview } from '../messages'
import { updateSearchTitle } from './searchIndex'

/** Extracts the display preview string from a single settled visible message. */
export function previewForMessage(
  message: Pick<Doc<'messages'>, 'hidden' | 'type' | 'role' | 'status'>,
  parts: unknown[],
): string | undefined {
  if (message.hidden || message.type === 'summary') return undefined
  if (message.role === 'assistant' && message.status === 'processing') {
    return undefined
  }

  const preview = messagePreview(parts)
  if (preview) return preview

  if (message.role === 'user') {
    const command = parts.find(isShellToolPart)?.input?.cmd
    if (command) return messagePreview(`$ ${command}`)
  }
  return undefined
}

/** Refreshes cached previews after removing messages from the transcript. */
export async function refreshMessagePreviews(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const session = await ctx.db.get(sessionId)
  if (!session?.lastMessagePreview && !session?.firstMessagePreview) return

  const lastMessagePreview = await findPreview(ctx, sessionId, 'desc')
  const firstMessagePreview = session.firstMessagePreview
    ? await findPreview(ctx, sessionId, 'asc')
    : undefined

  const firstChanged = firstMessagePreview !== session.firstMessagePreview
  const previewsChanged = lastMessagePreview !== session.lastMessagePreview
    || firstChanged
  if (previewsChanged) {
    await ctx.db.patch(sessionId, { lastMessagePreview, firstMessagePreview })
  }
  if (firstChanged && !session.title && !session.parent) {
    await updateSearchTitle(ctx, sessionId)
  }
}

async function findPreview(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  order: 'asc' | 'desc',
) {
  const messages = ctx.db
    .query('messages')
    .withIndex('by_sessionId_position', (q) => q.eq('sessionId', sessionId))
    .order(order)

  for await (const message of messages) {
    if (message.hidden || message.type === 'summary') continue
    if (message.role === 'assistant' && message.status === 'processing') {
      continue
    }

    const { parts } = await withParts(ctx, message)
    const preview = previewForMessage(message, parts)
    if (preview) return preview
  }
}
