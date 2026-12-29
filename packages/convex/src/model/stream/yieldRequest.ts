import { DEFAULT_YIELD_CONFIRM_MS } from '@cv/core/const'
import * as ToolNames from '@cv/core/tool-names'
import { hasPendingQuestions } from '@cv/core/utils/ask'
import { hasPendingToolApprovals } from '@cv/core/utils/tool-parts'
import { acceptYieldPart, failYieldParts, isMentionYieldPart, isPendingYieldPart, type MentionYieldPart, type PendingYieldPart } from '@cv/core/utils/yield'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { resolveMentionsInParts } from '../chat/mentions'
import { getProcessingSegmentRow, listSelectedSegments, patchSegmentParts } from '../messageContents'
import { resolveAuthor } from '../session/authorProfiles'
import type { Session } from '../session/types'
import { sessionToolNames } from '../tool/selection'
import { APPROVAL_LEASE_MS } from './lifecycleClaims'
import { _recordStep } from './lifecycleProgress'
import { completeStream, type OutputStream } from './lifecycleTerminal'
import type { RunningStream } from './types'

type YieldStep = {
  stream: RunningStream
  session: Session
  row: Doc<'messageContents'>
  parts: unknown[]
}

type YieldOutcome = { parked: boolean; parts: unknown[] }

/**
 * Parks a step on its yield call until people confirm who responds next.
 * A call that cannot be honored fails instead, so the turn continues.
 */
export async function requestYield(
  ctx: MutationCtx,
  step: YieldStep,
): Promise<YieldOutcome> {
  const { stream, session, row } = step
  const calls = step.parts.filter(isPendingYieldPart)
  const target = await resolveRequest(ctx, step, calls)

  if (typeof target === 'string') {
    const parts = failYieldParts(step.parts, target)
    await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
    return { parked: false, parts }
  }

  const { _id: streamId, generation } = stream
  await _recordStep(ctx, { streamId, generation, interruptible: false })

  if (yieldConfirmDelayMs(session) <= 0) {
    const targetName = await resolveTargetName(ctx, stream.sessionId, target)
    const parts = acceptYieldPart(step.parts, calls[0].toolCallId, targetName)
    await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
    await completeImmediateYield(ctx, stream, target._id)
    return { parked: true, parts }
  }

  await parkYield(ctx, stream, session, calls[0].toolCallId, target._id, 'tool')
  return { parked: true, parts: step.parts }
}

/**
 * Resolves participant mentions on a finished agent turn and parks a yield
 * handoff if the agent `@mentioned` another available linked agent.
 */
export async function requestMentionYield(
  ctx: MutationCtx,
  stream: OutputStream,
): Promise<boolean> {
  if (stream.command.kind === 'compact') return false

  const [session, message] = await Promise.all([
    ctx.db.get(stream.sessionId),
    ctx.db.get(stream.state.processingMessageId),
  ])
  if (!session || !message) return false

  const segments = await listSelectedSegments(ctx, message)
  if (segments.length === 0) return false

  const canHandoff = stream.command.kind === 'invoke' && !session.parent
  const targets = canHandoff ? await listYieldTargets(ctx, stream) : []
  const availableAgentIds = new Set<string>(targets.map((target) => target._id))

  let firstTargetAgentId: Id<'agents'> | undefined
  for (const segment of segments) {
    const resolved = await resolveMentionsInParts(
      ctx,
      stream.sessionId,
      segment.parts,
      {
        excludeAgentId: stream.agentId,
        availableAgentIds,
        allowTurnTrigger: canHandoff && !firstTargetAgentId,
      },
    )
    if (resolved.targetAgentId) firstTargetAgentId = resolved.targetAgentId
    if (resolved.mentions.length > 0 || segment.mentions?.length) {
      await ctx.db.patch(segment._id, {
        mentions: resolved.mentions.length > 0 ? resolved.mentions : undefined,
      })
    }
  }

  if (!canHandoff || !firstTargetAgentId) return false
  const target = targets.find((candidate) => candidate._id === firstTargetAgentId)
  if (!target) return false

  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row || row.parts.some(isMentionYieldPart)) return false

  const targetName = await resolveTargetName(ctx, stream.sessionId, target)
  const yieldId = `mention:${row._id}`
  const immediate = yieldConfirmDelayMs(session) <= 0
  const part: MentionYieldPart = immediate
    ? {
      type: 'mention-yield',
      yieldId,
      targetAgentId: target._id,
      targetName,
      state: 'accepted',
      agent: targetName,
    }
    : {
      type: 'mention-yield',
      yieldId,
      targetAgentId: target._id,
      targetName,
      state: 'pending',
    }

  await patchSegmentParts(ctx, stream.state.processingMessageId, row, [
    ...row.parts,
    part,
  ])

  if (immediate) {
    await completeImmediateYield(ctx, stream, target._id)
    return true
  }

  await parkYield(ctx, stream, session, yieldId, target._id, 'mention')
  return true
}

