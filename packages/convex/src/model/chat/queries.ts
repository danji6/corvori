import { MESSAGE_WINDOW_BUDGET_BYTES, MESSAGE_WINDOW_MAX_ROWS } from '@cv/core/const'
import { attachmentReplyCount } from '@cv/core/reply-quote'
import { serializedSize } from '@cv/core/utils/size'
import { isSavedExecResult } from '@cv/core/workspace/exec'
import type { PaginationOptions } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import type { TranscriptLinkPreview } from '../../validators/linkPreviews'
import type { MessageMention, MessageWindowArgs } from '../../validators/messages'
import { visibleMessageChangeSet } from '../changes/visibility'
import { transcriptLinkPreviews } from '../linkPreviews/records'
import { getActiveSegmentRow, getSegmentRow, listSegmentsBefore, listSelectedSegments, withParts } from '../messageContents'
import { textFromParts } from '../messages'
import { authorResolver } from '../session/authorProfiles'
import * as Memberships from '../session/memberships'
import { canReadSegmentMessage, findFirstMessage, hasMessageBeyond, readSegmentPage, resolveMessageInSession } from '../session/segmentReader'
import { clipSlices, getSessionSegments, positionInSlice } from '../session/segments'
import { hydrateSegmentDeltas } from '../stream/deltas'
import { hasOutputRef } from '../stream/toolOutput'
import { activeStreamView } from '../stream/view'
import { EMPTY_TRANSCRIPT_PARTS_SIZE, transcriptParts } from './transcriptParts'

const SEGMENT_JOIN_BATCH_SIZE = 16

/** One loaded segment of a window message. */
export type WindowSegment = {
  segmentIndex: number
  parts: unknown[]
  linkPreviews?: TranscriptLinkPreview[]
  mentions?: MessageMention[]
  sizeBytes: number
  /** Placeholder hydrated by the dedicated processing segment query. */
  live?: boolean
}

/** A window message carrying an ascending contiguous slice of its segments. */
export type WindowMessage = Doc<'messages'> & {
  sessionId: Id<'sessions'>
  segments: WindowSegment[]
  /** File count for an attachment-only message, including unloaded segments. */
  attachmentReplyCount?: number
  /** Sum of the loaded segments' serialized sizes. */
  sizeBytes: number
  hasOlderSegments: boolean
  hasNewerSegments: boolean
}

export type MessageWindowRange = NonNullable<MessageWindowArgs['range']>

export type MessagesWindowResult = {
  /** Messages in ascending (oldest-first) order, joined with selected parts. */
  page: WindowMessage[]
  /** Whether messages exist older than the window's lower bound. */
  hasOlder: boolean
  /** Whether messages exist newer than the window's upper bound. */
  hasNewer: boolean
  /** Whether the window is pinned to the newest message (live mode). */
  atTail: boolean
  /** A ranged request hit a limit before reaching the end of its range. */
  hasMoreInRange?: boolean
}

export type ProcessingMessageSegment = {
  messageId: Id<'messages'>
  selectedVersion: number
  segment: WindowSegment
}

/** The bounded mutable tails excluded from the stable message window. */
export async function processingMessageSegments(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
): Promise<ProcessingMessageSegment[]> {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) return []

  const slices = await getSessionSegments(ctx, sessionId)
  const [sliceProcessing, activeStream] = await Promise.all([
    Promise.all(
      slices.map(async (slice) => {
        const docs = await ctx.db
          .query('messages')
          .withIndex('by_segmentId_status',
            (q) => q.eq('segmentId', slice.segmentId).eq('status', 'processing'))
          .collect()
        return docs.filter((doc) => positionInSlice(doc.position, slice))
      }),
    ),
    Memberships.getActiveStream(ctx, sessionId),
  ])

  const seen = new Set<Id<'messages'>>()
  const messages: Doc<'messages'>[] = []
  for (const doc of sliceProcessing.flat()) {
    if (seen.has(doc._id)) continue
    seen.add(doc._id)
    messages.push(doc)
  }
  const streamMessageId = activeStream?.state.processingMessageId
  if (streamMessageId && !seen.has(streamMessageId)) {
    const streamMessage = await ctx.db.get(streamMessageId)
    if (streamMessage?.status === 'processing') {
      messages.push(streamMessage)
    }
  }

  const segments = await Promise.all(
    messages.map(async (message) => {
      const rawRow = message.activeSegmentIndex === undefined
        ? await getActiveSegmentRow(ctx, message)
        : await getSegmentRow(
          ctx,
          message._id,
          message.selectedVersion,
          message.activeSegmentIndex,
        )
      const row = await hydrateSegmentDeltas(ctx, rawRow)
      if (!row) return null
      const parts = transcriptParts(row)
      return {
        messageId: message._id,
        selectedVersion: message.selectedVersion,
        segment: {
          segmentIndex: row.segmentIndex,
          parts,
          ...(row.mentions?.length && { mentions: row.mentions }),
          sizeBytes: serializedSize(parts),
        },
      }
    }),
  )

  return segments.filter((segment) => segment !== null)
}

