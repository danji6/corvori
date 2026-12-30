import { getPage, type IndexKey } from 'convex-helpers/server/pagination'
import type { IndexRange } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import schema from '../../schema'
import type { SessionSegmentSlice } from '../../validators/segments'
import { getAccess } from './memberships'
import { type ClippedSlice, clipSlices, findMessageSlice, getSessionSegments, type PositionBounds, positionInSlice, sessionSlices } from './segments'

type SegmentPageOptions = {
  order: 'asc' | 'desc'
  bounds?: PositionBounds
  maxRows: number
}

/** Reads a bounded page of messages across clipped segment slices via `getPage`. */
export async function readSegmentPage(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
  { order, bounds, maxRows }: SegmentPageOptions,
): Promise<{ page: Doc<'messages'>[]; hasMore: boolean }> {
  const clipped = clipSlices(slices, bounds)
  const ordered = order === 'desc' ? [...clipped].reverse() : clipped
  const page: Doc<'messages'>[] = []

  for (let i = 0; i < ordered.length; i++) {
    const remaining = maxRows - page.length
    if (remaining <= 0) {
      const moreInRest = await hasAnyMessageInSlices(ctx, ordered.slice(i))
      return { page, hasMore: moreInRest }
    }

    const slice = ordered[i]
    const result = await getSlicePage(ctx, slice, order, remaining)
    page.push(...result.page)

    if (result.hasMore) {
      return { page, hasMore: true }
    }
  }

  return { page, hasMore: false }
}

/** Checks whether any message exists beyond `boundary` in the given direction. */
export async function hasMessageBeyond(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
  {
    direction,
    boundary,
    boundaryInclusive = false,
    floor,
    floorInclusive = true,
  }: {
    direction: 'older' | 'newer'
    boundary: string
    boundaryInclusive?: boolean
    floor?: string
    floorInclusive?: boolean
  },
): Promise<boolean> {
  const bounds: PositionBounds = direction === 'older'
    ? {
      lower: floor,
      lowerInclusive: floorInclusive,
      upper: boundary,
      upperInclusive: boundaryInclusive,
    }
    : {
      lower: boundary,
      lowerInclusive: boundaryInclusive,
    }
  const clipped = clipSlices(slices, bounds)
  const ordered = direction === 'older' ? [...clipped].reverse() : clipped
  return hasAnyMessageInSlices(ctx, ordered)
}

async function hasAnyMessageInSlices(
  ctx: QueryCtx,
  slices: ClippedSlice[],
): Promise<boolean> {
  for (const slice of slices) {
    const result = await getSlicePage(ctx, slice, 'asc', 1)
    if (result.page.length > 0) return true
  }
  return false
}

function getSlicePage(
  ctx: QueryCtx,
  slice: ClippedSlice,
  order: 'asc' | 'desc',
  absoluteMaxRows: number,
) {
  const prefix: IndexKey = [slice.segmentId]
  const lowerKey: IndexKey = slice.lower !== undefined
    ? [slice.segmentId, slice.lower]
    : prefix
  const upperKey: IndexKey = slice.upper !== undefined
    ? [slice.segmentId, slice.upper]
    : prefix

  return getPage(ctx, {
    table: 'messages',
    index: 'by_segmentId_position',
    schema,
    order,
    startIndexKey: order === 'desc' ? upperKey : lowerKey,
    startInclusive: order === 'desc' ? slice.upperInclusive : slice.lowerInclusive,
    endIndexKey: order === 'desc' ? lowerKey : upperKey,
    endInclusive: order === 'desc' ? slice.lowerInclusive : slice.upperInclusive,
    absoluteMaxRows,
  })
}

/** Lists context-eligible done messages across clipped slices in chronological order. */
export async function listEligibleHistory(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
  bounds: PositionBounds = {},
): Promise<Doc<'messages'>[]> {
  const clipped = clipSlices(slices, bounds)
  const rows: Doc<'messages'>[] = []

  for (const slice of clipped) {
    const part = await ctx.db
      .query('messages')
      .withIndex('by_segmentId_status_contextEligible_position',
        (q) =>
          applyPositionRange(
            q
              .eq('segmentId', slice.segmentId)
              .eq('status', 'done')
              .eq('contextEligible', true),
            slice,
          ))
      .order('asc')
      .collect()
    rows.push(...part)
  }

  return rows
}