/** Returns the requested agent, or the reason the request is rejected. */
async function resolveRequest(
  ctx: QueryCtx,
  { stream, session, parts }: YieldStep,
  calls: PendingYieldPart[],
): Promise<Doc<'agents'> | string> {
  if (calls.length > 1) return 'Call yield only once per turn.'

  const blockedByOtherRequests = hasPendingQuestions(parts)
    || hasPendingToolApprovals(parts)
  if (blockedByOtherRequests) {
    return 'Yield cannot be combined with questions or tool calls awaiting approval. Call it again on its own.'
  }

  const agent = await ctx.db.get(stream.agentId)
  const tools = agent
    ? await sessionToolNames(ctx, session._id, agent, stream.invokedBy)
    : []
  if (!tools.includes(ToolNames.YIELD_TOOL_NAME)) {
    return 'Handing off turns is no longer enabled.'
  }

  const name = String(calls[0].input?.name ?? '').trim()
  const targets = await listYieldTargets(ctx, stream)
  const matches = targets.filter((target) => sameName(target.name, name))
  if (matches.length === 0) {
    return `No other agent named "${name}" is in this conversation.`
  }

  // Names are only unique per owner, so a shared name picks one at random
  return matches[Math.floor(Math.random() * matches.length)]
}

function sameName(left: string, right: string) {
  return left.trim().toLowerCase() === right.toLowerCase()
}

/** Hands the turn straight to the target agent without parking for confirmation. */
async function completeImmediateYield(
  ctx: MutationCtx,
  stream: OutputStream,
  targetAgentId: Id<'agents'>,
) {
  await ctx.db.patch(stream.sessionId, { activeAgentId: targetAgentId })
  await completeStream(ctx, stream, {
    handOff: { invokedBy: stream.invokedBy },
  })
}

async function resolveTargetName(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  target: Doc<'agents'>,
) {
  const profile = await resolveAuthor(ctx, sessionId, {
    type: 'agent',
    id: target._id,
  })
  return profile?.name ?? target.name
}

function yieldConfirmDelayMs(session: Pick<Doc<'sessions'>, 'settings'>) {
  return session.settings?.yieldConfirmMs ?? DEFAULT_YIELD_CONFIRM_MS
}

/** Suspends the turn and schedules the request's automatic acceptance. */
async function parkYield(
  ctx: MutationCtx,
  stream: OutputStream,
  session: Doc<'sessions'>,
  toolCallId: string,
  targetAgentId: Id<'agents'>,
  source: 'tool' | 'mention',
) {
  const delayMs = yieldConfirmDelayMs(session)
  const fireAt = Date.now() + delayMs
  const jobId = await ctx.scheduler.runAt(fireAt, internal.chat._expireYield, {
    streamId: stream._id,
    toolCallId,
  })

  await ctx.db.patch(stream._id, {
    state: {
      phase: 'awaiting_input',
      processingMessageId: stream.state.processingMessageId,
      processingContentId: stream.state.processingContentId,
      yield: { toolCallId, targetAgentId, fireAt, jobId, source },
    },
    attempt: 0,
    leaseExpiresAt: Date.now() + APPROVAL_LEASE_MS,
  })
}

type YieldingStream = Pick<Doc<'streams'>, 'sessionId' | 'agentId'>

/** Lists the linked agents that can take over from the yielding one. */
export async function listYieldTargets(
  ctx: QueryCtx,
  stream: YieldingStream,
): Promise<Doc<'agents'>[]> {
  const links = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', stream.sessionId))
    .collect()

  const targets: Doc<'agents'>[] = []
  for (const link of links) {
    if (link.agentId === stream.agentId) continue
    const agent = await ctx.db.get(link.agentId)
    if (agent && (await isAvailable(ctx, agent))) targets.push(agent)
  }
  return targets
}

/** Excludes agents whose personal folder is mid-update. */
async function isAvailable(ctx: QueryCtx, agent: Doc<'agents'>) {
  if (agent.fileOperationId) return false
  const home = agent.homeId ? await ctx.db.get(agent.homeId) : null
  return !home?.operationId
}
