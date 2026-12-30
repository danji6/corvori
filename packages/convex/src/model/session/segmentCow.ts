import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { SessionSegmentSlice } from '../../validators/segments'
import * as Attachments from '../attachments/files'
import { cloneMessageChangeSets } from '../changes/sets'
import { insertQuoteLinks } from '../chat/quoteLinks'
import { repointForCoW as repointMcpOperations } from '../mcp/operations/records'
import { listAllRows } from '../messageContents'
import { copyPresentationParts } from '../planPresentationParts'
import { cloneShellReferences } from '../shell/references'
import { retainContentRowBlobs } from '../storageBlobRefs'
import { cleanSlice, findMessageSlice, replaceSessionSegments, sessionSlices } from './segments'
import { advanceCompletedHistoryRevision } from './state'

/** True when `message` sits outside its segment's freeze watermark and can be mutated in place. */
export async function isMessageMutableInPlace(
  ctx: QueryCtx,
  message: Pick<Doc<'messages'>, 'segmentId' | 'position'>,
): Promise<boolean> {
  const segment = await ctx.db.get(message.segmentId)
  if (!segment) return false
  return (
    segment.frozenThroughPosition === undefined
    || message.position > segment.frozenThroughPosition
  )
}

/**
 * Ensures `message` is mutable in place for `session`. If it lives in a shared
 * or frozen prefix, performs an O(1) 1-message copy-on-write clone into a fresh
 * override segment preserving `message.position`.
 */
export async function ensureWritableMessage(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  message: Doc<'messages'>,
): Promise<{ message: Doc<'messages'>; cloned: boolean }> {
  if (await isMessageMutableInPlace(ctx, message)) {
    return { message, cloned: false }
  }

  const slices = await sessionSlices(ctx, session)
  const match = findMessageSlice(slices, message)
  if (!match) error('Message not found in session', 404)

  const overrideSegmentId = await ctx.db.insert('messageSegments', {
    originSessionId: session._id,
  })
  const clonedMessage = await cloneSingleMessage(
    ctx,
    session._id,
    overrideSegmentId,
    message,
  )

  const spanStart = messageSpanStart(message.position)
  const { left, right } = await splitSliceAroundSpan(
    ctx,
    match.slice,
    spanStart,
    message.position,
  )
  const overrideSlice: SessionSegmentSlice = {
    segmentId: overrideSegmentId,
    upToPosition: message.position,
  }
  const replacement: SessionSegmentSlice[] = [
    ...(left ? [left] : []),
    overrideSlice,
    ...(right ? [right] : []),
  ]

  let nextSlices = [
    ...slices.slice(0, match.index),
    ...replacement,
    ...slices.slice(match.index + 1),
  ]
  let nextTailSegmentId = session.tailSegmentId ?? slices.at(-1)!.segmentId

  // Preserve the writable-tail invariant if the cloned message sat in the tail
  // slice with no unbounded right half remaining (should not happen since tail
  // slices have upToPosition === undefined, so `right` is always unbounded).
  const lastSlice = nextSlices.at(-1)
  if (!lastSlice || lastSlice.upToPosition !== undefined) {
    nextTailSegmentId = await ctx.db.insert('messageSegments', {
      originSessionId: session._id,
    })
    nextSlices = [...nextSlices, { segmentId: nextTailSegmentId }]
  }

  await replaceSessionSegments(ctx, session._id, nextSlices, nextTailSegmentId)
  return { message: clonedMessage, cloned: true }
}

/**
 * Splits frozen slices around `messages` in O(1) with zero copies, hiding them
 * from `session` while leaving sibling branches untouched. Returns the subset
 * of messages that were mutable in place and still need in-place deletion.
 */