/** Finds the latest message matching `type` and `status` across clipped slices. */
/** Supports both real Convex async iterables and lightweight mock queries. */
function queryRows<T>(
  query: AsyncIterable<T> & { collect(): Promise<T[]> },
): AsyncIterable<T> | Promise<T[]> {
  return typeof (query as Partial<AsyncIterable<T>>)[Symbol.asyncIterator] === 'function'
    ? query
    : query.collect()
}

export async function findLatestByType(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
  {
    type,
    status = 'done',
    bounds,
    order = 'desc',
    predicate,
  }: {
    type: NonNullable<Doc<'messages'>['type']>
    status?: Doc<'messages'>['status']
    bounds?: PositionBounds
    order?: 'asc' | 'desc'
    predicate?: (message: Doc<'messages'>) => boolean | Promise<boolean>
  },
): Promise<Doc<'messages'> | null> {
  const clipped = clipSlices(slices, bounds)
  const ordered = order === 'desc' ? [...clipped].reverse() : clipped

  for (const slice of ordered) {
    const query = ctx.db
      .query('messages')
      .withIndex('by_segmentId_type_status_position', (q) =>
        applyPositionRange(
          q
            .eq('segmentId', slice.segmentId)
            .eq('type', type)
            .eq('status', status),
          slice,
        ))
      .order(order)

    if (!predicate) {
      const hit = await query.first()
      if (hit) return hit
      continue
    }

    for await (const message of await queryRows(query)) {
      if (await predicate(message)) return message
    }
  }

  return null
}

/** Finds the first message across clipped slices matching an optional predicate. */
export async function findFirstMessage(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
  {
    order = 'asc',
    bounds,
    predicate,
  }: {
    order?: 'asc' | 'desc'
    bounds?: PositionBounds
    predicate?: (message: Doc<'messages'>) => boolean | Promise<boolean>
  } = {},
): Promise<Doc<'messages'> | null> {
  const clipped = clipSlices(slices, bounds)
  const ordered = order === 'desc' ? [...clipped].reverse() : clipped

  for (const slice of ordered) {
    const query = ctx.db
      .query('messages')
      .withIndex('by_segmentId_position',
        (q) => applyPositionRange(q.eq('segmentId', slice.segmentId), slice))
      .order(order)

    if (!predicate) {
      const hit = await query.first()
      if (hit) return hit
      continue
    }

    for await (const message of await queryRows(query)) {
      if (await predicate(message)) return message
    }
  }

  return null
}

/** Collects all messages across clipped slices in chronological or reverse order. */
export async function listMessagesInRange(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
  { order = 'asc', bounds }: { order?: 'asc' | 'desc'; bounds?: PositionBounds } = {},
): Promise<Doc<'messages'>[]> {
  const clipped = clipSlices(slices, bounds)
  const ordered = order === 'desc' ? [...clipped].reverse() : clipped
  const rows: Doc<'messages'>[] = []

  for (const slice of ordered) {
    const part = await ctx.db
      .query('messages')
      .withIndex('by_segmentId_position',
        (q) => applyPositionRange(q.eq('segmentId', slice.segmentId), slice))
      .order(order)
      .collect()
    rows.push(...part)
  }

  return rows
}

type UpperRangeBuilder = IndexRange & {
  lt(field: 'position', value: string): IndexRange
  lte(field: 'position', value: string): IndexRange
}

type PositionRangeBuilder = UpperRangeBuilder & {
  gt(field: 'position', value: string): UpperRangeBuilder
  gte(field: 'position', value: string): UpperRangeBuilder
}

/** Applies a `ClippedSlice`'s position bounds onto an index range builder ending in `position`. */
export function applyPositionRange(
  query: PositionRangeBuilder,
  slice: ClippedSlice,
): IndexRange {
  const afterLower: UpperRangeBuilder = slice.lower !== undefined
    ? (slice.lowerInclusive
      ? query.gte('position', slice.lower)
      : query.gt('position', slice.lower))
    : query
  if (slice.upper !== undefined) {
    return slice.upperInclusive
      ? afterLower.lte('position', slice.upper)
      : afterLower.lt('position', slice.upper)
  }
  return afterLower
}

