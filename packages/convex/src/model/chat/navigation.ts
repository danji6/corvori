import { MESSAGE_WINDOW_BUDGET_BYTES, MESSAGE_WINDOW_MAX_ROWS } from '@cv/core/const'
import { clipReplyQuote } from '@cv/core/reply-quote'
import type { PaginationOptions } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import { getAccess } from '../session/memberships'
import { quotedText } from './replies'

type NavigationArgs = {
  sessionId: Id<'sessions'>
  paginationOpts: PaginationOptions
}

function agentInput(message: Doc<'messages'>) {
  return message.role === 'user' && message.sender.type === 'agent'
}

async function parentAgent(
  ctx: AuthQueryCtx,
  sessionId: Id<'sessions'>,
  messages: Doc<'messages'>[],
) {
  if (messages.some(agentInput)) return (await ctx.db.get(sessionId))?.parent?.agentId
}

/** Agent inputs are automated reports except for prompts from a parent agent. */
function destination(message: Doc<'messages'>, parent?: Id<'agents'>) {
  const { _id, role, hidden, type, sender } = message
  if (hidden || type || role === 'system') return null
  if (agentInput(message) && sender.id !== parent) return null
  return { id: _id, role }
}

/** Page through message identities without joining content, tools or versions. */
export async function messageDestinations(
  ctx: AuthQueryCtx,
  { sessionId, paginationOpts }: NavigationArgs,
) {
  const access = await getAccess(ctx, sessionId, ctx.userId)
  if (!access) return { page: [], isDone: true, continueCursor: '' }

  const result = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_position', q => q.eq('sessionId', sessionId))
    .order('desc')
    .paginate({
      ...paginationOpts,
      maximumRowsRead: MESSAGE_WINDOW_MAX_ROWS,
      maximumBytesRead: MESSAGE_WINDOW_BUDGET_BYTES,
    })

  const parent = await parentAgent(ctx, sessionId, result.page)
  const page = result.page.map(row => destination(row, parent)).filter(item =>
    item !== null
  )
  return { ...result, page }
}

/** Preview the same excerpt used for a whole-message reply. */
export async function messageDestinationPreview(
  ctx: AuthQueryCtx,
  { messageId }: { messageId: Id<'messages'> },
) {
  const message = await ctx.db.get(messageId)
  if (!message) return null
  const access = await getAccess(ctx, message.sessionId, ctx.userId)
  if (!access) return null
  const parent = await parentAgent(ctx, message.sessionId, [message])
  if (!destination(message, parent)) return null

  const text = await quotedText(ctx, message)
  return text ? clipReplyQuote(text) : null
}