export async function detachFrozenMessages(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  messages: Doc<'messages'>[],
): Promise<{ mutable: Doc<'messages'>[]; detached: Doc<'messages'>[] }> {
  const mutable: Doc<'messages'>[] = []
  const frozen: Doc<'messages'>[] = []

  for (const message of messages) {
    if (await isMessageMutableInPlace(ctx, message)) {
      mutable.push(message)
    } else {
      frozen.push(message)
    }
  }

  if (frozen.length === 0) return { mutable, detached: [] }

  let nextSlices = await sessionSlices(ctx, session)
  let nextTailSegmentId = session.tailSegmentId ?? nextSlices.at(-1)!.segmentId

  for (const message of frozen) {
    const match = findMessageSlice(nextSlices, message)
    if (!match) continue
    const spanStart = deleteSpanStart(message.position)
    const { left, right } = await splitSliceAroundSpan(
      ctx,
      match.slice,
      spanStart,
      message.position,
    )
    nextSlices = [
      ...nextSlices.slice(0, match.index),
      ...(left ? [left] : []),
      ...(right ? [right] : []),
      ...nextSlices.slice(match.index + 1),
    ]
  }

  const lastSlice = nextSlices.at(-1)
  if (!lastSlice || lastSlice.upToPosition !== undefined) {
    nextTailSegmentId = await ctx.db.insert('messageSegments', {
      originSessionId: session._id,
    })
    nextSlices = [...nextSlices, { segmentId: nextTailSegmentId }]
  }

  await replaceSessionSegments(ctx, session._id, nextSlices, nextTailSegmentId)
  if (frozen.some((message) => message.status === 'done' && message.contextEligible)) {
    await advanceCompletedHistoryRevision(ctx, session._id)
  }

  return { mutable, detached: frozen }
}

/**
 * Truncates `session` strictly before `cutoffPosition` (or immediately after
 * `cutoffPosition` when `keepAnchor` is true) in O(1), dropping all later
 * slices and attaching a fresh writable tail segment.
 */
export async function truncateFrozenSlicesFrom(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  anchor: Pick<Doc<'messages'>, 'segmentId' | 'position'>,
  keepAnchor = false,
) {
  const slices = await sessionSlices(ctx, session)
  const match = findMessageSlice(slices, anchor)
  if (!match) error('Message not found in session', 404)

  const prefix = slices.slice(0, match.index)
  if (keepAnchor) {
    prefix.push(
      cleanSlice({
        segmentId: match.slice.segmentId,
        afterPosition: match.slice.afterPosition,
        upToPosition: anchor.position,
      }),
    )
  } else {
    const spanStart = deleteSpanStart(anchor.position)
    const { left } = await splitSliceAroundSpan(
      ctx,
      match.slice,
      spanStart,
      anchor.position,
    )
    if (left) prefix.push(left)
  }

  const nextTailSegmentId = await ctx.db.insert('messageSegments', {
    originSessionId: session._id,
  })
  const nextSlices: SessionSegmentSlice[] = [
    ...prefix,
    { segmentId: nextTailSegmentId },
  ]

  await replaceSessionSegments(ctx, session._id, nextSlices, nextTailSegmentId)
  await advanceCompletedHistoryRevision(ctx, session._id)
}

/**
 * Normal messages end with `!2`, while their anchored context notes (`!0!...`)
 * and compaction chips (`!1!...`) sort immediately before them under the same
 * prefix. Splitting at the prefix excludes both the message and its notes.
 */
function messageSpanStart(position: string): string {
  return position.endsWith('!2') ? position.slice(0, -1) : position
}

/**
 * On deletion/truncation, preserve `slot 0` context notes (`!0!...`) in the
 * left slice (matching `releaseAnchoredContextNotes`) while excising `slot 1`
 * compaction chips (`!1!...`) and the message itself (`!2`).
 */
function deleteSpanStart(position: string): string {
  return position.endsWith('!2') ? `${position.slice(0, -1)}1` : position
}

async function sliceHasMessages(
  ctx: QueryCtx,
  slice: SessionSegmentSlice,
): Promise<boolean> {
  const { segmentId, afterPosition, upToPosition, upToExclusive } = slice
  const first = await ctx.db
    .query('messages')
    .withIndex('by_segmentId_position', (q) => {
      const base = q.eq('segmentId', segmentId)
      if (afterPosition !== undefined && upToPosition !== undefined) {
        const lower = base.gt('position', afterPosition)
        return upToExclusive
          ? lower.lt('position', upToPosition)
          : lower.lte('position', upToPosition)
      }
      if (afterPosition !== undefined) return base.gt('position', afterPosition)
      if (upToPosition !== undefined) {
        return upToExclusive
          ? base.lt('position', upToPosition)
          : base.lte('position', upToPosition)
      }
      return base
    })
    .first()
  return first !== null
}