/** Checks whether `message` is visible within `session`'s segment slices. */
export async function canReadSegmentMessage(
  ctx: QueryCtx,
  sessionOrId:
    | Id<'sessions'>
    | SessionSegmentSlice[]
    | Pick<Doc<'sessions'>, '_id' | 'segments' | 'tailSegmentId'>,
  message: Pick<Doc<'messages'>, 'segmentId' | 'position'> | null | undefined,
): Promise<boolean> {
  if (!message) return false
  const slices = Array.isArray(sessionOrId)
    ? sessionOrId
    : typeof sessionOrId === 'string'
    ? await getSessionSegments(ctx, sessionOrId)
    : await sessionSlices(ctx, sessionOrId)
  return findMessageSlice(slices, message) !== null
}

/** Checks whether an attachment is visible within a specific session's slices. */
export async function canReadAttachmentInSession(
  ctx: QueryCtx,
  sessionOrId:
    | Id<'sessions'>
    | Pick<Doc<'sessions'>, '_id' | 'segments' | 'tailSegmentId'>,
  attachment: Doc<'attachments'>,
  preloadedSlices?: SessionSegmentSlice[],
): Promise<boolean> {
  const sessionId = typeof sessionOrId === 'string' ? sessionOrId : sessionOrId._id
  if (!attachment.messageId || !attachment.segmentId) {
    return attachment.sessionId === sessionId
  }
  const message = await ctx.db.get(attachment.messageId)
  return canReadSegmentMessage(ctx, preloadedSlices ?? sessionOrId, message)
}

/**
 * Authorizes attachment reads across shared segments without requiring the
 * caller to pass a `sessionId` (used by global media URL stores).
 */
export async function canReadAttachment(
  ctx: QueryCtx,
  attachment: Doc<'attachments'>,
  userId: Id<'users'>,
  checkSessionAccess?: (sessionId: Id<'sessions'>) => Promise<boolean>,
): Promise<boolean> {
  const hasAccess = checkSessionAccess
    ?? (async (sessionId: Id<'sessions'>) =>
      Boolean(await getAccess(ctx, sessionId, userId)))

  if (!attachment.messageId || !attachment.segmentId) {
    return hasAccess(attachment.sessionId)
  }

  const message = await ctx.db.get(attachment.messageId)
  if (!message || message.segmentId !== attachment.segmentId) return false

  const links = await ctx.db
    .query('sessionSegments')
    .withIndex('by_segmentId', (q) => q.eq('segmentId', attachment.segmentId!))
    .collect()

  const candidateSessions = new Set<Id<'sessions'>>()
  for (const link of links) {
    if (positionInSlice(message.position, link)) {
      candidateSessions.add(link.sessionId)
    }
  }

  for (const sessionId of candidateSessions) {
    if (await hasAccess(sessionId)) return true
  }
  return false
}

/** O(1) lookup of the visible message occupying `position` in `slices`. */
export async function findMessageAtPosition(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
  position: string,
): Promise<Doc<'messages'> | null> {
  for (const slice of slices) {
    if (!positionInSlice(position, slice)) continue
    const doc = await ctx.db
      .query('messages')
      .withIndex('by_segmentId_position',
        (q) => q.eq('segmentId', slice.segmentId).eq('position', position))
      .first()
    if (doc) return doc
  }
  return null
}

/**
 * Resolves a message by ID in `sessionOrSlices`, seamlessly following a CoW
 * clone at the same immutable `position` if the original was replaced.
 */
export async function resolveMessageInSession(
  ctx: QueryCtx,
  sessionOrSlices: Doc<'sessions'> | Id<'sessions'> | SessionSegmentSlice[],
  messageId: Id<'messages'>,
  fallbackPosition?: string,
): Promise<Doc<'messages'> | null> {
  const slices = Array.isArray(sessionOrSlices)
    ? sessionOrSlices
    : typeof sessionOrSlices === 'string'
    ? await getSessionSegments(ctx, sessionOrSlices)
    : await sessionSlices(ctx, sessionOrSlices)

  const doc = await ctx.db.get(messageId)
  if (doc) {
    if (findMessageSlice(slices, doc)) return doc
    const segment = doc.segmentId ? await ctx.db.get(doc.segmentId) : null
    const mayHaveCoWClone = (
      doc.segmentId !== undefined
      && slices.some((slice) => slice.segmentId === doc.segmentId)
    ) || segment?.frozenThroughPosition !== undefined
      || doc.position.includes(`!${doc._id}!`)
    if (mayHaveCoWClone) {
      return findMessageAtPosition(ctx, slices, doc.position)
    }
    return null
  }
  if (fallbackPosition !== undefined) {
    return findMessageAtPosition(ctx, slices, fallbackPosition)
  }
  return null
}
