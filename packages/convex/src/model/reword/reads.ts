import { orderContextNotes } from '@cv/core/context-notes'
import { normalizeReasoningEffort } from '@cv/core/model-reasoning'
import { mergedStream, stream } from 'convex-helpers/server/stream'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { minRole } from '../../lib/roles'
import schema from '../../schema'
import type { RewordHistoryArgs, RewordReadArgs } from '../../validators/reword'
import { effectiveAgentSelection } from '../agent/modelOverride'
import { requireMessageMutation } from '../chat/messageMutationGuards'
import { resolve as resolveMcpServers } from '../mcp/servers'
import { getSegmentRow } from '../messageContents'
import { isTextPart, textFromParts } from '../messages'
import { mergePrompts, removeStarterPrompts, resolveRewordPrompts } from '../prompt/prompts'
import { withModelParts } from '../promptEvaluation/messageParts'
import { listItems as listPromptEvaluationItems } from '../promptEvaluation/records'
import { resolveSets as resolvePromptSets } from '../prompts'
import { resolveModelReasoning } from '../provider/known'
import { _getProviderForModel } from '../provider/providers'
import { getBySessionAgent as getSessionCache } from '../session/cache'
import { requireEnabled } from '../session/memberships'
import { applyPositionRange, findLatestByType } from '../session/segmentReader'
import { clipSlices, getSessionSegments } from '../session/segments'
import { getState } from '../session/state'
import { getByOwnerId as getSettings } from '../settings'
import { contextNoteMatchesVersion } from '../stream/contextNotes'
import { MAX_POSITION, readHistoryBoundary } from '../stream/historyBoundary'
import { listDoneHistory } from '../stream/providerHistory'
import type { ToolManifest } from '../tool/manifest'
import { findUserBySubject } from '../users'

type HistoryBounds = Omit<RewordHistoryArgs, 'cursor'>

export async function readReword(ctx: QueryCtx, args: RewordReadArgs) {
  const user = await findUserBySubject(ctx, args.subject)
  if (!user) error('Profile not initialized', 409)
  const { message, session } = await requireMessageMutation(
    { ...ctx, userId: user._id, role: user.role },
    args.sessionId,
    args.messageId,
  )
  requireEnabled(session)
  await requireSelection(ctx, message, args)

  const agent = await resolveRewordAgent(ctx, session, user._id, args.agentId)
  const { before, after } = args.context
  const filesystemAccess = minRole(user.role, 'admin')

  const [provider, sessionCache, promptSets, messageFullText] = await Promise.all([
    resolveRewordModel(ctx, session, user._id, agent, args),
    before === 'full'
      ? getSessionCache(ctx, session._id, agent._id, filesystemAccess)
      : null,
    resolvePromptSets(ctx, agent),
    args.draftText !== undefined ? undefined : messageText(ctx, message),
  ])

  const fullMessage = (args.draftText ?? messageFullText ?? '').trim()
  const agentPrompts = removeStarterPrompts(
    mergePrompts({ ...agent, prompts: promptSets.own }, promptSets.library),
  )

  const rewordPrompts = resolveRewordPrompts(promptSets.rewordOperation)

  const prefix = sessionCache?.tools?.contextId
    ? await loadPrefixContext(ctx, {
      session,
      agent,
      invoker: user,
      message,
      sessionCache,
      agentPrompts,
      after,
      hasDraft: args.draftText !== undefined,
      filesystemAccess,
    })
    : undefined

  const needsEarlier = !prefix && before !== 0
  const needsLater = after !== 0
    && (!prefix || after !== 'full' || args.draftText !== undefined)
  const [earlier, later] = await Promise.all([
    needsEarlier ? earlierContext(ctx, session._id, message) : undefined,
    needsLater ? laterContext(ctx, session._id, message) : undefined,
  ])

  return {
    ...provider,
    sessionId: session._id,
    agentId: agent._id,
    agentPrompts,
    rewordPrompts,
    fullMessage,
    earlier,
    later,
    prefix,
  }
}

type PrefixLoadArgs = {
  session: Doc<'sessions'>
  agent: Doc<'agents'>
  invoker: Doc<'users'>
  message: Doc<'messages'>
  sessionCache: Doc<'sessionCache'>
  agentPrompts: ReturnType<typeof removeStarterPrompts>
  after: RewordReadArgs['context']['after']
  hasDraft: boolean
  filesystemAccess: boolean
}

