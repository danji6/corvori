import { replyQuotesFor } from '@cv/core/reply-quote'

import type { Doc, Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import { type AuthMutationCtx } from '../../functions'
import * as Attachments from '../attachments/files'
import { replaceReplyQuotes } from '../chat/quoteLinks'
import { remapReplyQuote } from '../chat/replies'
import { insertMessage, withParts } from '../messageContents'
import { finalizeMessageParts, notACommandChip } from '../messages'
import { copyPresentationParts } from '../planPresentationParts'
import { getBySession as getPlan, upsert as upsertPlan } from '../plans'
import { contextNoteMatchesVersion, portableContextExtra } from '../stream/contextNotes'
import { duplicateAuthorProfiles } from './authorProfileLifecycle'
import { assertSessionsIdle, sessionFamilies } from './folderTransitionSessions'
import { getActiveStream, grantMembership, requireOwner } from './memberships'
import { previewForMessage } from './messagePreviews'
import { getState, patchState } from './state'

export type SessionCopyOptions = {
  sessionId: Id<'sessions'>
  /** Inclusive cutoff message. Omit to copy the full session. */
  upToMessageId?: Id<'messages'>
  /** Explicit title override; when omitted, appends titleSuffix to source title. */
  title?: string
  /** Suffix appended when title is omitted (defaults to '(copy)'). */
  titleSuffix?: string
  /** Hide the created session from the left sidebar (e.g. for side chats). */
  hidden?: boolean
  /** Allow copying from a settled cutoff during an active stream (no file copy). */
  allowBusy?: boolean
  /** Persist branchedFrom lineage metadata on the new session. */
  recordBranchOrigin?: boolean
  /** Carry over the source session's current plan (defaults to true). */
  copyPlan?: boolean
  /** Carry over the source session's environment variables (defaults to true). */
  copyEnvironment?: boolean
}

type CopyFilesOption = { token: string }

/**
 * Deep copies a conversation (or a prefix up to a cutoff message) into a fresh
 * session owned by the caller.
 *
 * Blobs are shared by reference with the source, which is safe because
 * attachment removal is refcount-aware. Large offloaded tool outputs keep
 * pointing at the source's blob and fall back to their preview if the source
 * deletes them.
 */
export async function copySession(
  ctx: AuthMutationCtx,
  options: SessionCopyOptions,
  files?: CopyFilesOption,
) {
  const { sessionId } = options
  const { session, family } = await assertCopyAllowed(
    ctx,
    sessionId,
    files,
    options.allowBusy ?? false,
  )
  const cutoff = await resolveCutoffMessage(ctx, sessionId, options.upToMessageId)
  const transcript = await loadMessagesToCopy(ctx, sessionId, cutoff)
  const now = Date.now()
  const newTitle = resolveCopyTitle(session, options.title, options.titleSuffix)
  const previews = resolvePreviews(
    session,
    cutoff,
    transcript.copied,
    transcript.partsByMessage,
  )

  const newSessionId = await ctx.db.insert('sessions', {
    ownerId: ctx.userId,
    ...(files && { sessionFilesPending: true }),
    ...(options.recordBranchOrigin && cutoff && {
      branchedFrom: { sessionId, messageId: cutoff._id },
    }),
    folderId: session.folderId,
    title: newTitle,
    activeAgentId: session.activeAgentId,
    ...(session.model ? { model: session.model } : {}),
    reasoningEffort: session.reasoningEffort,
    mode: session.mode,
    // A copy starts enabled even when its source was disabled
    settings: session.settings
      ? { ...session.settings, disabled: undefined }
      : undefined,
    lastMessageAt: now,
    ...previews,
  })

  await copySessionResources(ctx, sessionId, newSessionId, options)
  const attachments = await copyReferencedAttachments(
    ctx,
    sessionId,
    newSessionId,
    transcript.referencedAttachmentIds,
  )
  const remapSender = await duplicateAuthorProfiles(ctx, sessionId, newSessionId)

  await grantMembership(ctx, {
    sessionId: newSessionId,
    userId: ctx.userId,
    role: 'owner',
    ...((files || options.hidden) && { hidden: true }),
    groupKey: session.folderId ?? 'ungrouped',
    lastMessageAt: now,
    title: newTitle,
  })

  await copyTranscriptMessages(ctx, {
    newSessionId,
    copied: transcript.copied,
    partsByMessage: transcript.partsByMessage,
    attachmentMap: attachments.attachmentMap,
    attachmentsByMessage: attachments.attachmentsByMessage,
    remapSender,
  })

  if (files) {
    const operationId = await ctx.db.insert('sessionFileOperations', {
      kind: 'duplicate',
      sessionId: newSessionId,
      sourceId: sessionId,
      sessionIds: family.map((entry) => entry._id),
      token: files.token,
      nextAttemptAt: now + 60_000,
    })
    return { sessionId: newSessionId, operationId }
  }
  return { sessionId: newSessionId }
}

/** Duplicates an entire session into a fresh owned copy. */
export async function duplicate(
  ctx: AuthMutationCtx,
  args: { sessionId: Id<'sessions'>; title?: string },
  files?: CopyFilesOption,
) {
  return copySession(ctx, { ...args, titleSuffix: '(copy)' }, files)
}

/** Branches a session up to and including a settled message. */
export async function branch(
  ctx: AuthMutationCtx,
  args: {
    sessionId: Id<'sessions'>
    upToMessageId: Id<'messages'>
    title?: string
  },
  files?: CopyFilesOption,
) {
  return copySession(
    ctx,
    {
      ...args,
      titleSuffix: '(branch)',
      recordBranchOrigin: true,
    },
    files,
  )
}

async function assertCopyAllowed(
  ctx: AuthMutationCtx,
  sessionId: Id<'sessions'>,
  files: CopyFilesOption | undefined,
  allowBusy: boolean,
) {
  const { session } = await requireOwner(ctx, sessionId, ctx.userId)
  if (session.contextLock) error('Folder sources are being updated', 409)
  if (session.sessionFilesPending) error('Session files are being copied', 409)
  if (session.parent) error('Sub-agent sessions cannot be duplicated', 409)

  const mustBeIdle = Boolean(files) || !allowBusy
  if (mustBeIdle && (await getActiveStream(ctx, sessionId))) {
    error('Session is busy', 409)
  }

  const family = files ? await sessionFamilies(ctx, [session]) : []
  if (files) {
    await assertSessionsIdle(ctx, family)
    await ctx.db.patch(sessionId, { contextLock: files.token })
  }
  return { session, family }
}

async function resolveCutoffMessage(
  ctx: AuthMutationCtx,
  sessionId: Id<'sessions'>,
  upToMessageId: Id<'messages'> | undefined,
) {
  if (!upToMessageId) return undefined
  const cutoff = await ctx.db.get(upToMessageId)
  if (!cutoff || cutoff.sessionId !== sessionId) {
    error('Message not found', 404)
  }
  if (cutoff.type === 'command' || cutoff.hidden) {
    error('This message cannot be branched', 400)
  }
  if (cutoff.status === 'processing') {
    error('Wait for this message to finish before branching', 409)
  }
  return cutoff
}

function resolveCopyTitle(
  session: Doc<'sessions'>,
  title?: string,
  titleSuffix = '(copy)',
) {
  const explicit = title?.trim()
  if (explicit) return explicit
  const base = session.title || session.firstMessagePreview || 'New chat'
  return titleSuffix ? `${base} ${titleSuffix}` : base
}

async function loadMessagesToCopy(
  ctx: AuthMutationCtx,
  sessionId: Id<'sessions'>,
  cutoff: Doc<'messages'> | undefined,
) {
  const messages = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_position', (q) =>
      cutoff
        ? q.eq('sessionId', sessionId).lte('position', cutoff.position)
        : q.eq('sessionId', sessionId))
    .filter(notACommandChip)
    .order('asc')
    .collect()

  const copied: Doc<'messages'>[] = []
  const partsByMessage = new Map<Id<'messages'>, unknown[]>()
  const referencedAttachmentIds = new Set<string>()
  for (const message of messages) {
    if (message.status === 'processing') continue
    if (!(await contextNoteMatchesVersion(ctx, message))) continue
    copied.push(message)
    const { parts } = await withParts(ctx, message)
    partsByMessage.set(message._id, parts)
    for (const id of Attachments.referencedAttachmentIds(parts)) {
      referencedAttachmentIds.add(id)
    }
  }
  return { copied, partsByMessage, referencedAttachmentIds }
}