async function splitSliceAroundSpan(
  ctx: QueryCtx,
  slice: SessionSegmentSlice,
  spanStart: string,
  spanEnd: string,
): Promise<{ left?: SessionSegmentSlice; right?: SessionSegmentSlice }> {
  const hasLeft = slice.afterPosition === undefined || slice.afterPosition < spanStart
  const hasRight = slice.upToPosition === undefined || spanEnd < slice.upToPosition

  let left = hasLeft
    ? cleanSlice({
      segmentId: slice.segmentId,
      afterPosition: slice.afterPosition,
      upToPosition: spanStart,
      upToExclusive: true,
    })
    : undefined
  if (left && !(await sliceHasMessages(ctx, left))) {
    left = undefined
  }

  let right = hasRight
    ? cleanSlice({
      segmentId: slice.segmentId,
      afterPosition: spanEnd,
      upToPosition: slice.upToPosition,
      upToExclusive: slice.upToExclusive,
    })
    : undefined
  // Keep unbounded tail slices even when empty; drop empty bounded slices to avoid segment leaks.
  if (
    right && right.upToPosition !== undefined && !(await sliceHasMessages(ctx, right))
  ) {
    right = undefined
  }

  return { left, right }
}

async function cloneSingleMessage(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  targetSegmentId: Id<'messageSegments'>,
  source: Doc<'messages'>,
): Promise<Doc<'messages'>> {
  const {
    _id: sourceId,
    _creationTime: _created,
    segmentId: _oldSegmentId,
    ...fields
  } = source

  const clonedId = await ctx.db.insert('messages', {
    ...fields,
    segmentId: targetSegmentId,
  })

  const attachmentMap = await cloneMessageAttachments(
    ctx,
    sessionId,
    targetSegmentId,
    sourceId,
    clonedId,
  )

  const contentRows = await listAllRows(ctx, sourceId)
  const contentIdMap = new Map<Id<'messageContents'>, Id<'messageContents'>>()
  const presentationIdMap = new Map<Id<'planPresentations'>, Id<'planPresentations'>>()
  for (const row of contentRows) {
    const {
      _id: rowId,
      _creationTime: _rowCreated,
      segmentId: _rowSegmentId,
      messageId: _rowMessageId,
      promptEvaluationId: _evalId,
      ...contentFields
    } = row

    const remapped = Attachments.remapPartAttachmentIds(
      contentFields.parts,
      attachmentMap,
    )
    const plans = await copyPresentationParts(
      ctx,
      source,
      sessionId,
      remapped,
      { targetMessageId: clonedId, segmentId: targetSegmentId, version: row.version },
    )
    for (const [oldPresId, newPresId] of plans.presentationIdMap) {
      presentationIdMap.set(oldPresId, newPresId)
    }

    const hasPendingPreview = contentFields.linkPreviews?.some(
      (entry) => entry.state === 'pending',
    ) ?? false
    const nextGeneration = hasPendingPreview
      ? (contentFields.linkPreviewGeneration ?? 0) + 1
      : contentFields.linkPreviewGeneration
    const nextLinkPreviews = hasPendingPreview && nextGeneration !== undefined
      ? contentFields.linkPreviews?.map((entry) =>
        entry.state === 'pending'
          ? { url: entry.url, state: 'pending' as const, generation: nextGeneration }
          : entry
      )
      : contentFields.linkPreviews

    await retainContentRowBlobs(ctx, {
      parts: plans.parts,
      linkPreviews: nextLinkPreviews,
    })

    const clonedContentId = await ctx.db.insert('messageContents', {
      ...contentFields,
      messageId: clonedId,
      segmentId: targetSegmentId,
      parts: plans.parts,
      ...(nextLinkPreviews !== undefined && { linkPreviews: nextLinkPreviews }),
      ...(nextGeneration !== undefined && { linkPreviewGeneration: nextGeneration }),
    })
    contentIdMap.set(rowId, clonedContentId)

    if (hasPendingPreview && nextGeneration !== undefined) {
      await ctx.scheduler.runAfter(0, internal.actions.messages._loadLinkPreviews, {
        contentId: clonedContentId,
        generation: nextGeneration,
      })
    }
  }

  if (presentationIdMap.size > 0) {
    const plan = await ctx.db
      .query('plans')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .unique()
    const nextPresentationId = plan?.currentPresentationId
      && presentationIdMap.get(plan.currentPresentationId)
    if (plan && nextPresentationId) {
      await ctx.db.patch(plan._id, { currentPresentationId: nextPresentationId })
    }
  }

  await cloneMessageExecResults(
    ctx,
    sessionId,
    targetSegmentId,
    sourceId,
    clonedId,
    contentIdMap,
  )
  await cloneMessageChangeSets(ctx, sourceId, clonedId)
  await cloneShellReferences(ctx, sessionId, targetSegmentId, sourceId, clonedId)
  await repointMcpOperations(ctx, sessionId, sourceId, clonedId, contentIdMap)

  const cloned = (await ctx.db.get(clonedId))!
  if (cloned.replyQuotes) {
    await insertQuoteLinks(ctx, cloned)
  }

  await cloneAnchoredNotes(ctx, source, clonedId, targetSegmentId)
  return cloned
}