/** A bounded, reactive slice of a session's messages backed by `getPage`. */
export async function messagesWindow(
  ctx: AuthQueryCtx,
  {
    sessionId,
    anchor,
    direction,
    limit,
    budgetBytes,
    anchorSegment,
    anchorInclusive = true,
    range,
    afterPosition,
  }: MessageWindowArgs,
): Promise<MessagesWindowResult> {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: true }
  }

  const slices = await getSessionSegments(ctx, sessionId)
  if (slices.length === 0) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: true }
  }

  if (range) {
    return readWindowRange(
      ctx,
      sessionId,
      slices,
      range,
      direction,
      limit,
      budgetBytes,
      afterPosition,
    )
  }

  const position = await resolveWindowPosition(
    ctx,
    slices,
    anchor,
    afterPosition,
  )
  if (anchor && position === undefined) {
    return { page: [], hasOlder: false, hasNewer: false, atTail: false }
  }

  const rowCap = Math.min(limit, MESSAGE_WINDOW_MAX_ROWS)
  const budget = budgetBytes === undefined
    ? undefined
    : Math.min(budgetBytes, MESSAGE_WINDOW_BUDGET_BYTES)

  if (direction === 'older') {
    const result = await readSegmentPage(ctx, slices, {
      order: 'desc',
      bounds: {
        lower: afterPosition,
        lowerInclusive: afterPosition === undefined,
        upper: position,
        upperInclusive: anchorInclusive,
      },
      maxRows: rowCap,
    })
    // Rows arrive anchor-first (newest first); join outward, then restore
    // ascending order
    const [{ messages, trimmed }, newerBeyond] = await Promise.all([
      joinSegmentsWithinBudget(ctx, sessionId, result.page, budget, {
        direction: 'older',
        anchorSegment: anchorInclusive ? anchorSegment : undefined,
      }),
      position !== undefined
        ? hasMessageBeyond(ctx, slices, {
          direction: 'newer',
          boundary: position,
          boundaryInclusive: !anchorInclusive,
        })
        : Promise.resolve(false),
    ])
    const page = messages.reverse()
    const hasNewer = newerBeyond || (page.at(-1)?.hasNewerSegments ?? false)

    return {
      page,
      hasOlder: result.hasMore || trimmed || (page[0]?.hasOlderSegments ?? false),
      hasNewer,
      atTail: !hasNewer,
    }
  }

  const result = await readSegmentPage(ctx, slices, {
    order: 'asc',
    bounds: {
      lower: position ?? afterPosition,
      lowerInclusive: position !== undefined
        ? anchorInclusive
        : afterPosition === undefined,
    },
    maxRows: rowCap,
  })
  const [{ messages, trimmed }, olderBeyond] = await Promise.all([
    joinSegmentsWithinBudget(ctx, sessionId, result.page, budget, {
      direction: 'newer',
      anchorSegment: anchorInclusive ? anchorSegment : undefined,
    }),
    position !== undefined
      ? hasMessageBeyond(ctx, slices, {
        direction: 'older',
        boundary: position,
        boundaryInclusive: !anchorInclusive,
        floor: afterPosition,
        floorInclusive: afterPosition === undefined,
      })
      : Promise.resolve(false),
  ])
  const hasOlder = olderBeyond || (messages[0]?.hasOlderSegments ?? false)
  const hasNewer = result.hasMore || trimmed
    || (messages.at(-1)?.hasNewerSegments ?? false)

  return {
    page: messages,
    hasOlder,
    hasNewer,
    atTail: !hasNewer,
  }
}

