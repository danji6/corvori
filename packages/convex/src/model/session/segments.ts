import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { SessionSegmentSlice } from '../../validators/segments'
import { releaseSegments } from './segmentGc'

/** A segment slice intersected with a query range. */
export type ClippedSlice = {
  segmentId: Id<'messageSegments'>
  lower?: string
  lowerInclusive: boolean
  upper?: string
  upperInclusive: boolean
}

export type PositionBounds = {
  lower?: string
  lowerInclusive?: boolean
  upper?: string
  upperInclusive?: boolean
}

/** Allocates the initial writable segment and join link for a new session. */
export async function createInitialSegment(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const segmentId = await ctx.db.insert('messageSegments', {
    originSessionId: sessionId,
  })
  await ctx.db.insert('sessionSegments', {
    sessionId,
    segmentId,
    order: 0,
  })
  const segments: SessionSegmentSlice[] = [{ segmentId }]
  return { tailSegmentId: segmentId, segments }
}

/** Returns the ordered segment slices for a session doc, loading join links if absent. */
export async function sessionSlices(
  ctx: QueryCtx,
  session: Pick<Doc<'sessions'>, '_id' | 'segments' | 'tailSegmentId'>,
): Promise<SessionSegmentSlice[]> {
  if (session.segments?.length) return session.segments
  const links = await ctx.db
    .query('sessionSegments')
    .withIndex('by_sessionId_order', (q) => q.eq('sessionId', session._id))
    .collect()
  if (links.length > 0) return links.map(linkToSlice)
  if (session.tailSegmentId) return [{ segmentId: session.tailSegmentId }]
  return []
}

/**
 * Loads the ordered segment slices for a session from the cold `sessionSegments`
 * join table without reading the hot `sessions` document.
 */
