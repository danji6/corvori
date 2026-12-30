import { replyQuoteFields } from '@cv/core/reply-quote'
import { EXEC_TOOL_PART_TYPE } from '@cv/core/tool-names'
import { isSavedExecResult } from '@cv/core/workspace/exec'
import type { Infer } from 'convex/values'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { authorKey, type ReplyQuote } from '../../validators/messages'
import type { currentSessionArchiveValidator, sessionArchiveValidator } from '../../validators/sessionArchives'
import type { ImportSessionArgs } from '../../validators/sessions'
import { replaceReplyQuotes } from '../chat/quoteLinks'
import { flattenedPartIndex, partAddressAt } from '../chat/replies'
import { insertMessage, listSelectedSegments } from '../messageContents'
import { finalizeMessageParts, messagePreview } from '../messages'
import { portableContextExtra } from '../stream/contextNotes'
import { findUserBySubject } from '../users'
import { exportAuthors, importAuthors, normalizeArchive } from './archiveAuthors'
import { getMember, grantMembership } from './memberships'
import { listMessagesInRange } from './segmentReader'
import { createInitialSegment, sessionSlices } from './segments'
import { resolveTitle } from './title'

export type SessionArchive = Infer<typeof sessionArchiveValidator>
export type CurrentSessionArchive = Infer<typeof currentSessionArchiveValidator>

type ArchiveMessage = CurrentSessionArchive['session']['messages'][number]
type ArchiveQuote = NonNullable<ArchiveMessage['replyQuotes']>[number]
type ArchivedSenders = Awaited<ReturnType<typeof importAuthors>>
type ImportedMessage = Pick<
  Awaited<ReturnType<typeof insertMessage>>,
  'messageId' | 'segments'
>
type ExportMessage = Doc<'messages'> & {
  segments: Doc<'messageContents'>[]
  parts: unknown[]
}
type ExportTargets = Map<
  Id<'messages'>,
  { index: number; segments: ExportMessage['segments'] }
>

export type SessionArchiveExportData = {
  archive: CurrentSessionArchive
  avatars: Array<{
    key: string
    storageId: Id<'_storage'>
  }>
}

export async function exportOne(
  ctx: QueryCtx,
  { sessionId, subject }: { sessionId: Id<'sessions'>; subject: string },
): Promise<SessionArchiveExportData> {
  const user = await findUserBySubject(ctx, subject)
  if (!user) error('Profile not initialized', 409)

  const member = await getMember(ctx, sessionId, user._id)
  if (!member) error('Not found', 404)

  const slices = await sessionSlices(ctx, member.session)
  const messages = (await listMessagesInRange(ctx, slices, { order: 'asc' }))
    .filter((message) => message.type !== 'command')

  const [messagesWithParts, { authors, avatars, authorKeys }] = await Promise.all([
    Promise.all(messages.map(async (message) => {
      const segments = await listSelectedSegments(ctx, message)
      return { ...message, segments, parts: segments.flatMap((segment) => segment.parts) }
    })),
    exportAuthors(ctx, sessionId, messages),
  ])

  const targets: ExportTargets = new Map(messagesWithParts.map(
    ({ _id, segments }, index) => [_id, { index, segments }],
  ))

  return {
    archive: {
      version: 2,
      exportedAt: Date.now(),
      session: {
        title: resolveTitle(member.session.title, messagesWithParts),
        authors,
        messages: messagesWithParts.map((message) =>
          exportMessage(message, authorKeys, targets)
        ),
      },
    },
    avatars,
  }
}

export async function importOne(
  ctx: MutationCtx,
  { payload, subject, avatars }: ImportSessionArgs,
) {
  const user = await findUserBySubject(ctx, subject)
  if (!user) error('Profile not initialized', 409)

  const { authors, messages } = normalizeArchive(payload)
  const imported = messages.map((message) => ({
    ...message,
    parts: sanitizeParts(finalizeMessageParts(message.parts)),
  }))
  const { sessionId, tailSegmentId } = await createImportedSession(ctx, {
    userId: user._id,
    title: payload.session.title.trim() || 'Imported chat',
    preview: messagePreview(imported.at(-1)?.parts ?? []),
  })
  const senders = await importAuthors(ctx, {
    segmentId: tailSegmentId,
    authors,
    avatars,
  })
  await importMessages(ctx, sessionId, tailSegmentId, imported, senders)

  return { sessionId }
}

async function importMessages(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  segmentId: Id<'messageSegments'>,
  messages: ArchiveMessage[],
  senders: ArchivedSenders,
) {
  const imported: ImportedMessage[] = []
  for (
    const { authorKey, extra, parts, replyQuotes: _quotes, ...fields } of messages
  ) {
    const sender = senders.get(authorKey)!
    const result = await insertMessage(
      ctx,
      {
        ...fields,
        sessionId,
        sender,
        extra: extra && 'event' in extra ? { ...extra, participant: sender } : extra,
        status: 'done',
        skipLinkPreviews: true,
      },
      parts,
    )
    imported.push(result)
  }
  for (const [index, message] of messages.entries()) {
    const archived = message.replyQuotes
    if (!archived?.length) continue
    const quotes = await Promise.all(archived.map(async (quote) => ({
      ...readArchiveQuote(quote, senders),
      target: await archiveReplyTarget(ctx, quote, index, messages, imported),
    })))
    await replaceReplyQuotes(
      ctx,
      { _id: imported[index].messageId, segmentId },
      quotes,
    )
  }
}