async function readWindowRange(
  ctx: AuthQueryCtx,
  sessionId: Id<'sessions'>,
  slices: Awaited<ReturnType<typeof getSessionSegments>>,
  range: MessageWindowRange,
  direction: MessageWindowArgs['direction'],
  limit: number,
  budgetBytes: number | undefined,
  afterPosition?: string,
): Promise<MessagesWindowResult> {
  const { lower, upper } = range

  if (afterPosition !== undefined && upper && upper.position <= afterPosition) {
    const newerBeyond = await hasMessageBeyond(ctx, slices, {
      direction: 'newer',
      boundary: afterPosition,
      boundaryInclusive: false,
    })
    return {
      page: [],
      hasOlder: false,
      hasNewer: newerBeyond,
      atTail: !newerBeyond,
      hasMoreInRange: false,
    }
  }

  const effectiveLower = lower
      && (afterPosition === undefined || lower.position > afterPosition)
    ? lower
    : undefined
  const effectiveRange = effectiveLower === lower
    ? range
    : { ...range, lower: undefined }
  const lowerPos = effectiveLower ? effectiveLower.position : afterPosition
  const lowerInclusive = effectiveLower ? true : afterPosition === undefined
  const upperPos = upper?.position
  const includeUpperRow = upper === undefined || upper.segmentIndex > 0
  const older = direction === 'older'
  const maxRows = Math.min(limit, MESSAGE_WINDOW_MAX_ROWS)

  // A partial edge can have no segments in this version. Allow each
  // segmented edge to be skipped without consuming a returned row.
  const boundaryRows = Number((effectiveLower?.segmentIndex ?? 0) > 0)
    + Number((upper?.segmentIndex ?? 0) > 0)

  const result = await readSegmentPage(ctx, slices, {
    order: older ? 'desc' : 'asc',
    bounds: {
      lower: lowerPos,
      lowerInclusive,
      upper: upperPos,
      upperInclusive: includeUpperRow,
    },
    maxRows: maxRows + boundaryRows,
  })

  const budget = Math.min(
    budgetBytes ?? MESSAGE_WINDOW_BUDGET_BYTES,
    MESSAGE_WINDOW_BUDGET_BYTES,
  )

  const { messages, trimmed } = await joinSegmentsWithinBudget(
    ctx,
    sessionId,
    result.page,
    budget,
    { direction, range: effectiveRange, maxRows },
  )

  const page = older ? messages.reverse() : messages
  const first = page[0]
  const last = page.at(-1)
  const hasMoreInRange = result.hasMore || trimmed

  const needOlderCheck = !(older && hasMoreInRange)
    && !(first?.hasOlderSegments ?? false)
    && Boolean(first || effectiveLower)
  const needNewerCheck = !(!older && hasMoreInRange)
    && !(last?.hasNewerSegments ?? false)
    && Boolean(last || upper)

  const [olderBeyond, newerBeyond] = await Promise.all([
    needOlderCheck && (first || effectiveLower)
      ? hasMessageBeyond(ctx, slices, {
        direction: 'older',
        boundary: first ? first.position : effectiveLower!.position,
        boundaryInclusive: !first && (effectiveLower?.segmentIndex ?? 0) > 0,
        floor: afterPosition,
        floorInclusive: afterPosition === undefined,
      })
      : Promise.resolve(false),
    needNewerCheck && (last || upper)
      ? hasMessageBeyond(ctx, slices, {
        direction: 'newer',
        boundary: last ? last.position : upper!.position,
        boundaryInclusive: !last,
      })
      : Promise.resolve(false),
  ])

  const hasOlder = (older && hasMoreInRange) || (first?.hasOlderSegments ?? false)
    || olderBeyond
  const hasNewer = (!older && hasMoreInRange) || (last?.hasNewerSegments ?? false)
    || newerBeyond

  return { page, hasOlder, hasNewer, atTail: !hasNewer, hasMoreInRange }
}

