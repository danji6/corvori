import type { DeclinedYieldToolOutput } from '@cv/core/types'
import { toDisplayName } from '@cv/core/utils/names'
import { acceptYieldPart, failYieldParts, isPendingMentionYieldPart, isPendingYieldPart, type MentionYieldPart, type PendingYieldPart, settleYieldParts } from '@cv/core/utils/yield'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { ResolveYieldArgs, StreamState, YieldRequest, YieldRequestArgs } from '../../validators/streams'
import { getProcessingSegmentRow, listSelectedSegments, patchSegmentParts } from '../messageContents'
import { resolveAuthor } from '../session/authorProfiles'
import * as Memberships from '../session/memberships'
import { getByOwnerId as getSettingsByOwnerId } from '../settings'
import { cancelScheduledExecution, scheduleStream } from '../stream/execution'
import { APPROVAL_LEASE_MS } from '../stream/lifecycleClaims'
import { completeStream } from '../stream/lifecycleTerminal'
import { listYieldTargets } from '../stream/yieldRequest'

type ParkedYieldStream = Omit<Doc<'streams'>, 'state'> & {
  state: Extract<StreamState, { phase: 'awaiting_input' }>
}

type PendingToolYield = {
  kind: 'tool'
  stream: ParkedYieldStream
  request: YieldRequest
  row: Doc<'messageContents'>
  part: PendingYieldPart
}

type PendingMentionYield = {
  kind: 'mention'
  stream: ParkedYieldStream
  request: YieldRequest
  row: Doc<'messageContents'>
  part: MentionYieldPart & { state: 'pending' }
}

type PendingYield = PendingToolYield | PendingMentionYield

type ExpireYieldArgs = { streamId: Id<'streams'>; toolCallId: string }

/** Hands the turn to the requested agent, or to the one a member picked. */
export async function acceptYield(
  ctx: AuthMutationCtx,
  args: ResolveYieldArgs,
) {
  const pending = await requireMemberYield(ctx, args)
  const agentId = args.agentId ?? pending.request.targetAgentId
  const target = await findTarget(ctx, pending.stream, agentId)
  if (!target) error('Agent is not available', 409)

  await cancelScheduledExecution(ctx, pending.stream)
  await handOff(ctx, pending, target, ctx.userId)
}

/** Stops the countdown for everyone so a member can pick another agent. */
export async function pauseYield(ctx: AuthMutationCtx, args: YieldRequestArgs) {
  const { stream, request } = await requireMemberYield(ctx, args)
  if (!request.fireAt) return

  await cancelScheduledExecution(ctx, stream)
  const { toolCallId, targetAgentId, source } = request
  await ctx.db.patch(stream._id, {
    state: {
      ...stream.state,
      yield: { toolCallId, targetAgentId, ...(source && { source }) },
    },
    leaseExpiresAt: Date.now() + APPROVAL_LEASE_MS,
  })
}

/** Dismisses the request and ends the yielding agent's turn. */
export async function cancelYield(
  ctx: AuthMutationCtx,
  args: YieldRequestArgs,
) {
  const pending = await requireMemberYield(ctx, args)
  const settings = await getSettingsByOwnerId(ctx, ctx.userId)
  const name = toDisplayName(settings?.displayName)

  await cancelScheduledExecution(ctx, pending.stream)
  await settle(ctx, pending, {
    accepted: false,
    reason: `${name} cancelled this request.`,
  })
  await completeStream(ctx, pending.stream)
}

/** Accepts a request nobody changed or cancelled before its countdown ended. */
export async function expireYield(
  ctx: MutationCtx,
  { streamId, toolCallId }: ExpireYieldArgs,
) {
  const pending = await findPendingYield(ctx, await ctx.db.get(streamId), {
    toolCallId,
  })
  // A paused request no longer expires on its own
  if (!pending?.request.fireAt) return

  const { stream, request } = pending
  const target = await findTarget(ctx, stream, request.targetAgentId)
  if (!target) {
    if (pending.kind === 'mention') {
      await settle(ctx, pending, {
        accepted: false,
        reason: 'The requested agent is no longer available.',
      })
      await completeStream(ctx, stream)
      return
    }
    await resumeWithoutTarget(ctx, pending)
    return
  }

  // This job is the countdown itself, so there is nothing left to cancel
  await handOff(ctx, pending, target, stream.invokedBy)
}

async function requireMemberYield(
  ctx: AuthMutationCtx,
  args: YieldRequestArgs,
): Promise<PendingYield> {
  const { session } = await Memberships.requireMember(
    ctx,
    args.sessionId,
    ctx.userId,
  )
  Memberships.requireEnabled(session)

  const stream = await Memberships.getActiveStream(ctx, args.sessionId)
  const pending = await findPendingYield(ctx, stream, args)
  if (!pending) error('No yield request is pending', 409)
  return pending
}