function readArchiveQuote(
  quote: ArchiveQuote,
  senders: ArchivedSenders,
): ReplyQuote {
  return {
    sender: senders.get(quote.authorKey)!,
    senderName: quote.senderName,
    text: quote.text,
    plainText: quote.plainText,
    rendered: quote.rendered,
  }
}

async function archiveReplyTarget(
  ctx: MutationCtx,
  quote: ArchiveQuote,
  index: number,
  messages: ArchiveMessage[],
  imported: ImportedMessage[],
) {
  const { targetIndex, targetPartIndex, authorKey } = quote
  if (targetIndex === undefined || targetIndex === index) return
  if (authorKey !== messages[targetIndex]?.authorKey) return
  const { messageId, segments } = imported[targetIndex]
  const target = await ctx.db.get(messageId)
  if (!target) return
  const part = targetPartIndex === undefined ? undefined : partAddressAt(
    segments.map((parts, segmentIndex) => ({ parts, segmentIndex })),
    targetPartIndex,
  )
  return {
    id: target._id,
    creationTime: target._creationTime,
    position: target.position,
    ...(part && { part }),
  }
}

type ImportedSession = {
  userId: Id<'users'>
  title: string
  preview?: string
}

async function createImportedSession(
  ctx: MutationCtx,
  { userId, title, preview }: ImportedSession,
) {
  const now = Date.now()
  const sessionId = await ctx.db.insert('sessions', {
    ownerId: userId,
    title,
    lastMessageAt: now,
    lastMessagePreview: preview,
  })

  const { tailSegmentId, segments } = await createInitialSegment(ctx, sessionId)
  await ctx.db.patch(sessionId, { tailSegmentId, segments })

  await grantMembership(ctx, {
    sessionId,
    userId,
    role: 'owner',
    groupKey: 'ungrouped',
    lastMessageAt: now,
    title,
  })
  return { sessionId, tailSegmentId }
}

function exportMessage(
  message: ExportMessage,
  authorKeys: Map<string, string>,
  targets: ExportTargets,
) {
  const extra = portableContextExtra(message)
  const quotes = (message.replyQuotes ?? []).map((quote) =>
    archiveQuote(quote, authorKeys, targets)
  )
  return {
    role: message.role,
    type: message.type,
    hidden: message.hidden,
    extra: extra && 'event' in extra ? { ...extra, participant: undefined } : extra,
    parts: sanitizeParts(finalizeMessageParts(message.parts)),
    authorKey: authorKeys.get(authorKey(message.sender))!,
    senderName: message.senderName,
    ...replyQuoteFields(quotes),
    metadata: message.metadata,
  }
}

function archiveQuote(
  quote: ReplyQuote,
  authorKeys: Map<string, string>,
  targets: ExportTargets,
): ArchiveQuote {
  const { sender, target, ...excerpt } = quote
  const source = target && targets.get(target.id)
  return {
    ...excerpt,
    authorKey: authorKeys.get(authorKey(sender))!,
    targetIndex: source?.index,
    targetPartIndex: source && target.part
      && flattenedPartIndex(source.segments, target.part),
  }
}

function sanitizeParts(parts: unknown[]) {
  return parts.map((part) => {
    if (!isRecord(part)) return part
    if (part.type === EXEC_TOOL_PART_TYPE) {
      const { storedExecResults: _stores, ...portable } = part
      return isSavedExecResult(part) ? archiveExecResult(portable) : portable
    }
    if (part.type !== 'file') return part

    const filename = typeof part.filename === 'string' && part.filename.trim()
      ? part.filename.trim()
      : 'attachment'

    return {
      type: 'text',
      text: `[Attachment omitted: ${filename}]`,
    }
  })
}

function archiveExecResult(part: Record<string, unknown>) {
  const { execResultNumber: _number, outputRef: _ref, ...portable } = part
  return {
    ...portable,
    output: JSON.stringify({
      ...archiveResultPreview(part.output),
      status: 'result_unavailable',
      message: 'Saved exec results are available in their original session.',
    }),
  }
}

function archiveResultPreview(output: unknown) {
  if (typeof output !== 'string') return
  try {
    const result: unknown = JSON.parse(output)
    if (!isRecord(result)) return
    const { bytes, preview } = result
    if (typeof bytes === 'number' && typeof preview === 'string') {
      return { bytes, preview }
    }
  } catch {
    // Older or malformed archives can still be imported without a preview.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