async function resolveWindowPosition(
  ctx: AuthQueryCtx,
  slices: Awaited<ReturnType<typeof getSessionSegments>>,
  anchor: MessageWindowArgs['anchor'],
  afterPosition?: string,
) {
  if (!anchor) return undefined
  let position: string | undefined
  if ('position' in anchor) {
    position = anchor.position
  } else {
    const id = ctx.db.normalizeId('messages', anchor.messageId)
    if (!id) return undefined
    const message = await resolveMessageInSession(ctx, slices, id)
    position = message?.position
  }
  if (position === undefined) return undefined
  if (afterPosition !== undefined && position <= afterPosition) return undefined
  return position
}

function segmentBoundary(
  edge: MessageWindowRange['lower'],
  row: Doc<'messages'>,
): number | undefined {
  if (!edge || edge.position !== row.position) return undefined
  // A segment cursor within a previous version becomes a message boundary.
  if (
    edge.selectedVersion !== undefined
    && edge.selectedVersion !== row.selectedVersion
  ) {
    return 0
  }
  return edge.segmentIndex
}

type SegmentJoinOptions = {
  direction: 'older' | 'newer'
  anchorSegment?: number
  range?: MessageWindowRange
  maxRows?: number
}

type SegmentCandidate =
  | Doc<'messageContents'>
  | {
    messageId: Id<'messages'>
    segmentId?: Id<'messageSegments'>
    version: number
    segmentIndex: number
    parts: unknown[]
    transcriptSizeBytes?: number
  }

type PreparedRow = {
  row: Doc<'messages'>
  activeSegmentIndex: number | undefined
  stableSegments: Doc<'messageContents'>[]
  allSegments: SegmentCandidate[]
  sliced: SegmentCandidate[]
  ordered: SegmentCandidate[]
  skip: boolean
}

type KeptRow = {
  row: Doc<'messages'>
  stableSegments: Doc<'messageContents'>[]
  allSegments: SegmentCandidate[]
  segments: WindowSegment[]
}

/** Loads segment rows and link preview URLs for one batch in parallel. */
async function prepareSegmentBatch(
  ctx: AuthQueryCtx,
  batch: Doc<'messages'>[],
  offset: number,
  { direction, anchorSegment, range }: SegmentJoinOptions,
) {
  const loaded = await Promise.all(
    batch.map((row) => {
      const activeSegmentIndex = row.status === 'processing'
        ? row.activeSegmentIndex
        : undefined
      return activeSegmentIndex === undefined
        ? listSelectedSegments(ctx, row)
        : listSegmentsBefore(ctx, row, activeSegmentIndex)
    }),
  )

  const prepared: PreparedRow[] = batch.map((row, batchIndex) => {
    const activeSegmentIndex = row.status === 'processing'
      ? row.activeSegmentIndex
      : undefined
    const stableSegments = loaded[batchIndex]
    const allSegments: SegmentCandidate[] = activeSegmentIndex === undefined
      ? stableSegments
      : [
        ...stableSegments,
        {
          messageId: row._id,
          segmentId: row.segmentId,
          version: row.selectedVersion,
          segmentIndex: activeSegmentIndex,
          parts: [],
          transcriptSizeBytes: EMPTY_TRANSCRIPT_PARTS_SIZE,
        },
      ]

    // The anchor message may enter the page mid message
    const lower = segmentBoundary(range?.lower, row)
    const upper = segmentBoundary(range?.upper, row)
    const anchor = offset + batchIndex === 0 ? anchorSegment : undefined
    const sliced = allSegments.filter(({ segmentIndex }) => {
      if (lower !== undefined && segmentIndex < lower) return false
      if (upper !== undefined && segmentIndex >= upper) return false
      if (anchor === undefined) return true
      return direction === 'older'
        ? segmentIndex <= anchor
        : segmentIndex >= anchor
    })

    // A version change may leave a segment boundary outside the current version.
    const outOfRange = sliced.length === 0 && (lower !== undefined || upper !== undefined)
    const includesEmptyMessage = allSegments.length === 0
      && (lower === undefined || lower === 0)
      && (upper === undefined || upper > 0)

    const ordered = direction === 'older' ? [...sliced].reverse() : sliced
    return {
      row,
      activeSegmentIndex,
      stableSegments,
      allSegments,
      sliced,
      ordered,
      skip: outOfRange && !includesEmptyMessage,
    }
  })

  const previewTargets: Doc<'messageContents'>[] = []
  for (const item of prepared) {
    if (item.skip) continue
    for (const segment of item.ordered) {
      if ('linkPreviews' in segment && segment.linkPreviews) {
        previewTargets.push(segment)
      }
    }
  }

  const previewsBySegment = new Map<
    SegmentCandidate,
    TranscriptLinkPreview[] | undefined
  >()
  if (previewTargets.length > 0) {
    const resolved = await Promise.all(
      previewTargets.map((segment) => transcriptLinkPreviews(ctx, segment.linkPreviews)),
    )
    for (const [index, segment] of previewTargets.entries()) {
      previewsBySegment.set(segment, resolved[index])
    }
  }

  return { prepared, previewsBySegment }
}

