import { messageFileKey } from '@cv/core/attachments'
import { isMessageContent, matchesPartSelection, partRemovalFilter } from '@cv/core/transcript-parts'
import { isPlanPresentationPart } from '@cv/core/utils/presented-plan'

import type { Doc, Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { DeleteMessageAttachmentArgs, DeleteMessagePartsArgs, DeleteMessagesFromArgs, DeleteWorkGroupArgs, EditMessageArgs, EditMessagePartArgs } from '../../validators/messages'
import * as Attachments from '../attachments/files'
import { deleteLinkPreviewImages } from '../linkPreviews/records'
import { allVersionParts, getSegmentRow, invalidateCompletedHistory, listSelectedSegments, replaceSelectedContent, setSegmentParts } from '../messageContents'
import { hasMessageScript } from '../messages'
import { removePresentationParts } from '../planPresentationParts'
import { getBySession as getPlan } from '../plans'
import { releaseEvaluation } from '../promptEvaluation/records'
import { reserveSegmentEvaluation } from '../promptEvaluation/reserve'
import * as Memberships from '../session/memberships'
import { refreshMessagePreviews } from '../session/messagePreviews'
import { detachFrozenMessages, ensureWritableMessage, isMessageMutableInPlace, truncateFrozenSlicesFrom } from '../session/segmentCow'
import { deleteMessageRecords } from '../session/segmentGc'
import { canReadSegmentMessage, listMessagesInRange } from '../session/segmentReader'
import { findMessageSlice, positionInSlice, requireTailSegmentId, sessionSlices } from '../session/segments'
import { removeDeliveriesForParts } from '../shell/outputDeliveries'
import { releaseStorageBlob } from '../storageBlobRefs'
import { releaseAnchoredContextNotes } from '../stream/contextNotes'
import { collectToolOutputStorageIds } from '../stream/toolOutput'
import { removeExecResultForBlob } from '../workspaceExec/resultRecords'
import { refreshSegmentMentions } from './mentions'
import { assertRangeDeletable, canModerate, requireEditable, requireMessageMutation } from './messageMutationGuards'
import { replaceReplyQuotes } from './quoteLinks'
import { forgetQuotedMessage } from './replies'

export { assertRangeDeletable } from './messageMutationGuards'

/** @returns true when the edit deleted the message. */
export async function editMessage(ctx: AuthMutationCtx, args: EditMessageArgs) {
  const { message: original, session } = await requireMessageMutation(
    ctx,
    args.sessionId,
    args.messageId,
  )
  requireEditable(original)

  if (args.content === undefined) {
    if (!args.removeReplyQuote) error('Message content is required', 400)
    if (!original.replyQuotes?.length) return false
    const { message } = await ensureWritableMessage(ctx, session, original)
    if (await clearReplyQuote(ctx, message)) {
      await invalidateCompletedHistory(ctx, session._id, message)
    }
    return false
  }
  if (!args.content.trim()) {
    await deleteSessionMessages(ctx, session, [original])
    return true
  }

  const { message } = await ensureWritableMessage(ctx, session, original)
  const parts = [{ type: 'text', text: args.content }]

  const segments = await listSelectedSegments(ctx, message)
  const removed = segments.flatMap((segment) => segment.parts)
  await removePresentationParts(ctx, message, removed)
  await deleteToolOutput(ctx, message._id, removed)
  await replaceSelectedContent(ctx, session._id, message, parts)
  if (segments[0]) {
    await refreshSegmentMentions(ctx, session._id, segments[0], parts)
  }
  if (args.removeReplyQuote) await clearReplyQuote(ctx, message)
  await removeUnreferencedAttachmentsForParts(ctx, message._id, removed)

  await reserveSegmentEvaluation(ctx, {
    sessionId: session._id,
    messageId: message._id,
    invokerId: ctx.userId,
    parts,
    version: message.selectedVersion,
    segmentIndex: 0,
  })

  return false
}

/** @returns deletion status and the effective messageId (which may change on CoW). */
export async function editMessagePart(
  ctx: AuthMutationCtx,
  args: EditMessagePartArgs,
): Promise<{ deleted: boolean; messageId: Id<'messages'> }> {
  const { message: original, session } = await requireMessageMutation(
    ctx,
    args.sessionId,
    args.messageId,
  )
  requireEditable(original)

  const originalRow = await getSegmentRow(
    ctx,
    original._id,
    original.selectedVersion,
    args.segmentIndex,
  )
  if (!originalRow) error('Not found', 404)

  const part = originalRow.parts[args.partIndex]
  if (!isEditablePart(part)) error('Part is not editable', 400)

  const { rewriteSource } = args
  if (rewriteSource) {
    verifyRewriteSource(rewriteSource, original, part.text, args.text)
  }
  if (!args.text.trim()) {
    return removeEditedPart(ctx, session, original, args)
  }

  const { message, cloned } = await ensureWritableMessage(ctx, session, original)
  const row = cloned
    ? await getSegmentRow(
      ctx,
      message._id,
      message.selectedVersion,
      args.segmentIndex,
    )
    : originalRow
  if (!row) error('Not found', 404)

  const parts = [...row.parts]
  const {
    evaluationRendered: _rendered,
    evaluationPending: _pending,
    ...edited
  } = part
  parts[args.partIndex] = { ...edited, text: args.text }

  await setSegmentParts(ctx, session._id, message, row, parts)
  await refreshSegmentMentions(ctx, session._id, row, parts)
  if (args.removeReplyQuote) await clearReplyQuote(ctx, message)

  await reserveSegmentEvaluation(ctx, {
    sessionId: session._id,
    messageId: message._id,
    invokerId: ctx.userId,
    parts,
    version: message.selectedVersion,
    segmentIndex: args.segmentIndex,
  })

  return { deleted: false, messageId: message._id }
}

function verifyRewriteSource(
  source: NonNullable<EditMessagePartArgs['rewriteSource']>,
  message: Doc<'messages'>,
  original: string,
  rewrite: string,
) {
  if (source.version !== message.selectedVersion || source.text !== original) {
    error('This message changed. Select the text again.', 409)
  }
  if (hasMessageScript(rewrite)) {
    error(
      'Cannot run scripts on a rewrite. Copy the preview to edit it manually.',
      400,
    )
  }
}

async function removeEditedPart(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
  message: Doc<'messages'>,
  args: EditMessagePartArgs,
) {
  const segments = await listSelectedSegments(ctx, message)
  const outcome = await deleteSelectedParts(
    ctx,
    session,
    message,
    segments,
    partRemovalFilter([args]),
  )
  if (!outcome.deleted && args.removeReplyQuote) {
    await clearReplyQuote(ctx, outcome.message)
  }
  return { deleted: outcome.deleted, messageId: outcome.message._id }
}

/** Clears the quote metadata. Content writes already invalidate history. */
async function clearReplyQuote(ctx: AuthMutationCtx, message: Doc<'messages'>) {
  if (!message.replyQuotes?.length) return false
  await replaceReplyQuotes(ctx, message, [])
  return true
}

/** @returns true when removing the parts deleted the whole message. */
export async function deleteMessageParts(
  ctx: AuthMutationCtx,
  args: DeleteMessagePartsArgs,
): Promise<boolean> {
  const { message, session } = await requireMessageMutation(
    ctx,
    args.sessionId,
    args.messageId,
  )
  const segments = await listSelectedSegments(ctx, message)
  if (args.expected) {
    assertPartSelection(message, segments, args.addresses, args.expected)
  }
  if (!args.from) {
    await assertHistoricalPlanBlocks(ctx, session._id, segments, args.addresses)
  }
  const { deleted } = await deleteSelectedParts(
    ctx,
    session,
    message,
    segments,
    partRemovalFilter(args.addresses, args.from),
  )
  return deleted
}

async function assertHistoricalPlanBlocks(
  ctx: AuthMutationCtx,
  sessionId: Id<'sessions'>,
  segments: Doc<'messageContents'>[],
  addresses: DeleteMessagePartsArgs['addresses'],
) {
  const remove = partRemovalFilter(addresses)
  const selected = segments.flatMap(row =>
    row.parts.filter((_, index) => remove(row.segmentIndex, index)).filter(
      isPlanPresentationPart,
    )
  )
  if (!selected.length) return
  const plan = await getPlan(ctx, sessionId)
  if (selected.some(part => part.presentationId === plan?.currentPresentationId)) {
    error('This plan is still awaiting review', 409)
  }
}

/** Removes a work summary's selected steps in a single transaction. */
export async function deleteWorkGroup(
  ctx: AuthMutationCtx,
  { sessionId, selections }: DeleteWorkGroupArgs,
) {
  const first = selections[0]
  if (!first) error('The work group is empty.', 400)

  const anchor = await requireMessageMutation(ctx, sessionId, first.messageId)
  const seen = new Set<Id<'messages'>>()
  const plans = []

  for (const { messageId, segments } of selections) {
    if (!segments.length || seen.has(messageId)) {
      error('Invalid work group selection.', 400)
    }
    seen.add(messageId)
    const message = messageId === first.messageId
      ? anchor.message
      : await ctx.db.get(messageId)
    if (!message || !(await canReadSegmentMessage(ctx, anchor.session, message))) {
      error('This group has changed. Reopen the menu and try again.', 409)
    }
    assertRangeDeletable(ctx, [message], anchor.session)
    const rows = await listSelectedSegments(ctx, message)
    for (const { addresses, expected } of segments) {
      assertPartSelection(message, rows, addresses, expected)
    }
    const remove = partRemovalFilter(
      segments.flatMap(({ addresses }) => addresses),
    )
    plans.push({ message, rows, remove })
  }

  const deleted: Doc<'messages'>[] = []
  for (const { message, rows, remove } of plans) {
    const freshSession = (await ctx.db.get(sessionId)) ?? anchor.session
    const { deleted: wasDeleted } = await deleteSelectedParts(
      ctx,
      freshSession,
      message,
      rows,
      remove,
      false,
    )
    if (wasDeleted) deleted.push(message)
  }
  if (deleted.length) {
    await refreshMessagePreviews(ctx, sessionId)
  }

  return deleted.map(({ _id }) => _id)
}

/** Removes exactly the file occurrence selected in the transcript. */
export async function deleteMessageAttachment(
  ctx: AuthMutationCtx,
  args: DeleteMessageAttachmentArgs,
): Promise<boolean> {
  const { message, session } = await requireMessageMutation(
    ctx,
    args.sessionId,
    args.messageId,
  )
  const { segmentIndex, partIndex } = args.address
  const segments = await listSelectedSegments(ctx, message)
  const segment = segments.find((row) => row.segmentIndex === segmentIndex)
  const fileKey = segment && messageFileKey(segment.parts[partIndex])

  const selectionMatches = message.selectedVersion === args.expectedVersion
    && segment?.parts.length === args.expectedSegmentPartCount
    && fileKey !== undefined
    && fileKey === args.expectedFileKey
  if (!selectionMatches) {
    error('This attachment has changed. Reopen the menu and try again.', 409)
  }

  const selected: PartRemovalFilter = (seg, part) =>
    seg === segmentIndex && part === partIndex
  const { deleted } = await deleteSelectedParts(
    ctx,
    session,
    message,
    segments,
    selected,
  )
  return deleted
}

type PartRemovalFilter = (segmentIndex: number, partIndex: number) => boolean

function assertPartSelection(
  message: Doc<'messages'>,
  segments: Doc<'messageContents'>[],
  addresses: DeleteMessagePartsArgs['addresses'],
  expected: NonNullable<DeleteMessagePartsArgs['expected']>,
) {
  if (
    !matchesPartSelection(
      message.selectedVersion,
      segments,
      addresses,
      expected,
    )
  ) {
    error('This selection has changed. Reopen the menu and try again.', 409)
  }
}

async function deleteSelectedParts(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
  original: Doc<'messages'>,
  originalSegments: Doc<'messageContents'>[],
  shouldRemove: PartRemovalFilter,
  refreshPreview = true,
): Promise<{ deleted: boolean; message: Doc<'messages'> }> {
  const previewPlans = planPartRemovals(originalSegments, shouldRemove)
  const empty = previewPlans.plans.every(({ kept }) => kept.length === 0)
  const onlyMarkersRemain = previewPlans.removed.length > 0
    && previewPlans.plans.every(({ kept }) => !kept.some(isMessageContent))

  if (empty || onlyMarkersRemain) {
    await deleteSessionMessages(ctx, session, [original], refreshPreview)
    return { deleted: true, message: original }
  }

  const { message, cloned } = await ensureWritableMessage(ctx, session, original)
  const segments = cloned ? await listSelectedSegments(ctx, message) : originalSegments
  const { plans, removed } = planPartRemovals(segments, shouldRemove)

  await removePresentationParts(ctx, message, removed)
  await deleteToolOutput(ctx, message._id, removed)

  await removeDeliveriesForParts(ctx, {
    messageId: message._id,
    version: message.selectedVersion,
    parts: removed,
  })

  for (const { row, kept } of plans) {
    if (kept.length === row.parts.length) continue
    if (kept.length === 0) {
      // Emptied segments are dropped without renumbering the remaining
      // ones (gaps keep later part addresses stable)
      await releaseEvaluation(ctx, row.promptEvaluationId)
      await deleteLinkPreviewImages(ctx, row)
      await ctx.db.delete(row._id)
      await invalidateCompletedHistory(ctx, session._id, message)
    } else {
      await setSegmentParts(ctx, session._id, message, row, kept)
    }
  }

  await removeUnreferencedAttachmentsForParts(ctx, message._id, removed)

  return { deleted: false, message }
}

function planPartRemovals(
  segments: Doc<'messageContents'>[],
  shouldRemove: PartRemovalFilter,
) {
  const removed: unknown[] = []
  const plans = segments.map((row) => {
    const kept = row.parts.filter(
      (_, index) => !shouldRemove(row.segmentIndex, index),
    )
    removed.push(
      ...row.parts.filter((_, index) => shouldRemove(row.segmentIndex, index)),
    )
    return { row, kept }
  })
  return { plans, removed }
}

export async function deleteMessage(
  ctx: AuthMutationCtx,
  args: {
    sessionId: Id<'sessions'>
    messageId: Id<'messages'>
    groupMembers?: Id<'messages'>[]
  },
) {
  const { message, session } = await requireMessageMutation(
    ctx,
    args.sessionId,
    args.messageId,
    {
      allowResetCancellation: !args.groupMembers?.length,
    },
  )
  const selected = [message]
  if (args.groupMembers?.length) {
    const ids = new Set(args.groupMembers)
    ids.delete(message._id)
    for (const id of ids) {
      const member = await ctx.db.get(id)
      if (!member || !(await canReadSegmentMessage(ctx, session, member))) {
        error('This group has changed. Reopen the menu and try again.', 409)
      }
      selected.push(member)
    }
    assertRangeDeletable(ctx, selected, session)
  }
  await deleteSessionMessages(ctx, session, selected)
}

async function deleteSessionMessages(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
  messages: Doc<'messages'>[],
  refreshPreview = true,
) {
  const { mutable, detached } = await detachFrozenMessages(ctx, session, messages)
  const freshSession = detached.length > 0
    ? ((await ctx.db.get(session._id)) ?? session)
    : session

  for (const message of mutable) {
    await deleteMutableMessageDoc(ctx, freshSession, message)
  }
  for (const message of detached) {
    await forgetQuotedMessage(ctx, freshSession, message)
  }
  if (refreshPreview) {
    await refreshMessagePreviews(ctx, session._id)
  }
}

export async function deleteMessagesFrom(
  ctx: AuthMutationCtx,
  args: DeleteMessagesFromArgs,
) {
  const { message, session } = await requireMessageMutation(
    ctx,
    args.sessionId,
    args.messageId,
  )

  if (await Memberships.getActiveStream(ctx, session._id)) {
    error('Session is busy', 409)
  }

  const slices = await sessionSlices(ctx, session)
  const match = findMessageSlice(slices, message)
  if (!match) error('Message not found in session', 404)

  const tailSegmentId = await requireTailSegmentId(ctx, session._id)
  const mutableTail = match.index === slices.length - 1
    && message.segmentId === tailSegmentId
    && (await isMessageMutableInPlace(ctx, message))

  if (mutableTail) {
    const range = await ctx.db
      .query('messages')
      .withIndex('by_segmentId_position',
        (q) => q.eq('segmentId', tailSegmentId).gte('position', message.position))
      .collect()

    assertRangeDeletable(ctx, range, session)

    for (const doc of range) {
      if (doc._id === message._id && args.from) {
        await truncateAnchor(ctx, session, message, args.from)
      } else {
        await deleteMutableMessageDoc(ctx, session, doc)
      }
    }
    await refreshMessagePreviews(ctx, session._id)
    return
  }

  // O(1) slice truncation path for frozen / shared prefixes or pre-tail slices.
  if (await hasProcessingFrom(ctx, slices.slice(match.index), message.position)) {
    error('Message is being processed', 409)
  }

  if (!canModerate(ctx, session)) {
    const range = await listMessagesInRange(ctx, slices, {
      bounds: { lower: message.position, lowerInclusive: true },
    })
    assertRangeDeletable(ctx, range, session)
  }

  if (args.from) {
    const segments = await listSelectedSegments(ctx, message)
    assertPartSelection(message, segments, args.from.addresses, args.from.expected)
    const shouldRemove = partRemovalFilter([], args.from.addresses[0])
    const preview = planPartRemovals(segments, shouldRemove)
    const empty = preview.plans.every(({ kept }) => kept.length === 0)
    const onlyMarkersRemain = preview.removed.length > 0
      && preview.plans.every(({ kept }) => !kept.some(isMessageContent))

    if (empty || onlyMarkersRemain) {
      await truncateFrozenSlicesFrom(ctx, session, message, false)
    } else {
      const { message: target } = await deleteSelectedParts(
        ctx,
        session,
        message,
        segments,
        shouldRemove,
        false,
      )
      const freshSession = (await ctx.db.get(session._id)) ?? session
      await truncateFrozenSlicesFrom(ctx, freshSession, target, true)
    }
  } else {
    await truncateFrozenSlicesFrom(ctx, session, message, false)
  }

  await refreshMessagePreviews(ctx, session._id)
}

/** Trims the selected version from the requested address. */
async function truncateAnchor(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
  message: Doc<'messages'>,
  from: NonNullable<DeleteMessagesFromArgs['from']>,
) {
  const segments = await listSelectedSegments(ctx, message)
  assertPartSelection(message, segments, from.addresses, from.expected)
  const remove = partRemovalFilter([], from.addresses[0])
  return deleteSelectedParts(ctx, session, message, segments, remove, false)
}

async function deleteMutableMessageDoc(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
  message: Doc<'messages'>,
) {
  await invalidateCompletedHistory(ctx, session._id, message)
  await releaseAnchoredContextNotes(ctx, message)
  await forgetQuotedMessage(ctx, session, message)
  await deleteMessageRecords(ctx, message)
}

async function hasProcessingFrom(
  ctx: AuthMutationCtx,
  slices: Awaited<ReturnType<typeof sessionSlices>>,
  fromPosition: string,
) {
  for (const slice of slices) {
    const docs = await ctx.db
      .query('messages')
      .withIndex('by_segmentId_status',
        (q) => q.eq('segmentId', slice.segmentId).eq('status', 'processing'))
      .collect()
    if (
      docs.some((doc) =>
        doc.position >= fromPosition && positionInSlice(doc.position, slice)
      )
    ) {
      return true
    }
  }
  return false
}

async function deleteToolOutput(
  ctx: AuthMutationCtx,
  messageId: Id<'messages'>,
  parts: unknown[],
) {
  for (const storageId of new Set(collectToolOutputStorageIds(parts))) {
    await removeExecResultForBlob(ctx, storageId, messageId)
    await releaseStorageBlob(ctx, storageId)
  }
}

async function removeUnreferencedAttachmentsForParts(
  ctx: AuthMutationCtx,
  messageId: Id<'messages'>,
  removedParts: unknown[],
) {
  const candidates = Attachments.unreferencedAttachmentIds(
    removedParts,
    await allVersionParts(ctx, messageId),
  )
  if (candidates.size === 0) return

  for (const attachmentId of candidates) {
    const attachment = await ctx.db.get(attachmentId as Id<'attachments'>)
    if (attachment && attachment.messageId === messageId) {
      await Attachments.removeAttachment(ctx, attachment)
    }
  }
}

function isEditablePart(part: unknown): part is {
  type: 'text' | 'reasoning'
  text: string
  evaluationRendered?: true
  evaluationPending?: true
} {
  return (
    typeof part === 'object'
    && part !== null
    && 'type' in part
    && (part.type === 'text' || part.type === 'reasoning')
  )
}
