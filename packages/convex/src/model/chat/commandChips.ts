import type { MessageIdentity } from '@cv/core/message-position'

import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { CommandStatus } from '../../validators/commands'
import { insertMessage } from '../messageContents'
import { ensureWritableMessage, isMessageMutableInPlace } from '../session/segmentCow'
import { canReadSegmentMessage } from '../session/segmentReader'
import type { MessageExtra } from './types'

type CommandInvocation = Pick<MessageExtra['command'], 'name' | 'argument' | 'source'>

/** Inserts the hidden message representing a command. */
export async function insertCommandChip(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  invokedBy: Id<'users'>,
  command: CommandInvocation,
  status: CommandStatus,
  summary?: MessageIdentity,
) {
  const placement = summary
    ? { anchor: summary, kind: 'compactionChip' as const }
    : undefined
  const { messageId } = await insertMessage(
    ctx,
    {
      sessionId,
      sender: { type: 'user', id: invokedBy },
      role: 'user',
      status: 'done',
      type: 'command',
      hidden: true,
      extra: {
        name: command.name,
        argument: command.argument,
        ...(command.source && { source: command.source }),
        status,
      } satisfies MessageExtra['command'],
    },
    [],
    placement,
  )

  return messageId
}

/** Updates a command chip, CoW-cloning it first if its segment is frozen. */
export async function markCommandChip(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
  status: CommandStatus,
  detail?: string,
  sessionId?: Id<'sessions'>,
) {
  const message = await ctx.db.get(messageId)
  const extra = message?.extra as MessageExtra['command'] | undefined
  if (!message || !extra) return

  let target = message
  if (message.segmentId && !(await isMessageMutableInPlace(ctx, message))) {
    const ownerSessionId = sessionId
      ?? (await ctx.db.get(message.segmentId))?.originSessionId
    const session = ownerSessionId ? await ctx.db.get(ownerSessionId) : null
    if (!session || !(await canReadSegmentMessage(ctx, session, message))) return
    target = (await ensureWritableMessage(ctx, session, message)).message
  }

  await ctx.db.patch(target._id, {
    extra: {
      name: extra.name,
      ...(extra.argument !== undefined ? { argument: extra.argument } : {}),
      ...(extra.source && { source: extra.source }),
      status,
      ...(status === 'failed' && detail ? { error: detail } : {}),
      ...(status === 'cancelled' && detail ? { reason: detail } : {}),
    },
  })
}
