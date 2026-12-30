import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error, sanitizeChatError } from '../../errors'
import type { QueuedCommand } from '../../validators/commands'
import { canReadSegmentMessage } from '../session/segmentReader'
import { getState, patchState } from '../session/state'
import { latestHistoryAnchor } from '../stream/historyBoundary'
import { earliestUnconsumedMessage } from '../stream/lifecycleReservations'
import { markCommandChip } from './commandChips'
import { executeCompact } from './send'

export async function findQueuedCompaction(
  ctx: QueryCtx,
  session: Doc<'sessions'> | null,
  queue: QueuedCommand[],
) {
  for (const entry of queue) {
    if (entry.name !== 'compact') continue
    if (!entry.messageId) return entry
    const chip = await ctx.db.get(entry.messageId)
    if (chip && (!session || (await canReadSegmentMessage(ctx, session, chip)))) {
      return entry
    }
  }
}

export async function readQueuedCompaction(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
) {
  const [session, state] = await Promise.all([
    ctx.db.get(sessionId),
    getState(ctx, sessionId),
  ])
  const queue = state?.commandQueue ?? []
  return { queue, entry: await findQueuedCompaction(ctx, session, queue) }
}

/** Removes a selected request along with any duplicates left by older versions. */
export async function removeQueuedCompactions(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  queue: QueuedCommand[],
  selected?: QueuedCommand,
) {
  const remaining = queue.filter(({ name }) => name !== 'compact')
  if (remaining.length === queue.length) return

  await patchState(ctx, sessionId, { commandQueue: remaining })
  for (const entry of queue) {
    if (entry.name !== 'compact' || !entry.messageId) continue
    if (entry.messageId === selected?.messageId) continue
    await markCommandChip(
      ctx,
      entry.messageId,
      'cancelled',
      'Another compaction was selected',
      sessionId,
    )
  }
}

export async function clearQueuedCompactions(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const queue = (await getState(ctx, sessionId))?.commandQueue ?? []
  await removeQueuedCompactions(ctx, sessionId, queue)
}

/** Starts manual compaction before an idle session can reserve more agent work. */
export async function startQueuedCompaction(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  source?: Doc<'streams'>,
) {
  const { queue, entry } = await readQueuedCompaction(ctx, session._id)
  await removeQueuedCompactions(ctx, session._id, queue, entry)
  if (!entry) return false

  try {
    const options = source && await followUpAfterCompaction(ctx, source)
    const streamId = await executeCompact(
      ctx,
      session,
      entry.invokedBy,
      entry.argument,
      options,
    )
    if (!streamId) error('Session is busy', 409)
    if (entry.messageId) {
      await markCommandChip(ctx, entry.messageId, 'ran', undefined, session._id)
    }
    return true
  } catch (err) {
    if (entry.messageId) {
      await markCommandChip(
        ctx,
        entry.messageId,
        'failed',
        sanitizeChatError(err),
        session._id,
      )
    }
    return false
  }
}

/** Keeps unread input outside the summary so it can get its own reply. */
export async function followUpAfterCompaction(
  ctx: MutationCtx,
  source: Doc<'streams'>,
) {
  const unread = await earliestUnconsumedMessage(ctx, source)
  if (!unread) return

  const boundary = await latestHistoryAnchor(
    ctx,
    source.sessionId,
    unread.position,
  )
  return {
    boundaryId: boundary?._id ?? source.contextBoundaryMessageId,
    preserveContextBoundary: true,
    followUpAfterCompact: true,
  }
}
