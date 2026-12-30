import * as ToolNames from '@cv/core/tool-names'
import type { ShellToolOutput } from '@cv/core/types/tools'
import type { Infer } from 'convex/values'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { AuthQueryCtx } from '../../functions'
import { sharedSessionId } from '../../lib/subagent'
import type { shellOriginArgsValidator, shellReferenceArgsValidator } from '../../validators/shell'
import type { StreamExecutionArgs } from '../../validators/streams'
import { listSelectedSegments } from '../messageContents'
import { getAccess } from '../session/memberships'
import { canReadSegmentMessage } from '../session/segmentReader'
import { positionInSlice, sessionSlices } from '../session/segments'
import { ownsExecution } from '../stream/execution'

type ReferenceArgs = Infer<typeof shellReferenceArgsValidator>
type OriginArgs = Infer<typeof shellOriginArgsValidator>

export async function findReference(
  ctx: QueryCtx,
  { sessionId, jobId }: ReferenceArgs,
) {
  const session = await ctx.db.get(sessionId)
  if (!session) return null
  return findVisibleReference(ctx, session, jobId)
}

async function querySessionReferences(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  jobId: string,
) {
  if (/^[1-9][0-9]*$/.test(jobId)) {
    return ctx.db
      .query('shellReferences')
      .withIndex('by_sessionId_number',
        (q) => q.eq('sessionId', sessionId).eq('number', Number(jobId)))
      .collect()
  }
  return ctx.db
    .query('shellReferences')
    .withIndex('by_sessionId_jobId',
      (q) => q.eq('sessionId', sessionId).eq('jobId', jobId))
    .collect()
}

async function querySegmentReferences(
  ctx: QueryCtx,
  segmentId: Id<'messageSegments'>,
  jobId: string,
) {
  if (/^[1-9][0-9]*$/.test(jobId)) {
    return ctx.db
      .query('shellReferences')
      .withIndex('by_segmentId_number',
        (q) => q.eq('segmentId', segmentId).eq('number', Number(jobId)))
      .collect()
  }
  return ctx.db
    .query('shellReferences')
    .withIndex('by_segmentId_jobId',
      (q) => q.eq('segmentId', segmentId).eq('jobId', jobId))
    .collect()
}

async function findVisibleReference(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
  jobId: string,
): Promise<Doc<'shellReferences'> | null> {
  const slices = await sessionSlices(ctx, session)

  // Search slices newest-first so CoW override copies win over excised originals.
  for (let i = slices.length - 1; i >= 0; i--) {
    const slice = slices[i]
    const candidates = await querySegmentReferences(ctx, slice.segmentId, jobId)
    for (const ref of candidates) {
      const message = await ctx.db.get(ref.messageId)
      if (
        message
        && message.segmentId === slice.segmentId
        && positionInSlice(message.position, slice)
      ) {
        return ref
      }
    }
  }

  // Subagent child references belong to a child session whose root matches.
  const rootId = sharedSessionId(session)
  const sessionRefs = await querySessionReferences(ctx, rootId, jobId)
  for (let i = sessionRefs.length - 1; i >= 0; i--) {
    const ref = sessionRefs[i]
    const message = await ctx.db.get(ref.messageId)
    if (!message) continue
    const originId = await segmentOriginSessionId(ctx, message.segmentId)
    if (originId && originId !== rootId && originId !== session._id) {
      const origin = await ctx.db.get(originId)
      if (
        origin
        && origin.parent
        && sharedSessionId(origin) === rootId
        && (await canReadSegmentMessage(ctx, origin, message))
      ) {
        return ref
      }
    }
  }

  return null
}

/** Allocates a number in the shared chat transactionally, including child jobs. */
export async function bindReference(
  ctx: MutationCtx,
  args: ReferenceArgs & OriginArgs,
) {
  const existing = await findReference(ctx, args)
  if (existing) return existing.number

  const [message, session] = await Promise.all([
    ctx.db.get(args.messageId),
    ctx.db.get(args.sessionId),
  ])
  if (!message || !session) return undefined

  const belongsToSession = await canReadSegmentMessage(ctx, session, message)
    || (await messageOriginSharesRoot(ctx, message.segmentId, args.sessionId))
  if (!belongsToSession) return undefined

  const number = (session.lastShellJobNumber ?? 0) + 1
  await ctx.db.patch(session._id, { lastShellJobNumber: number })
  await ctx.db.insert('shellReferences', {
    ...args,
    segmentId: message.segmentId,
    number,
    version: message.selectedVersion,
  })
  return number
}

