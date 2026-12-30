import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { pinManifest } from '../mcp/catalogs/pins'
import { listItems as listEvaluationItems } from '../promptEvaluation/records'
import { findLatestByType } from './segmentReader'
import { getSessionSegments } from './segments'
import { getState, patchState } from './state'

export type CopySessionCacheArgs = {
  sourceId: Id<'sessions'>
  targetId: Id<'sessions'>
  cutoff?: Doc<'messages'>
  activeAgentId?: Id<'agents'>
}

/**
 * Copies frozen prompt/tool cache snapshots and warm provider cache routing
 * from a source session so branched sessions and side chats reuse the parent
 * prefix cache instead of recapturing a new contextId and tool manifest.
 */
export async function copySessionCache(
  ctx: MutationCtx,
  { sourceId, targetId, cutoff, activeAgentId }: CopySessionCacheArgs,
) {
  const { hasReset, hasCapabilityChange } = await inspectPostCutoffHistory(
    ctx,
    sourceId,
    cutoff,
  )
  if (hasReset) return

  const rows = await ctx.db
    .query('sessionCache')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sourceId))
    .collect()

  let copiedAny = false
  for (const row of rows) {
    const copied = await cloneCacheRow(ctx, row, targetId, hasCapabilityChange)
    if (copied) copiedAny = true
  }

  if (!copiedAny) return

  const sourceState = await getState(ctx, sourceId)
  const sourceCacheId = sourceState?.cacheId
  if (
    sourceCacheId
    && (!sourceCacheId.switchedAgents || sourceCacheId.agentId === activeAgentId)
  ) {
    await patchState(ctx, targetId, {
      cacheId: {
        agentId: sourceCacheId.agentId,
        prefixDigest: '',
        switchedAgents: false,
        route: sourceCacheId.route ?? sourceId,
      },
    })
  }
}

async function inspectPostCutoffHistory(
  ctx: MutationCtx,
  sourceId: Id<'sessions'>,
  cutoff: Doc<'messages'> | undefined,
) {
  if (!cutoff) return { hasReset: false, hasCapabilityChange: false }

  const slices = await getSessionSegments(ctx, sourceId)
  const bounds = { lower: cutoff.position, lowerInclusive: false }
  const [summary, reset, capabilities] = await Promise.all([
    findLatestByType(ctx, slices, { type: 'summary', bounds }),
    findLatestByType(ctx, slices, { type: 'contextReset', bounds }),
    findLatestByType(ctx, slices, { type: 'capabilities', bounds }),
  ])
  if (summary || reset) {
    return { hasReset: true, hasCapabilityChange: true }
  }
  return { hasReset: false, hasCapabilityChange: Boolean(capabilities) }
}

async function cloneCacheRow(
  ctx: MutationCtx,
  row: Doc<'sessionCache'>,
  targetId: Id<'sessions'>,
  dropCapabilityState: boolean,
) {
  if (!row.tools?.contextId) return false

  const evaluation = row.promptEvaluationId
    ? await ctx.db.get(row.promptEvaluationId)
    : null
  if (row.promptEvaluationId && evaluation?.state !== 'complete') return false

  const newCacheId = await ctx.db.insert('sessionCache', {
    sessionId: targetId,
    agentId: row.agentId,
    tools: row.tools,
    ...(!dropCapabilityState && {
      effectiveTools: row.effectiveTools,
      capabilitySource: row.capabilitySource,
    }),
    historyPresentation: row.historyPresentation,
    homeId: row.homeId,
    filesystemAccess: row.filesystemAccess,
    homeRevision: row.homeRevision,
    workspaceRevision: row.workspaceRevision,
    capturedAt: row.capturedAt,
  })

  if (evaluation) {
    const newEvaluationId = await cloneCompletedEvaluation(
      ctx,
      evaluation,
      targetId,
      newCacheId,
    )
    await ctx.db.patch(newCacheId, { promptEvaluationId: newEvaluationId })
  }

  if (row.tools.mcp?.some((entry) => entry.definitionRef)) {
    await pinManifest(ctx, newCacheId, row.tools)
  }

  return true
}

async function cloneCompletedEvaluation(
  ctx: MutationCtx,
  evaluation: Doc<'promptEvaluations'>,
  targetId: Id<'sessions'>,
  cacheId: Id<'sessionCache'>,
) {
  const newEvaluationId = await ctx.db.insert('promptEvaluations', {
    sessionId: targetId,
    agentId: evaluation.agentId,
    invokedBy: evaluation.invokedBy,
    ownerId: evaluation.ownerId,
    target: { kind: 'snapshot', cacheId },
    state: 'complete',
    startedAt: evaluation.startedAt,
    finishedAt: evaluation.finishedAt,
  })

  const items = await listEvaluationItems(ctx, evaluation._id)
  for (const item of items) {
    await ctx.db.insert('promptEvaluationItems', {
      evaluationId: newEvaluationId,
      position: item.position,
      item: item.item,
    })
  }

  return newEvaluationId
}