/** Finalizes kept rows, resolving change-set visibility in parallel. */
async function materializeKeptRows(
  ctx: AuthQueryCtx,
  sessionId: Id<'sessions'>,
  kept: KeptRow[],
): Promise<WindowMessage[]> {
  const changeSets = await Promise.all(
    kept.map(({ row }) =>
      row.hasChanges
        ? visibleMessageChangeSet(ctx, row._id, row.selectedVersion)
        : Promise.resolve(null)
    ),
  )

  return kept.map((item, index) => {
    const { row, stableSegments, allSegments, segments } = item
    const minLoaded = segments[0].segmentIndex
    const maxLoaded = segments[segments.length - 1].segmentIndex
    // The stored flag can outlive a capture or refer to another version.
    const changeSet = changeSets[index]
    return {
      ...row,
      sessionId,
      ...(row.hasChanges && { hasChanges: changeSet !== null }),
      segments,
      attachmentReplyCount: attachmentReplyCount(
        stableSegments.map(({ parts }) => parts),
      ),
      sizeBytes: segments.reduce((sum, segment) => sum + segment.sizeBytes, 0),
      hasOlderSegments: allSegments.some(
        (segment) => segment.segmentIndex < minLoaded,
      ),
      hasNewerSegments: allSegments.some(
        (segment) => segment.segmentIndex > maxLoaded,
      ),
    }
  })
}

/**
 * Joins rows with their selected segments, stopping once the accumulated size
 * passes the budget. Always yields at least one segment.
 */
