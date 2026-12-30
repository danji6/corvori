import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import * as Attachments from '../attachments/files'
import { removeIfUnreferenced } from '../avatars'
import { removeChangeSetsForMessage } from '../changes/sets'
import { removeQuoteLinks } from '../chat/quoteLinks'
import { deleteVersions } from '../messageContents'
import { cancelByMessage } from '../scheduledEvents'

export const GC_BATCH_SIZE = 100

/**
 * Deletes the owned records for a single message (scheduled events, attachments,
 * versions/contents/tool outputs, quote links, and the message doc itself).
 */
export async function deleteMessageRecords(
  ctx: MutationCtx,
  message: Doc<'messages'>,
) {
  await cancelByMessage(ctx, message._id)

  const attachments = await ctx.db
    .query('attachments')
    .withIndex('by_messageId', (q) => q.eq('messageId', message._id))
    .collect()
  for (const attachment of attachments) {
    await Attachments.removeAttachment(ctx, attachment)
  }

  await removeChangeSetsForMessage(ctx, message._id)
  await deleteVersions(ctx, message._id)
  if (message.replyQuotes) await removeQuoteLinks(ctx, message._id)
  await ctx.db.delete(message._id)
}

/**
 * Updates freeze watermarks for segments that still have referencing sessions,
 * and garbage-collects any segment whose reference count has reached zero.
 */
export async function releaseSegments(
  ctx: MutationCtx,
  segmentIds: Id<'messageSegments'>[],
) {
  const unique = [...new Set(segmentIds)]
  for (const segmentId of unique) {
    const links = await ctx.db
      .query('sessionSegments')
      .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
      .collect()

    if (links.length === 0) {
      await ctx.scheduler.runAfter(0, internal.sessions._gcSegmentBatch, {
        segmentId,
      })
      continue
    }

    await recomputeSegmentFreeze(ctx, segmentId, links)
  }
}

/** Recomputes `frozenThroughPosition` from remaining join links. */
export async function recomputeSegmentFreeze(
  ctx: MutationCtx,
  segmentId: Id<'messageSegments'>,
  links: Doc<'sessionSegments'>[],
) {
  const segment = await ctx.db.get(segmentId)
  if (!segment) return

  const distinctSessions = new Set(links.map((link) => link.sessionId))
  let nextFreeze: string | undefined

  if (distinctSessions.size > 1) {
    // Only non-tail-owner links constrain what the tail owner may mutate in place.
    const tailOwnerId = links.find((link) => link.upToPosition === undefined)?.sessionId
    for (const link of links) {
      if (link.upToPosition === undefined) continue
      if (tailOwnerId && link.sessionId === tailOwnerId) continue
      if (nextFreeze === undefined || link.upToPosition > nextFreeze) {
        nextFreeze = link.upToPosition
      }
    }
    // Preserve an existing watermark if another session holds an unbounded link.
    if (nextFreeze === undefined) nextFreeze = segment.frozenThroughPosition
  }

  if (segment.frozenThroughPosition !== nextFreeze) {
    await ctx.db.patch(segmentId, { frozenThroughPosition: nextFreeze })
  }
}

/** Deletes an unreferenced segment in bounded batches to stay under Convex caps. */
export async function gcSegmentBatch(
  ctx: MutationCtx,
  segmentId: Id<'messageSegments'>,
) {
  const activeLink = await ctx.db
    .query('sessionSegments')
    .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
    .first()
  if (activeLink) return

  const batch = await ctx.db
    .query('messages')
    .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
    .take(GC_BATCH_SIZE)

  for (const message of batch) {
    await deleteMessageRecords(ctx, message)
  }

  if (batch.length === GC_BATCH_SIZE) {
    const more = await ctx.db
      .query('messages')
      .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
      .first()
    if (more) {
      await ctx.scheduler.runAfter(0, internal.sessions._gcSegmentBatch, {
        segmentId,
      })
      return
    }
  }

  await cleanupSegmentSideTables(ctx, segmentId)
  const segment = await ctx.db.get(segmentId)
  if (segment) await ctx.db.delete(segmentId)
}

async function cleanupSegmentSideTables(
  ctx: MutationCtx,
  segmentId: Id<'messageSegments'>,
) {
  const attachments = await ctx.db
    .query('attachments')
    .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
    .collect()
  for (const attachment of attachments) {
    await Attachments.removeAttachment(ctx, attachment)
  }

  const presentations = await ctx.db
    .query('planPresentations')
    .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
    .collect()
  for (const presentation of presentations) {
    await ctx.db.delete(presentation._id)
  }

  const authors = await ctx.db
    .query('sessionAuthors')
    .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
    .collect()
  const avatars = new Set<Id<'avatars'>>()
  for (const author of authors) {
    if (author.avatarId) avatars.add(author.avatarId)
    await ctx.db.delete(author._id)
  }
  for (const avatarId of avatars) {
    await removeIfUnreferenced(ctx, avatarId)
  }
}
