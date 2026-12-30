import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { findTriggeringAgentInMessage } from '../chat/mentions'
import { allowsShellReportFollowUpMessage, isNotTranscriptMarker } from '../messages'
import { getSessionWithWorkspace } from '../session/folderContext'
import { findFirstMessage } from '../session/segmentReader'
import { getSessionSegments } from '../session/segments'
import { scheduleStream } from './execution'
import { MIN_POSITION } from './historyBoundary'
import { STREAM_LEASE_MS } from './lifecycleClaims'

export async function reserveFollowUp(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
): Promise<boolean> {
  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  if (!session) return false

  const boundaryMessage = await earliestUnconsumedMessage(ctx, stream)
  if (!boundaryMessage) return false

  const targetAgentId = await findTriggeringAgentInMessage(ctx, boundaryMessage)
  if (targetAgentId && targetAgentId !== session.activeAgentId) {
    const switched = await availableAgentForSession(ctx, session, targetAgentId)
    if (switched) {
      await ctx.db.patch(session._id, { activeAgentId: targetAgentId })
      session.activeAgentId = targetAgentId
    }
  }

  const continuesTask = boundaryMessage.sender.type === 'agent'
    && session.activeAgentId === stream.agentId
  return Boolean(
    await reserveInvokeTurn(ctx, {
      taskRunId: continuesTask ? stream.taskRunId : undefined,
      sessionId: stream.sessionId,
      boundaryMessage,
      invokedBy: stream.invokedBy,
    }),
  )
}

/** Reserves the active agent's turn right after another agent handed off to it. */
export async function reserveHandOff(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  invokedBy: Id<'users'>,
): Promise<boolean> {
  const processingMessageId = stream.state.processingMessageId
  const boundaryMessage = processingMessageId && (await ctx.db.get(processingMessageId))
  if (!boundaryMessage) return false

  return Boolean(
    await reserveInvokeTurn(ctx, {
      sessionId: stream.sessionId,
      boundaryMessage,
      invokedBy,
    }),
  )
}

/** The earliest user/sub-agent message the completed turn did not consume. */
export async function earliestUnconsumedMessage(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
): Promise<Doc<'messages'> | null> {
  const boundary = stream.contextBoundaryPosition ?? MIN_POSITION
  const slices = await getSessionSegments(ctx, stream.sessionId)

  return findFirstMessage(ctx, slices, {
    order: 'asc',
    bounds: { lower: boundary, lowerInclusive: false },
    predicate: (message) => {
      if (message.sender.type === 'user') {
        return isNotTranscriptMarker(message)
      }
      if (message.sender.type === 'agent' && message.role === 'user') {
        return allowsShellReportFollowUpMessage(message)
      }
      return false
    },
  })
}

export type ReserveInvokeTurnArgs = {
  taskRunId?: Id<'scheduledTaskRuns'>
  sessionId: Id<'sessions'>
  boundaryMessage: Doc<'messages'>
  invokedBy: Id<'users'>
}

/**
 * Reserves and schedules a fresh invoke turn for the session's active agent,
 * with the given message as the context boundary. Used for follow-ups on
 * unconsumed user messages and for waking a parent on a sub-agent report.
 */
export async function reserveInvokeTurn(
  ctx: MutationCtx,
  { sessionId, boundaryMessage, invokedBy, taskRunId }: ReserveInvokeTurnArgs,
) {
  const session = await getSessionWithWorkspace(ctx, sessionId)
  if (!session) return
  const agent = await availableSessionAgent(ctx, session)
  if (!agent) return

  const nextStreamId = await ctx.db.insert('streams', {
    generation: 0,
    taskRunId,
    sessionId: session._id,
    agentId: agent._id,
    invokedBy,
    state: { phase: 'reserved' },
    contextBoundaryMessageId: boundaryMessage._id,
    contextBoundaryPosition: boundaryMessage.position,
    contextBoundaryCreationTime: boundaryMessage._creationTime,
    command: { kind: 'invoke' },
    attempt: 0,
    leaseExpiresAt: Date.now() + STREAM_LEASE_MS,
  })

  await scheduleStream(ctx, nextStreamId)
  return nextStreamId
}

/** Checks session and agent availability before scheduling unattended work. */
export async function availableSessionAgent(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
) {
  if (!session.activeAgentId) return
  return availableAgentForSession(ctx, session, session.activeAgentId)
}

async function availableAgentForSession(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  agentId: Id<'agents'>,
) {
  if (session.contextLock || session.sessionFilesPending) return
  if (session.settings?.disabled) return

  const agent = await ctx.db.get(agentId)
  if (!agent || agent.fileOperationId) return
  if (agent.homeId && (await ctx.db.get(agent.homeId))?.operationId) return

  const link = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId_agentId',
      (q) => q.eq('sessionId', session._id).eq('agentId', agent._id))
    .unique()
  if (!link) return

  return agent
}
