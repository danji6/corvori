import type { Doc, Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import { type AuthMutationCtx } from '../../functions'
import type { CreateSideChatArgs } from '../../validators/sessions'
import { insertSideChatNote } from '../chat/notes'
import { sendMessage } from '../chat/send'
import { withParts } from '../messageContents'
import { getBySession as getPlan, upsert as upsertPlan } from '../plans'
import { duplicateSessionProfiles } from './authorProfileLifecycle'
import { assertSessionsIdle, sessionFamilies } from './folderTransitionSessions'
import { getActiveStream, grantMembership, requireOwner } from './memberships'
import { previewForMessage } from './messagePreviews'
import { canReadSegmentMessage, findFirstMessage } from './segmentReader'
import { branchSegments, positionInSlice, sessionSlices } from './segments'
import { copySessionCache } from './sessionCacheCopy'
import { getState, patchState } from './state'

export type SessionCopyOptions = {
  sessionId: Id<'sessions'>
  /** Inclusive cutoff message. Omit to copy the full session. */
  upToMessageId?: Id<'messages'>
  /** Explicit title override; when omitted, appends titleSuffix to source title. */
  title?: string
  /** Suffix appended when title is omitted (defaults to '(copy)'). */
  titleSuffix?: string
  /** Leave title unset so auto-titling generates one from new messages. */
  omitTitle?: boolean
  /** Hide the created session from the left sidebar (e.g. for side chats). */
  hidden?: boolean
  /** Allow copying from a settled cutoff during an active stream (no file copy). */
  allowBusy?: boolean
  /** Persist branchedFrom lineage metadata on the new session. */
  recordBranchOrigin?: boolean
  /** Link the created session as an active side chat of this root session. */
  sideChatParentId?: Id<'sessions'>
  /** Carry over the source session's current plan (defaults to true). */
  copyPlan?: boolean
  /** Carry over the source session's environment variables (defaults to true). */
  copyEnvironment?: boolean
}

type CopyFilesOption = { token: string }

/**
 * Zero-copy O(1) session duplication / branching / side-chat creation.
 *
 * Shares ancestor message segments via `branchSegments` (raising freeze
 * watermarks on shared slices) and allocates a fresh writable tail segment for
 * the new session without duplicating any messages, contents, or attachments.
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
  const cutoff = await resolveCutoffMessage(ctx, session, options.upToMessageId)
  const now = Date.now()
  const newTitle = options.omitTitle
    ? undefined
    : resolveCopyTitle(session, options.title, options.titleSuffix)
  const previews = options.omitTitle
    ? {}
    : await resolvePreviews(ctx, session, cutoff)
  const branchRootId = options.recordBranchOrigin || options.sideChatParentId
    ? (session.branchRootId ?? session._id)
    : undefined

  const newSessionId = await ctx.db.insert('sessions', {
    ownerId: ctx.userId,
    ...(files && { sessionFilesPending: true }),
    ...(options.recordBranchOrigin && cutoff && {
      branchedFrom: { sessionId, messageId: cutoff._id },
    }),
    ...(branchRootId && { branchRootId }),
    ...(options.sideChatParentId && {
      sideChat: {
        parentSessionId: options.sideChatParentId,
      },
    }),
    // Active side chats inherit folder/workspace authority dynamically from their parent.
    ...(options.sideChatParentId ? {} : { folderId: session.folderId }),
    title: newTitle,
    activeAgentId: session.activeAgentId,
    ...(session.model ? { model: session.model } : {}),
    reasoningEffort: session.reasoningEffort,
    mode: session.mode,
    ...(session.lastExecResultNumber !== undefined && {
      lastExecResultNumber: session.lastExecResultNumber,
    }),
    ...(session.lastShellJobNumber !== undefined && {
      lastShellJobNumber: session.lastShellJobNumber,
    }),
    // A copy starts enabled even when its source was disabled
    settings: session.settings
      ? { ...session.settings, disabled: undefined }
      : undefined,
    lastMessageAt: now,
    ...previews,
  })

  const { segments, tailSegmentId } = await branchSegments(
    ctx,
    session,
    newSessionId,
    cutoff,
  )
  await ctx.db.patch(newSessionId, { segments, tailSegmentId })

  await copySessionResources(ctx, sessionId, newSessionId, options)
  await copySessionCache(ctx, {
    sourceId: sessionId,
    targetId: newSessionId,
    cutoff,
    activeAgentId: session.activeAgentId,
  })
  await duplicateSessionProfiles(ctx, sessionId, newSessionId)

  await grantMembership(ctx, {
    sessionId: newSessionId,
    userId: ctx.userId,
    role: 'owner',
    ...((files || options.hidden) && { hidden: true }),
    groupKey: session.folderId ?? 'ungrouped',
    lastMessageAt: now,
    title: newTitle,
  })

  if (options.sideChatParentId) {
    const notePosition = await insertSideChatNote(ctx, {
      sessionId: newSessionId,
      agentId: session.activeAgentId,
      userId: ctx.userId,
      phase: 'started',
    })
    const branchPosition = notePosition ?? cutoff?.position
    if (branchPosition !== undefined) {
      await ctx.db.patch(newSessionId, {
        sideChat: {
          parentSessionId: options.sideChatParentId,
          branchPosition,
        },
      })
    }
  }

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

/** Branches a hidden side chat (even while busy) and optionally sends its first prompt. */
export async function createSideChat(
  ctx: AuthMutationCtx,
  args: CreateSideChatArgs,
) {
  const { session } = await requireOwner(ctx, args.sessionId, ctx.userId)
  const rootParentId = session.sideChat?.parentSessionId ?? session._id
  const upToMessageId = args.upToMessageId
    ?? (await findLatestBranchableMessage(ctx, session))?._id

  const { sessionId: newSessionId } = await copySession(ctx, {
    sessionId: args.sessionId,
    upToMessageId,
    omitTitle: true,
    hidden: true,
    allowBusy: true,
    recordBranchOrigin: Boolean(upToMessageId),
    sideChatParentId: rootParentId,
  })

  const prompt = args.prompt?.trim()
  if (prompt) {
    await sendMessage(ctx, { sessionId: newSessionId, content: prompt })
  }

  return { sessionId: newSessionId, parentSessionId: rootParentId }
}

/** Finds the earliest in-flight processing message position visible in `session`. */
async function earliestProcessingPosition(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
): Promise<string | undefined> {
  const slices = await sessionSlices(ctx, session)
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

/** Finds the latest settled visible message strictly before any processing turn. */
async function findLatestBranchableMessage(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
) {
  const [slices, processingPos] = await Promise.all([
    sessionSlices(ctx, session),
    earliestProcessingPosition(ctx, session),
  ])
  return findFirstMessage(ctx, slices, {
    order: 'desc',
    bounds: processingPos !== undefined
      ? { upper: processingPos, upperInclusive: false }
      : undefined,
    predicate: (message) =>
      message.status !== 'processing'
      && message.type !== 'command'
      && !message.hidden,
  })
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
  session: Doc<'sessions'>,
  upToMessageId: Id<'messages'> | undefined,
) {
  if (!upToMessageId) return undefined
  const cutoff = await ctx.db.get(upToMessageId)
  if (!cutoff || !(await canReadSegmentMessage(ctx, session, cutoff))) {
    error('Message not found', 404)
  }
  if (cutoff.type === 'command' || cutoff.hidden) {
    error('This message cannot be branched', 400)
  }
  if (cutoff.status === 'processing') {
    error('Wait for this message to finish before branching', 409)
  }
  const processingPos = await earliestProcessingPosition(ctx, session)
  if (processingPos !== undefined && processingPos <= cutoff.position) {
    error('Wait for the active turn to finish before branching from a later message', 409)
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

async function resolvePreviews(
  ctx: AuthMutationCtx,
  session: Doc<'sessions'>,
  cutoff: Doc<'messages'> | undefined,
) {
  if (!cutoff) {
    return {
      firstMessagePreview: session.firstMessagePreview,
      lastMessagePreview: session.lastMessagePreview,
    }
  }

  const slices = await sessionSlices(ctx, session)
  const bounds = { upper: cutoff.position, upperInclusive: true }
  let lastMessagePreview: string | undefined
  await findFirstMessage(ctx, slices, {
    order: 'desc',
    bounds,
    predicate: async (message) => {
      if (message.status === 'processing' || message.type === 'command') {
        return false
      }
      const preview = previewForMessage(message, (await withParts(ctx, message)).parts)
      if (!preview) return false
      lastMessagePreview = preview
      return true
    },
  })

  return {
    firstMessagePreview: lastMessagePreview ? session.firstMessagePreview : undefined,
    lastMessagePreview,
  }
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
