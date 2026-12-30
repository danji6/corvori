import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { isShellToolPart } from '../../lib/userShell'
import { withParts } from '../messageContents'
import { messagePreview } from '../messages'
import { updateSearchTitle } from './searchIndex'
import { findFirstMessage } from './segmentReader'
import { getSessionSegments } from './segments'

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

  const lastMessagePreview = await findPreview(ctx, session, 'desc')
  const firstMessagePreview = session.firstMessagePreview
    ? await findPreview(ctx, session, 'asc')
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
  session: Doc<'sessions'>,
  order: 'asc' | 'desc',
) {
  const slices = await getSessionSegments(ctx, session._id)
  const branchFloor = session.sideChat?.branchPosition
  let found: string | undefined

  await findFirstMessage(ctx, slices, {
    order,
    bounds: branchFloor !== undefined
      ? { lower: branchFloor, lowerInclusive: false }
      : undefined,
    predicate: async (message) => {
      if (message.hidden || message.type === 'summary') return false
      if (message.role === 'assistant' && message.status === 'processing') {
        return false
      }
      const { parts } = await withParts(ctx, message)
      const preview = previewForMessage(message, parts)
      if (!preview) return false
      found = preview
      return true
    },
  })

  return found
}
