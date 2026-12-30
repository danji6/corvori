import { DEFAULT_YIELD_CONFIRM_MS } from '@cv/core/const'
import { isMentionYieldPart, type MentionYieldPart } from '@cv/core/utils/yield'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { resolveMentionsInParts } from '../chat/mentions'
import { getProcessingSegmentRow, listSelectedSegments, patchSegmentParts } from '../messageContents'
import { resolveAuthor } from '../session/authorProfiles'
import { APPROVAL_LEASE_MS } from './lifecycleClaims'
import { completeStream, type OutputStream } from './lifecycleTerminal'

/**
 * Resolves participant mentions on a finished agent turn and hands off (or
 * parks for confirmation) if the agent `@mentioned` another linked agent.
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

  await patchSegmentParts(
    ctx,
    stream.sessionId,
    stream.state.processingMessageId,
    row,
    [
      ...row.parts,
      part,
    ],
  )

  if (immediate) {
    await completeImmediateYield(ctx, stream, target._id)
    return true
  }

  await parkYield(ctx, stream, session, yieldId, target._id)
  return true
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
      yield: { toolCallId, targetAgentId, fireAt, jobId, source: 'mention' },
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