/** Finds the job already launched by this child after an action handoff. */
export async function launchedShell(
  ctx: QueryCtx,
  args: StreamExecutionArgs & { toolCallId: string },
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return null
  const message = await ctx.db.get(stream.state.processingMessageId)
  if (!message) return null
  const ref = await ctx.db.query('shellReferences')
    .withIndex('by_messageId_version',
      q => q.eq('messageId', message._id).eq('version', message.selectedVersion))
    .filter(q => q.eq(q.field('toolCallId'), args.toolCallId)).first()
  return ref ? { jobId: ref.jobId, jobNumber: ref.number, terminal: ref.terminal } : null
}

/** Keeps one bounded snapshot available at the original command. */
export async function saveTerminal(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  output: ShellToolOutput,
) {
  if (!output.jobId || output.status === 'lost' || output.status === 'running') {
    return
  }
  const ref = await findReference(ctx, { sessionId, jobId: output.jobId })
  if (!ref) return
  const previous = ref.terminal
  if (previous) {
    if (previous.status !== 'background' && output.status === 'background') {
      return
    }
    if (
      previous.termOffset + previous.term.length
      > output.termOffset + output.term.length
    ) {
      return
    }
  }
  await ctx.db.patch(ref._id, {
    terminal: { ...output, text: '', range: undefined },
  })
}

export async function transcriptReference(
  ctx: AuthQueryCtx,
  args: ReferenceArgs,
) {
  const session = await ctx.db.get(args.sessionId)
  if (!session) return null
  const sessionId = sharedSessionId(session)
  const access = (await getAccess(ctx, sessionId, ctx.userId))
    ?? (await getAccess(ctx, session._id, ctx.userId))
  if (!access) return null

  const ref = await findVisibleReference(ctx, session, args.jobId)
  if (!ref) return null
  const message = await ctx.db.get(ref.messageId)
  if (!message || message.hidden || ref.version !== message.selectedVersion) {
    return null
  }
  const readableInSession = await canReadSegmentMessage(ctx, session, message)
  const originSessionId = await segmentOriginSessionId(ctx, message.segmentId)
  if (!readableInSession && access.sessionId !== sessionId) {
    return null
  }

  const segments = await listSelectedSegments(ctx, message)
  const segment = segments.find(({ parts }) =>
    parts.some((part) => {
      const tool = part as { type?: string; toolCallId?: string } | null
      return (
        tool?.type === ToolNames.SHELL_TOOL_PART_TYPE
        && tool.toolCallId === ref.toolCallId
      )
    })
  )
  if (!segment) return null

  return {
    messageId: ref.messageId,
    messageCreatedAt: message._creationTime,
    sessionId: readableInSession ? args.sessionId : (originSessionId ?? args.sessionId),
    segmentIndex: segment.segmentIndex,
    toolCallId: ref.toolCallId,
    number: ref.number,
    terminal: ref.terminal,
  }
}

async function segmentOriginSessionId(
  ctx: QueryCtx,
  segmentId: Id<'messageSegments'>,
) {
  return (await ctx.db.get(segmentId))?.originSessionId
}

async function messageOriginSharesRoot(
  ctx: QueryCtx,
  segmentId: Id<'messageSegments'>,
  rootSessionId: Id<'sessions'>,
) {
  const originId = await segmentOriginSessionId(ctx, segmentId)
  if (!originId) return false
  const origin = await ctx.db.get(originId)
  return Boolean(origin && sharedSessionId(origin) === rootSessionId)
}

/** Clones shell references onto a CoW-cloned message in the override segment. */
export async function cloneShellReferences(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  targetSegmentId: Id<'messageSegments'>,
  sourceMessageId: Id<'messages'>,
  targetMessageId: Id<'messages'>,
) {
  const refs = await ctx.db
    .query('shellReferences')
    .withIndex('by_messageId_version', (q) => q.eq('messageId', sourceMessageId))
    .collect()

  for (const ref of refs) {
    await ctx.db.insert('shellReferences', {
      sessionId,
      segmentId: targetSegmentId,
      messageId: targetMessageId,
      toolCallId: ref.toolCallId,
      command: ref.command,
      jobId: ref.jobId,
      number: ref.number,
      version: ref.version,
      ...(ref.terminal && { terminal: ref.terminal }),
    })
  }
}

/** Drops output snapshots when their source transcript is deleted. */
export async function removeShellReferences(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
  version?: number,
) {
  const refs = await ctx.db
    .query('shellReferences')
    .withIndex('by_messageId_version', (q) => {
      const message = q.eq('messageId', messageId)
      return version === undefined ? message : message.eq('version', version)
    })
    .collect()
  for (const ref of refs) await ctx.db.delete(ref._id)
}