function resolvePreviews(
  session: Doc<'sessions'>,
  cutoff: Doc<'messages'> | undefined,
  copied: Doc<'messages'>[],
  partsByMessage: Map<Id<'messages'>, unknown[]>,
) {
  if (!cutoff) {
    return {
      firstMessagePreview: session.firstMessagePreview,
      lastMessagePreview: session.lastMessagePreview,
    }
  }

  let firstMessagePreview: string | undefined
  let lastMessagePreview: string | undefined
  for (const message of copied) {
    const parts = partsByMessage.get(message._id) ?? []
    const preview = previewForMessage(message, parts)
    if (!preview) continue
    if (firstMessagePreview === undefined) firstMessagePreview = preview
    lastMessagePreview = preview
  }
  return { firstMessagePreview, lastMessagePreview }
}

async function copySessionResources(
  ctx: AuthMutationCtx,
  sourceId: Id<'sessions'>,
  targetId: Id<'sessions'>,
  options: Pick<SessionCopyOptions, 'copyPlan' | 'copyEnvironment'>,
) {
  const links = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sourceId))
    .collect()
  for (const link of links) {
    await ctx.db.insert('sessionAgents', {
      sessionId: targetId,
      agentId: link.agentId,
      addedBy: ctx.userId,
    })
  }

  if (options.copyPlan !== false) {
    const plan = await getPlan(ctx, sourceId)
    if (plan) {
      await upsertPlan(ctx, targetId, plan.content, {
        status: plan.status,
        dirty: plan.dirty,
      })
    }
  }

  if (options.copyEnvironment !== false) {
    const state = await getState(ctx, sourceId)
    if (state?.environment) {
      await patchState(ctx, targetId, { environment: state.environment })
    }
  }
}