/** Matches a parked stream's request with its still unsettled yield part. */
async function findPendingYield(
  ctx: QueryCtx,
  stream: Doc<'streams'> | null,
  { toolCallId }: Pick<YieldRequestArgs, 'toolCallId'>,
): Promise<PendingYield | null> {
  if (stream?.state.phase !== 'awaiting_input') return null

  const request = stream.state.yield
  if (request?.toolCallId !== toolCallId) return null

  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row) return null

  const toolPart = row.parts.find(
    (candidate): candidate is PendingYieldPart =>
      isPendingYieldPart(candidate) && candidate.toolCallId === toolCallId,
  )
  if (toolPart) {
    return {
      kind: 'tool',
      stream: stream as ParkedYieldStream,
      request,
      row,
      part: toolPart,
    }
  }

  const mentionPart = row.parts.find(
    (candidate): candidate is MentionYieldPart & { state: 'pending' } =>
      isPendingMentionYieldPart(candidate) && candidate.yieldId === toolCallId,
  )
  if (!mentionPart) return null

  return {
    kind: 'mention',
    stream: stream as ParkedYieldStream,
    request,
    row,
    part: mentionPart,
  }
}

async function findTarget(
  ctx: QueryCtx,
  stream: ParkedYieldStream,
  agentId: Id<'agents'>,
) {
  const targets = await listYieldTargets(ctx, stream)
  return targets.find((target) => target._id === agentId)
}

/** Makes the target the active agent and starts its turn as this one ends. */
async function handOff(
  ctx: MutationCtx,
  pending: PendingYield,
  target: Doc<'agents'>,
  invokedBy: Id<'users'>,
) {
  const { stream } = pending
  const profile = await resolveAuthor(ctx, stream.sessionId, {
    type: 'agent',
    id: target._id,
  })
  const targetName = profile?.name ?? target.name
  await settleAccepted(ctx, pending, target, targetName)
  await ctx.db.patch(stream.sessionId, { activeAgentId: target._id })
  await completeStream(ctx, stream, { handOff: { invokedBy } })
}

async function settleAccepted(
  ctx: MutationCtx,
  pending: PendingYield,
  target: Doc<'agents'>,
  agentName: string,
) {
  const { stream, row } = pending
  if (pending.kind === 'mention') {
    const parts = row.parts.map((candidate) =>
      candidate === pending.part
        ? {
          ...pending.part,
          state: 'accepted' as const,
          agent: agentName,
          targetAgentId: target._id,
          targetName: agentName,
        }
        : candidate
    )
    await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
    if (target._id !== pending.request.targetAgentId) {
      await updateMentionTriggers(ctx, stream.state.processingMessageId, target._id)
    }
    return
  }

  const parts = acceptYieldPart(row.parts, pending.part.toolCallId, agentName)
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
}

async function settle(
  ctx: MutationCtx,
  pending: PendingYield,
  output: DeclinedYieldToolOutput,
) {
  const { stream, row } = pending
  if (pending.kind === 'mention') {
    const parts = row.parts.map((candidate) =>
      candidate === pending.part
        ? { ...pending.part, state: 'declined' as const, reason: output.reason }
        : candidate
    )
    await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
    await updateMentionTriggers(ctx, stream.state.processingMessageId, undefined)
    return
  }

  const parts = settleYieldParts(row.parts, output)
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
}

/** Updates `triggersTurn` on mention metadata when a handoff is retargeted or cancelled. */
async function updateMentionTriggers(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
  targetAgentId: Id<'agents'> | undefined,
) {
  const message = await ctx.db.get(messageId)
  if (!message) return
  const segments = await listSelectedSegments(ctx, message)
  let assigned = false

  for (const segment of segments) {
    if (!segment.mentions?.length) continue
    let changed = false
    const next = segment.mentions.map((mention) => {
      const shouldTrigger = !assigned
        && Boolean(targetAgentId)
        && mention.kind === 'agent'
        && mention.id === targetAgentId
      if (shouldTrigger) assigned = true
      if (Boolean(mention.triggersTurn) === shouldTrigger) return mention
      changed = true
      if (shouldTrigger) return { ...mention, triggersTurn: true as const }
      const { triggersTurn: _removed, ...rest } = mention
      return rest
    })
    if (changed) await ctx.db.patch(segment._id, { mentions: next })
  }
}

/** Fails the call when its agent left during the countdown, resuming the turn. */
async function resumeWithoutTarget(
  ctx: MutationCtx,
  { stream, row }: PendingToolYield,
) {
  const parts = failYieldParts(
    row.parts,
    'The requested agent is no longer available.',
  )
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
  // Rescheduling must not cancel the countdown job that is running this
  await ctx.db.patch(stream._id, {
    state: { ...stream.state, yield: undefined },
  })
  await scheduleStream(ctx, stream._id, { resetAttempt: true })
}