async function loadPrefixContext(
  ctx: QueryCtx,
  {
    session,
    agent,
    invoker,
    message,
    sessionCache,
    agentPrompts,
    after,
    hasDraft,
    filesystemAccess,
  }: PrefixLoadArgs,
) {
  const includeLaterInHistory = !hasDraft && after === 'full'
  const [
    promptEvaluationRows,
    state,
    ownerSettings,
    mcpServers,
    authorizedRefs,
    boundary,
    laterReset,
  ] = await Promise.all([
    sessionCache.promptEvaluationId
      ? listPromptEvaluationItems(ctx, sessionCache.promptEvaluationId)
      : undefined,
    getState(ctx, session._id),
    getSettings(ctx, agent.ownerId),
    filesystemAccess && agent.tools?.includes('mcp_access')
      ? resolveMcpServers(ctx, agent.ownerId, {
        withCredentials: false,
        agentId: agent._id,
        sessionId: session._id,
      })
      : [],
    authorizeManifestRefs(ctx, agent.ownerId, sessionCache.tools),
    readHistoryBoundary(ctx, session._id, message.position, true),
    includeLaterInHistory
      ? nextContextReset(ctx, session._id, message.position)
      : null,
  ])

  const upper = includeLaterInHistory
    ? (laterReset ? laterReset.position : MAX_POSITION)
    : message.position

  const rawRows = (await listDoneHistory(ctx, session._id, boundary.floor, upper))
    .filter((row) => {
      if (includeLaterInHistory && laterReset && row._id === laterReset._id) {
        return false
      }
      if (hasDraft && !includeLaterInHistory && row._id === message._id) {
        return false
      }
      return true
    })
  const ordered = boundary.summary
    ? [
      boundary.summary,
      ...rawRows.filter((row) => row._id !== boundary.summary!._id),
    ]
    : rawRows
  const visible = await Promise.all(
    ordered.map(async (row) => {
      if (row.type === 'mcp' && row.sender.id !== agent._id) return null
      if (!(await contextNoteMatchesVersion(ctx, row))) return null
      return withModelParts(ctx, row)
    }),
  )
  const historyRows = orderContextNotes(visible.filter((row) => row !== null))
  const promptItems = promptEvaluationRows?.length
    ? promptEvaluationRows.map(({ item }) => item)
    : agentPrompts
  const targetIsLast = !hasDraft
    && historyRows.at(-1)?._id === message._id

  return {
    session,
    agent,
    invoker,
    ownerSettings,
    sessionCache,
    mcpServers,
    authorizedRefs,
    promptItems,
    historyRows,
    cacheIdState: state?.cacheId,
    includeTargetInUserMessage: !targetIsLast,
  }
}

async function authorizeManifestRefs(
  ctx: QueryCtx,
  ownerId: Id<'users'>,
  manifest: ToolManifest | undefined,
) {
  const refs = (manifest?.definitions ?? [])
    .map((entry) => entry.definitionRef)
    .filter((ref): ref is string => Boolean(ref))
  if (!refs.length) return []

  const checks = await Promise.all(
    [...new Set(refs)].map(async (ref) => {
      const tool = await ctx.db
        .query('mcpCatalogTools')
        .withIndex('by_definitionRef',
          (q) => q.eq('definitionRef', ref as Id<'_storage'>))
        .unique()
      const catalog = tool ? await ctx.db.get(tool.catalogId) : null
      return catalog?.ownerId === ownerId && catalog.state === 'ready'
        ? ref
        : null
    }),
  )
  return checks.filter((ref): ref is string => ref !== null)
}

async function resolveRewordAgent(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
  userId: Id<'users'>,
  requestedAgentId?: Id<'agents'>,
) {
  const agentId = requestedAgentId ?? session.activeAgentId
  if (!agentId) error('No active agent', 409)
  const agent = await ctx.db.get(agentId)
  if (!agent) error('Agent not found', 404)
  if (agent.ownerId === userId || agent._id === session.activeAgentId) {
    return agent
  }
  const linked = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId_agentId',
      (q) => q.eq('sessionId', session._id).eq('agentId', agent._id))
    .unique()
  if (!linked) error('The requested agent is not available in this chat', 403)
  return agent
}