export async function joinSegmentsWithinBudget(
  ctx: AuthQueryCtx,
  sessionId: Id<'sessions'>,
  rows: Doc<'messages'>[],
  budget: number | undefined,
  options: SegmentJoinOptions,
): Promise<{ messages: WindowMessage[]; trimmed: boolean }> {
  const { direction, maxRows } = options
  const messages: WindowMessage[] = []
  let total = 0
  let loadedCount = 0

  const exhausted = () => budget !== undefined && loadedCount > 0 && total >= budget

  for (let offset = 0; offset < rows.length; offset += SEGMENT_JOIN_BATCH_SIZE) {
    if (exhausted()) return { messages, trimmed: true }

    const batch = rows.slice(offset, offset + SEGMENT_JOIN_BATCH_SIZE)
    const { prepared, previewsBySegment } = await prepareSegmentBatch(
      ctx,
      batch,
      offset,
      options,
    )

    const kept: KeptRow[] = []
    let trimmed = false

    for (const item of prepared) {
      if (exhausted()) {
        trimmed = true
        break
      }
      if (item.skip) continue
      if (maxRows !== undefined && messages.length + kept.length >= maxRows) {
        trimmed = true
        break
      }

      // The message doc itself also counts towards the budget
      total += serializedSize(item.row)

      const loaded: WindowSegment[] = []
      let partial = false
      for (const segment of item.ordered) {
        if (exhausted()) {
          partial = true
          break
        }
        const parts = transcriptParts(segment)
        const linkPreviews = previewsBySegment.get(segment)
        const mentions = 'mentions' in segment && segment.mentions?.length
          ? segment.mentions
          : undefined
        const partsBytes = segment.transcriptSizeBytes ?? serializedSize(parts)
        const sizeBytes = partsBytes + (linkPreviews ? serializedSize(linkPreviews) : 0)
        loaded.push({
          segmentIndex: segment.segmentIndex,
          parts,
          sizeBytes,
          ...(linkPreviews && { linkPreviews }),
          ...(mentions && { mentions }),
          ...(segment.segmentIndex === item.activeSegmentIndex && {
            live: true,
          }),
        })
        total += sizeBytes
        loadedCount++
      }

      if (loaded.length === 0 && item.sliced.length > 0) {
        // Budget ran out before any segment of this message fit
        trimmed = true
        break
      }

      const ascending = direction === 'older' ? loaded.reverse() : loaded
      const segments = ascending.length > 0
        ? ascending
        : [{ segmentIndex: 0, parts: [], sizeBytes: 0 }]

      kept.push({
        row: item.row,
        stableSegments: item.stableSegments,
        allSegments: item.allSegments,
        segments,
      })

      if (partial) {
        trimmed = true
        break
      }
    }

    if (kept.length > 0) {
      messages.push(...(await materializeKeptRows(ctx, sessionId, kept)))
    }
    if (trimmed) return { messages, trimmed: true }
  }

  return { messages, trimmed: false }
}

type SearchCursor = { s: number; c: string | null }

function decodeSearchCursor(cursor: string | null): SearchCursor {
  if (!cursor) return { s: 0, c: null }
  try {
    const parsed = JSON.parse(cursor) as Partial<SearchCursor>
    if (
      typeof parsed.s === 'number'
      && Number.isInteger(parsed.s)
      && parsed.s >= 0
      && (typeof parsed.c === 'string' || parsed.c === null)
    ) {
      return { s: parsed.s, c: parsed.c }
    }
  } catch {
    // Fall back to starting from the first slice.
  }
  return { s: 0, c: null }
}

function encodeSearchCursor(sliceIndex: number, innerCursor: string | null): string {
  return JSON.stringify({ s: sliceIndex, c: innerCursor })
}

export type MessageSearchResult = {
  _id: Id<'messages'>
  _creationTime: number
  /** Which segment of the message matched (for seek anchoring). */
  segmentIndex: number
  role: Doc<'messages'>['role']
  sender: Doc<'messages'>['sender']
  senderName: Doc<'messages'>['senderName']
  avatarId?: Id<'avatars'>
  text: string
}

export async function searchMessages(
  ctx: AuthQueryCtx,
  {
    sessionId,
    term,
    afterPosition,
    paginationOpts,
  }: {
    sessionId: Id<'sessions'>
    term: string
    afterPosition?: string
    paginationOpts: PaginationOptions
  },
) {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access || !term.trim()) {
    return { page: [], isDone: true, continueCursor: '' }
  }

  const slices = await getSessionSegments(ctx, sessionId)
  const clipped = clipSlices(
    slices,
    afterPosition !== undefined
      ? { lower: afterPosition, lowerInclusive: false }
      : {},
  )
  if (clipped.length === 0) {
    return { page: [], isDone: true, continueCursor: '' }
  }

  // Single-slice fast path (all unbranched sessions & unpromoted side chats).
  if (clipped.length === 1) {
    const slice = clipped[0]
    const result = await ctx.db
      .query('messageContents')
      .withSearchIndex('search_contents',
        (q) => q.search('searchText', term).eq('segmentId', slice.segmentId))
      .paginate(paginationOpts)

    const page = await filterSearchHits(ctx, sessionId, result.page, slice)
    return { ...result, page }
  }

  // Multi-slice path: walk newest-first using an opaque composite cursor so
  // Convex's single `.paginate()` per query rule is always respected.
  const ordered = [...clipped].reverse()
  const { s: sliceIndex, c: innerCursor } = decodeSearchCursor(paginationOpts.cursor)
  if (sliceIndex >= ordered.length) {
    return { page: [], isDone: true, continueCursor: '' }
  }

  const slice = ordered[sliceIndex]
  const result = await ctx.db
    .query('messageContents')
    .withSearchIndex('search_contents',
      (q) => q.search('searchText', term).eq('segmentId', slice.segmentId))
    .paginate({ ...paginationOpts, cursor: innerCursor })

  const page = await filterSearchHits(ctx, sessionId, result.page, slice)
  const hasMoreSlices = sliceIndex + 1 < ordered.length
  const isDone = result.isDone && !hasMoreSlices
  const continueCursor = isDone
    ? ''
    : result.isDone
    ? encodeSearchCursor(sliceIndex + 1, null)
    : encodeSearchCursor(sliceIndex, result.continueCursor)

  return { page, isDone, continueCursor }
}