async function copyReferencedAttachments(
  ctx: AuthMutationCtx,
  sourceId: Id<'sessions'>,
  targetId: Id<'sessions'>,
  referencedAttachmentIds: Set<string>,
) {
  const oldAttachments = await ctx.db
    .query('attachments')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sourceId))
    .collect()

  const attachmentMap = new Map<Id<'attachments'>, Id<'attachments'>>()
  const attachmentsByMessage = new Map<Id<'messages'>, Id<'attachments'>[]>()

  for (const attachment of oldAttachments) {
    if (!referencedAttachmentIds.has(attachment._id)) continue
    const copyId = await ctx.db.insert('attachments', {
      fileId: attachment.fileId,
      storageId: attachment.storageId,
      previewStorageId: attachment.previewStorageId,
      uploaderId: attachment.uploaderId,
      sessionId: targetId,
      filename: attachment.filename,
      mediaType: attachment.mediaType,
    })
    attachmentMap.set(attachment._id, copyId)
    if (attachment.messageId) {
      const existing = attachmentsByMessage.get(attachment.messageId) ?? []
      existing.push(copyId)
      attachmentsByMessage.set(attachment.messageId, existing)
    }
  }

  return { attachmentMap, attachmentsByMessage }
}

type CopyTranscriptArgs = {
  newSessionId: Id<'sessions'>
  copied: Doc<'messages'>[]
  partsByMessage: Map<Id<'messages'>, unknown[]>
  attachmentMap: Map<Id<'attachments'>, Id<'attachments'>>
  attachmentsByMessage: Map<Id<'messages'>, Id<'attachments'>[]>
  remapSender: Awaited<ReturnType<typeof duplicateAuthorProfiles>>
}

async function copyTranscriptMessages(
  ctx: AuthMutationCtx,
  {
    newSessionId,
    copied,
    partsByMessage,
    attachmentMap,
    attachmentsByMessage,
    remapSender,
  }: CopyTranscriptArgs,
) {
  const messageIdMap = new Map<Id<'messages'>, Id<'messages'>>()

  for (const message of copied) {
    const parts = Attachments.remapPartAttachmentIds(
      partsByMessage.get(message._id) ?? [],
      attachmentMap,
    )
    const extra = portableContextExtra(message)
    const plans = await copyPresentationParts(ctx, message, newSessionId, parts)
    const { messageId } = await insertMessage(
      ctx,
      {
        sessionId: newSessionId,
        sender: remapSender(message.sender),
        senderName: message.senderName,
        role: message.role,
        type: message.type,
        status: 'done',
        skipLinkPreviews: true,
        hidden: message.hidden,
        extra: extra && 'event' in extra && extra.participant
          ? { ...extra, participant: remapSender(extra.participant) }
          : extra,
        metadata: message.metadata,
      },
      finalizeMessageParts(plans.parts),
    )
    for (const id of plans.copied) await ctx.db.patch(id, { messageId })
    messageIdMap.set(message._id, messageId)
  }

  for (const message of copied) {
    const quotes = replyQuotesFor(message)
    if (!quotes.length) continue
    const mapped = await Promise.all(
      quotes.map(async (quote) => ({
        ...(await remapReplyQuote(ctx, quote, messageIdMap)),
        sender: remapSender(quote.sender),
      })),
    )
    await replaceReplyQuotes(
      ctx,
      { _id: messageIdMap.get(message._id)!, sessionId: newSessionId },
      mapped,
    )
  }

  for (const [oldId, newId] of messageIdMap) {
    const copyIds = attachmentsByMessage.get(oldId)
    if (!copyIds) continue
    for (const copyId of copyIds) {
      await ctx.db.patch(copyId, { messageId: newId })
    }
  }
}