export async function getSessionSegments(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<SessionSegmentSlice[]> {
  const links = await ctx.db
    .query('sessionSegments')
    .withIndex('by_sessionId_order', (q) => q.eq('sessionId', sessionId))
    .collect()
  return links.map(linkToSlice)
}

/** Resolves the writable tail segment id for a session. */
export async function requireTailSegmentId(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<Id<'messageSegments'>> {
  const session = await ctx.db.get(sessionId)
  if (!session) error('Session not found', 404)
  if (session.tailSegmentId) return session.tailSegmentId
  const slices = await sessionSlices(ctx, session)
  const tail = slices.at(-1)?.segmentId
  if (!tail) error('Session segments not initialized', 500)
  return tail
}

/** Tests whether a message position falls within a segment slice's bounds. */
export function positionInSlice(
  position: string,
  slice: Pick<SessionSegmentSlice, 'afterPosition' | 'upToPosition' | 'upToExclusive'>,
): boolean {
  if (slice.afterPosition !== undefined && position <= slice.afterPosition) {
    return false
  }
  if (slice.upToPosition !== undefined) {
    if (
      slice.upToExclusive
        ? position >= slice.upToPosition
        : position > slice.upToPosition
    ) {
      return false
    }
  }
  return true
}

/** Finds the slice index making `message` visible in `slices`, or null. */
export function findMessageSlice(
  slices: SessionSegmentSlice[],
  message: Pick<Doc<'messages'>, 'segmentId' | 'position'>,
): { index: number; slice: SessionSegmentSlice } | null {
  for (let index = 0; index < slices.length; index++) {
    const slice = slices[index]
    if (
      slice.segmentId === message.segmentId
      && positionInSlice(message.position, slice)
    ) {
      return { index, slice }
    }
  }
  return null
}

/** Tests whether a session references `segmentId` in any slice. */
export function sessionIncludesSegment(
  slices: SessionSegmentSlice[],
  segmentId: Id<'messageSegments'> | undefined,
): boolean {
  if (!segmentId) return false
  return slices.some((slice) => slice.segmentId === segmentId)
}

/** Intersects a session's segment chain with query position bounds. */
export function clipSlices(
  slices: SessionSegmentSlice[],
  bounds: PositionBounds = {},
): ClippedSlice[] {
  const result: ClippedSlice[] = []
  for (const slice of slices) {
    const clipped = clipSlice(slice, bounds)
    if (clipped) result.push(clipped)
  }
  return result
}

function clipSlice(
  slice: SessionSegmentSlice,
  bounds: PositionBounds,
): ClippedSlice | null {
  let lower = slice.afterPosition
  let lowerInclusive = slice.afterPosition === undefined
  let upper = slice.upToPosition
  let upperInclusive = slice.upToPosition === undefined || !slice.upToExclusive

  if (bounds.lower !== undefined) {
    const boundInc = bounds.lowerInclusive ?? false
    if (lower === undefined || bounds.lower > lower) {
      lower = bounds.lower
      lowerInclusive = boundInc
    } else if (bounds.lower === lower) {
      lowerInclusive = lowerInclusive && boundInc
    }
  }

  if (bounds.upper !== undefined) {
    const boundInc = bounds.upperInclusive ?? true
    if (upper === undefined || bounds.upper < upper) {
      upper = bounds.upper
      upperInclusive = boundInc
    } else if (bounds.upper === upper) {
      upperInclusive = upperInclusive && boundInc
    }
  }

  if (lower !== undefined && upper !== undefined) {
    if (lower > upper) return null
    if (lower === upper && (!lowerInclusive || !upperInclusive)) return null
  }

  return {
    segmentId: slice.segmentId,
    lower,
    lowerInclusive,
    upper,
    upperInclusive,
  }
}

/** Raises a segment's freeze watermark so shared prefix messages stay immutable. */
export async function advanceFreezeWatermark(
  ctx: MutationCtx,
  segmentId: Id<'messageSegments'>,
  position: string,
) {
  const segment = await ctx.db.get(segmentId)
  if (!segment) return
  if (
    segment.frozenThroughPosition === undefined
    || position > segment.frozenThroughPosition
  ) {
    await ctx.db.patch(segmentId, { frozenThroughPosition: position })
  }
}

/**
 * Zero-copy O(1) branching: shares ancestor slices up to `cutoff` (or the
 * source's latest settled position for a full duplicate), raises freeze
 * watermarks, and allocates a fresh writable tail segment for the target.
 */
export async function branchSegments(
  ctx: MutationCtx,
  sourceSession: Doc<'sessions'>,
  targetSessionId: Id<'sessions'>,
  cutoff?: Pick<Doc<'messages'>, 'segmentId' | 'position'>,
): Promise<{ segments: SessionSegmentSlice[]; tailSegmentId: Id<'messageSegments'> }> {
  const sourceSlices = await sessionSlices(ctx, sourceSession)
  const prefixSlices = cutoff
    ? await buildCutoffPrefix(ctx, sourceSlices, cutoff)
    : await buildFullCopyPrefix(ctx, sourceSlices)

  const tailSegmentId = await ctx.db.insert('messageSegments', {
    originSessionId: targetSessionId,
  })
  const segments: SessionSegmentSlice[] = [...prefixSlices, { segmentId: tailSegmentId }]

  await Promise.all(
    segments.map((slice, order) =>
      ctx.db.insert('sessionSegments', {
        sessionId: targetSessionId,
        order,
        ...cleanSlice(slice),
      })
    ),
  )

  return { segments, tailSegmentId }
}

async function buildCutoffPrefix(
  ctx: MutationCtx,
  sourceSlices: SessionSegmentSlice[],
  cutoff: Pick<Doc<'messages'>, 'segmentId' | 'position'>,
): Promise<SessionSegmentSlice[]> {
  const match = findMessageSlice(sourceSlices, cutoff)
  if (!match) error('Message not found in session', 404)

  const prefix: SessionSegmentSlice[] = []
  for (let i = 0; i < match.index; i++) {
    const slice = sourceSlices[i]
    const upToPosition = slice.upToPosition ?? cutoff.position
    prefix.push(cleanSlice({ ...slice, upToPosition }))
    await advanceFreezeWatermark(ctx, slice.segmentId, upToPosition)
  }

  const capped: SessionSegmentSlice = cleanSlice({
    segmentId: match.slice.segmentId,
    afterPosition: match.slice.afterPosition,
    upToPosition: cutoff.position,
  })
  prefix.push(capped)
  await advanceFreezeWatermark(ctx, match.slice.segmentId, cutoff.position)

  return prefix
}

async function findEarliestProcessingPosition(
  ctx: QueryCtx,
  slices: SessionSegmentSlice[],
): Promise<string | undefined> {
  let earliest: string | undefined
  for (const slice of slices) {
    const docs = await ctx.db
      .query('messages')
      .withIndex('by_segmentId_status',
        (q) => q.eq('segmentId', slice.segmentId).eq('status', 'processing'))
      .collect()
    for (const doc of docs) {
      if (!positionInSlice(doc.position, slice)) continue
      if (earliest === undefined || doc.position < earliest) {
        earliest = doc.position
      }
    }
  }
  return earliest
}

async function buildFullCopyPrefix(
  ctx: MutationCtx,
  sourceSlices: SessionSegmentSlice[],
): Promise<SessionSegmentSlice[]> {
  if (sourceSlices.length === 0) return []

  const earliestProcessing = await findEarliestProcessingPosition(ctx, sourceSlices)
  const prefix: SessionSegmentSlice[] = []

  for (const slice of sourceSlices) {
    // Skip slices strictly after an active processing message.
    if (
      earliestProcessing !== undefined
      && slice.afterPosition !== undefined
      && slice.afterPosition >= earliestProcessing
    ) break

    const cappedSlice: SessionSegmentSlice = earliestProcessing !== undefined
        && (slice.upToPosition === undefined || earliestProcessing <= slice.upToPosition)
      ? cleanSlice({
        segmentId: slice.segmentId,
        afterPosition: slice.afterPosition,
        upToPosition: earliestProcessing,
        upToExclusive: true,
      })
      : slice

    const bound = cappedSlice.upToPosition !== undefined && !cappedSlice.upToExclusive
      ? cappedSlice.upToPosition
      : (await findLastMessageInSlice(ctx, cappedSlice))?.position
    if (!bound) {
      if (earliestProcessing !== undefined && cappedSlice !== slice) break
      continue
    }

    prefix.push(
      cleanSlice({
        segmentId: slice.segmentId,
        afterPosition: slice.afterPosition,
        upToPosition: bound,
      }),
    )
    await advanceFreezeWatermark(ctx, slice.segmentId, bound)

    if (earliestProcessing !== undefined && cappedSlice !== slice) break
  }

  return prefix
}

async function findLastMessageInSlice(
  ctx: QueryCtx,
  slice: SessionSegmentSlice,
): Promise<Doc<'messages'> | null> {
  const query = ctx.db
    .query('messages')
    .withIndex('by_segmentId_position', (q) => {
      const base = q.eq('segmentId', slice.segmentId)
      if (slice.afterPosition !== undefined && slice.upToPosition !== undefined) {
        return slice.upToExclusive
          ? base.gt('position', slice.afterPosition).lt('position', slice.upToPosition)
          : base.gt('position', slice.afterPosition).lte('position', slice.upToPosition)
      }
      if (slice.afterPosition !== undefined) {
        return base.gt('position', slice.afterPosition)
      }
      if (slice.upToPosition !== undefined) {
        return slice.upToExclusive
          ? base.lt('position', slice.upToPosition)
          : base.lte('position', slice.upToPosition)
      }
      return base
    })
    .order('desc')

  for await (const row of query) {
    if (row.status !== 'processing') return row
  }

  return null
}

/** Replaces a session's segment chain, syncing join links and releasing dropped segments. */
export async function replaceSessionSegments(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  nextSlices: SessionSegmentSlice[],
  nextTailSegmentId: Id<'messageSegments'>,
) {
  const oldLinks = await ctx.db
    .query('sessionSegments')
    .withIndex('by_sessionId_order', (q) => q.eq('sessionId', sessionId))
    .collect()

  const affectedSegments = new Set<Id<'messageSegments'>>()
  for (const link of oldLinks) {
    affectedSegments.add(link.segmentId)
    await ctx.db.delete(link._id)
  }

  const normalized = nextSlices.map(cleanSlice)
  await Promise.all(
    normalized.map((slice, order) =>
      ctx.db.insert('sessionSegments', {
        sessionId,
        order,
        ...slice,
      })
    ),
  )

  await ctx.db.patch(sessionId, {
    segments: normalized,
    tailSegmentId: nextTailSegmentId,
  })

  if (affectedSegments.size > 0) {
    await releaseSegments(ctx, [...affectedSegments])
  }
}

export function cleanSlice(slice: SessionSegmentSlice): SessionSegmentSlice {
  return {
    segmentId: slice.segmentId,
    ...(slice.afterPosition !== undefined && { afterPosition: slice.afterPosition }),
    ...(slice.upToPosition !== undefined && { upToPosition: slice.upToPosition }),
    ...(slice.upToExclusive && { upToExclusive: true }),
  }
}

function linkToSlice(link: Doc<'sessionSegments'>): SessionSegmentSlice {
  return cleanSlice({
    segmentId: link.segmentId,
    afterPosition: link.afterPosition,
    upToPosition: link.upToPosition,
    upToExclusive: link.upToExclusive,
  })
}