async function earlierContext(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  message: Doc<'messages'>,
) {
  const upper = message.position
  const { floor, summary } = await readHistoryBoundary(ctx, sessionId, upper, true)
  return {
    bounds: { sessionId, upper, floor, order: 'desc' } satisfies HistoryBounds,
    summary: summary ? await historyText(ctx, summary) : '',
  }
}

async function laterContext(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  message: Doc<'messages'>,
) {
  const floor = message.position
  const reset = await nextContextReset(ctx, sessionId, floor)
  return {
    bounds: {
      sessionId,
      floor,
      upper: reset?.position ?? MAX_POSITION,
      order: 'asc',
    } satisfies HistoryBounds,
  }
}

async function nextContextReset(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  floor: string,
) {
  const slices = await getSessionSegments(ctx, sessionId)
  return findLatestByType(ctx, slices, {
    type: 'contextReset',
    status: 'done',
    order: 'asc',
    bounds: { lower: floor, lowerInclusive: false },
  })
}

async function requireSelection(
  ctx: QueryCtx,
  message: Doc<'messages'>,
  { version, part: { segmentIndex, partIndex } }: RewordReadArgs,
) {
  if (message.status !== 'done' || version !== message.selectedVersion) {
    error('This message changed. Select the text again.', 409)
  }
  const row = await getSegmentRow(ctx, message._id, version, segmentIndex)
  if (!isTextPart(row?.parts[partIndex])) error('Text selection not found', 404)
}

async function resolveRewordModel(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
  userId: Id<'users'>,
  agent: Doc<'agents'>,
  { modelId, effort }: RewordReadArgs,
) {
  const current = effectiveAgentSelection(session, agent.modelOverride)
  const ownsAgent = agent.ownerId === userId
  if (modelId !== current.modelId && (!ownsAgent || agent.modelOverride)) {
    error('The requested model is not available in this chat', 403)
  }
  const credentials = await _getProviderForModel(ctx, {
    ownerId: agent.ownerId,
    modelId,
  })
  if (
    !credentials?.providerId
    || !credentials.model
    || credentials.model.available === false
  ) {
    error('The selected model is unavailable', 409)
  }
  const capability = resolveModelReasoning(
    credentials.providerId,
    credentials.model.reasoning,
  )
  const currentEffort = normalizeReasoningEffort(
    current.reasoningEffort,
    capability,
  )
  const requestedEffort = normalizeReasoningEffort(effort, capability)
  if (
    (!ownsAgent || agent.modelOverride?.reasoningEffort !== undefined)
    && requestedEffort !== currentEffort
  ) {
    error('The requested effort is not available in this chat', 403)
  }
  return { credentials, effort: requestedEffort }
}

async function messageText(ctx: QueryCtx, message: Doc<'messages'>) {
  return textFromParts((await withModelParts(ctx, message)).parts).trim()
}

async function historyText(ctx: QueryCtx, message: Doc<'messages'>) {
  const text = await messageText(ctx, message)
  return text ? `${message.role}: ${text}\n\n` : ''
}

export async function readRewordHistory(
  ctx: QueryCtx,
  { sessionId, floor, upper, order, cursor }: RewordHistoryArgs,
) {
  const slices = await getSessionSegments(ctx, sessionId)
  const clipped = clipSlices(slices, {
    lower: floor,
    lowerInclusive: false,
    upper,
    upperInclusive: false,
  })
  if (clipped.length === 0) {
    return { page: [], isDone: true, cursor: '' }
  }

  const ordered = order === 'desc' ? [...clipped].reverse() : clipped
  const streams = ordered.map((slice) =>
    stream(ctx.db, schema)
      .query('messages')
      .withIndex('by_segmentId_status_contextEligible_position',
        (q) =>
          applyPositionRange(
            q
              .eq('segmentId', slice.segmentId)
              .eq('status', 'done')
              .eq('contextEligible', true),
            slice,
          ))
      .order(order)
      .filterWith(async (message) =>
        message.type !== 'summary'
        && (message.role === 'user' || message.role === 'assistant')
      )
  )

  const combined = streams.length === 1
    ? streams[0]
    : mergedStream(streams, ['position'])
  const result = await combined.paginate({
    cursor,
    numItems: 8,
    maximumRowsRead: 32,
  })
  return {
    page: await Promise.all(result.page.map((message) => historyText(ctx, message))),
    isDone: result.isDone,
    cursor: result.continueCursor,
  }
}