async function filterSearchHits(
  ctx: AuthQueryCtx,
  sessionId: Id<'sessions'>,
  rows: Doc<'messageContents'>[],
  slice: ReturnType<typeof clipSlices>[number],
) {
  // Hits on non-selected versions or outside slice bounds are dropped.
  const resolveProfile = authorResolver(ctx, sessionId)
  const hits = await Promise.all(
    rows.map(async (row) => {
      const message = await ctx.db.get(row.messageId)
      if (
        !message
        || row.version !== message.selectedVersion
        || !positionInSlice(message.position, {
          afterPosition: slice.lower,
          upToPosition: slice.upper,
          upToExclusive: slice.upper !== undefined && !slice.upperInclusive,
        })
      ) return null
      const profile = await resolveProfile(message.sender)
      return toSearchResult(message, row, profile?.avatarId)
    }),
  )
  return hits.filter((hit): hit is MessageSearchResult => hit !== null)
}

function toSearchResult(
  message: Doc<'messages'>,
  row: Doc<'messageContents'>,
  avatarId: Id<'avatars'> | undefined,
): MessageSearchResult {
  return {
    _id: message._id,
    _creationTime: message._creationTime,
    segmentIndex: row.segmentIndex,
    role: message.role,
    sender: message.sender,
    senderName: message.senderName,
    avatarId,
    text: row.searchText ?? '',
  }
}

export async function listFirstHumanMessage(
  ctx: AuthQueryCtx,
  {
    sessionId,
    afterPosition,
  }: { sessionId: Id<'sessions'>; afterPosition?: string },
) {
  await Memberships.requireAccess(ctx, sessionId, ctx.userId)
  const slices = await getSessionSegments(ctx, sessionId)

  const message = await findFirstMessage(ctx, slices, {
    order: 'asc',
    bounds: afterPosition !== undefined
      ? { lower: afterPosition, lowerInclusive: false }
      : {},
    predicate: (candidate) => {
      const isHuman = candidate.sender.type === 'user'
        || (candidate.sender.type === 'archived' && candidate.role === 'user')
      if (!isHuman) return false
      return (
        candidate.type !== 'command'
        && candidate.type !== 'contextReset'
        && candidate.type !== 'presence'
        && candidate.type !== 'sideChat'
      )
    },
  })
  if (!message) return null

  const joined = await withParts(ctx, message)

  return textFromParts(joined.parts)
}

export async function getActiveStream(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null
  return activeStreamView(await Memberships.getActiveStream(ctx, sessionId))
}

export async function getToolOutputUrl(
  ctx: AuthQueryCtx,
  {
    sessionId,
    messageId,
    toolCallId,
  }: { sessionId: Id<'sessions'>; messageId: Id<'messages'>; toolCallId: string },
) {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null

  const message = await ctx.db.get(messageId)
  if (!message || !(await canReadSegmentMessage(ctx, sessionId, message))) {
    return null
  }

  const joined = await withParts(ctx, message)
  const part = joined.parts.find(
    (candidate) =>
      hasOutputRef(candidate) && !isSavedExecResult(candidate)
      && (candidate as { toolCallId?: string }).toolCallId === toolCallId,
  )
  if (!part || !hasOutputRef(part)) return null

  return ctx.storage.getUrl(part.outputRef)
}