async function cloneMessageExecResults(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  targetSegmentId: Id<'messageSegments'>,
  sourceMessageId: Id<'messages'>,
  targetMessageId: Id<'messages'>,
  contentIdMap: Map<Id<'messageContents'>, Id<'messageContents'>>,
) {
  const refs = await ctx.db
    .query('execResults')
    .withIndex('by_messageId_version_call', (q) => q.eq('messageId', sourceMessageId))
    .collect()

  for (const ref of refs) {
    const clonedContentId = contentIdMap.get(ref.contentId)
    if (!clonedContentId) continue
    await ctx.db.insert('execResults', {
      sessionId,
      segmentId: targetSegmentId,
      number: ref.number,
      messageId: targetMessageId,
      contentId: clonedContentId,
      version: ref.version,
      toolCallId: ref.toolCallId,
      cellId: ref.cellId,
      ...(ref.sequence !== undefined && { sequence: ref.sequence }),
      storageId: ref.storageId,
      bytes: ref.bytes,
    })
  }
}

async function cloneMessageAttachments(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  targetSegmentId: Id<'messageSegments'>,
  sourceMessageId: Id<'messages'>,
  targetMessageId: Id<'messages'>,
) {
  const rows = await ctx.db
    .query('attachments')
    .withIndex('by_messageId', (q) => q.eq('messageId', sourceMessageId))
    .collect()

  const map = new Map<Id<'attachments'>, Id<'attachments'>>()
  for (const row of rows) {
    const copyId = await ctx.db.insert('attachments', {
      fileId: row.fileId,
      storageId: row.storageId,
      previewStorageId: row.previewStorageId,
      uploaderId: row.uploaderId,
      sessionId,
      segmentId: targetSegmentId,
      messageId: targetMessageId,
      filename: row.filename,
      mediaType: row.mediaType,
    })
    map.set(row._id, copyId)
  }
  return map
}

async function cloneAnchoredNotes(
  ctx: MutationCtx,
  source: Doc<'messages'>,
  clonedMessageId: Id<'messages'>,
  targetSegmentId: Id<'messageSegments'>,
) {
  const spanStart = messageSpanStart(source.position)
  if (spanStart === source.position) return

  // Captures both slot 0 context notes (`!0!...`) and slot 1 compaction chips (`!1!...`).
  const notes = await ctx.db
    .query('messages')
    .withIndex('by_segmentId_position', (q) =>
      q
        .eq('segmentId', source.segmentId)
        .gte('position', spanStart)
        .lt('position', source.position))
    .collect()

  for (const note of notes) {
    const {
      _id: noteId,
      _creationTime: _created,
      segmentId: _oldSeg,
      extra,
      ...noteFields
    } = note

    const nextExtra =
      extra && 'anchorMessageId' in extra && extra.anchorMessageId === source._id
        ? { ...extra, anchorMessageId: clonedMessageId }
        : extra

    const clonedNoteId = await ctx.db.insert('messages', {
      ...noteFields,
      segmentId: targetSegmentId,
      extra: nextExtra,
    })

    const rows = await listAllRows(ctx, noteId)
    for (const row of rows) {
      const {
        _id: _rowId,
        _creationTime: _rowCreated,
        segmentId: _rowSeg,
        messageId: _rowMsg,
        ...contentFields
      } = row
      await retainContentRowBlobs(ctx, {
        parts: contentFields.parts,
        linkPreviews: contentFields.linkPreviews,
      })
      await ctx.db.insert('messageContents', {
        ...contentFields,
        messageId: clonedNoteId,
        segmentId: targetSegmentId,
      })
    }
  }
}
