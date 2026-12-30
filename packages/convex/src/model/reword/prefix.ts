'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'
import { ATTACHMENT_CLIPS_TOTAL_BYTES } from '@cv/core/attachment-embedding'
import type { RewordContext } from '@cv/core/reword'
import { selectedBuiltinTools } from '@cv/core/tool-capabilities'
import { TOOL_CONTEXT_POLICY_VERSION } from '@cv/core/tool-context'
import type { Prompt } from '@cv/core/types/prompts'

import type { Doc, Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { estimateTokens } from '../context'
import { buildPromptMessages, buildSystemPrompt } from '../prompt/prompts'
import { appendOperationMessages, applyPromptCaching } from '../provider/cache'
import { supportsAttachmentClips } from '../provider/options'
import { buildProviderHistory } from '../stream/history'
import { providerPrefixDigest } from '../stream/providerCacheId'
import type { StreamContext } from '../stream/types'
import { prepareCachedToolReplay, type ToolReplay } from '../tool/sessionTools'
import type { readReword } from './reads'
import { surroundingContext } from './surroundingContext'

export type RewordRead = Awaited<ReturnType<typeof readReword>>
export type PrefixRead = NonNullable<RewordRead['prefix']>

const LATER_HEADER = '\n\nLater messages for reference:\n'
const MESSAGE_HEADER = '\n\nFull message for reference:\n'

type PrefixRequestOptions = {
  resolved: RewordRead
  prefix: PrefixRead
  context: RewordContext
  instructions: string
  selection: string
  inputLimit: number
}

export type PreparedRewordRequest = {
  system?: string
  messages: ModelMessage[]
  cacheId: string
  toolReplay?: ToolReplay
  toolChoice?: 'none'
}

/** Builds a cache-preserving reword request on top of the session's frozen prefix. */
export async function buildPrefixRewordRequest(
  ctx: ActionCtx,
  {
    resolved,
    prefix,
    context,
    instructions,
    selection,
    inputLimit,
  }: PrefixRequestOptions,
): Promise<PreparedRewordRequest> {
  const providerId = resolved.credentials.providerId
  const { systemPrompt, remainingPrompts } = buildSystemPrompt(
    prefix.promptItems,
    (value) => value,
  )
  const toolReplay = await prepareCachedToolReplay(
    ctx,
    prefix.sessionCache.tools!,
    prefix.authorizedRefs,
  )

  const operationPromptMessages = buildPromptMessages(
    resolved.rewordPrompts,
    (value) => value,
  )
  const laterText = await readBoundedLater(
    ctx,
    resolved,
    context,
    inputLimit,
    operationPromptText(operationPromptMessages),
    instructions,
    selection,
    prefix.includeTargetInUserMessage ? resolved.fullMessage : '',
  )
  const operationMessages = createOperationMessages({
    prompts: resolved.rewordPrompts,
    instructions,
    selection,
    fullMessage: prefix.includeTargetInUserMessage ? resolved.fullMessage : undefined,
    later: laterText,
  })

  const streamData = buildReadOnlyStreamContext(prefix)
  const toolNames = prefix.sessionCache.tools?.names
    ?? selectedBuiltinTools(prefix.agent.tools)
  const messages = await buildProviderHistory(ctx, streamData, remainingPrompts, {
    clips: {
      supported: supportsAttachmentClips(providerId),
      remainingBytes: ATTACHMENT_CLIPS_TOTAL_BYTES,
      warnings: [],
    },
    toolNames,
    manifestVersion: prefix.sessionCache.tools?.version ?? TOOL_CONTEXT_POLICY_VERSION,
    contextId: prefix.sessionCache.tools?.contextId,
    historyRows: prefix.historyRows,
    trim: {
      contextWindow: inputLimit,
      systemPrompt,
      messages: operationMessages,
      enforceContextWindow: true,
      tools: {},
      toolReplay,
    },
  })

  const cached = applyPromptCaching({ systemPrompt, messages }, providerId)
  const request = appendOperationMessages(cached, operationMessages, providerId)
  const cacheId = await resolveReadOnlyCacheId(prefix, {
    sessionId: prefix.session._id,
    systemPrompt,
    remainingPrompts,
    wireDefinitions: toolReplay.wireDefinitions,
  })

  return {
    system: request.systemPrompt,
    messages: request.messages,
    cacheId,
    toolReplay,
    // Anthropic keys its message cache on tool_choice even for read-only replay.
    toolChoice: providerId === 'anthropic' ? undefined : 'none',
  }
}

export function createOperationMessages({
  prompts,
  instructions,
  selection,
  earlier,
  fullMessage,
  later,
}: {
  prompts: Prompt[]
  instructions: string
  selection: string
  earlier?: string
  fullMessage?: string
  later?: string
}): ModelMessage[] {
  const payload = JSON.stringify({ instructions, selection })
    + (earlier ? `\n\nEarlier messages for reference:\n${earlier}` : '')
    + (fullMessage ? `${MESSAGE_HEADER}${fullMessage}` : '')
    + (later ? `${LATER_HEADER}${later}` : '')

  return [
    ...buildPromptMessages(prompts, (value) => value),
    { role: 'user', content: payload },
  ]
}

export function operationPromptText(messages: ModelMessage[]): string {
  return messages
    .map((message) => (typeof message.content === 'string' ? message.content : ''))
    .join('\n')
}

async function readBoundedLater(
  ctx: ActionCtx,
  resolved: RewordRead,
  context: RewordContext,
  inputLimit: number,
  promptText: string,
  instructions: string,
  selection: string,
  fullMessage: string,
) {
  if (!resolved.later || context.after === 0 || context.after === 'full') {
    return ''
  }
  const overhead = await estimateTokens(
    promptText
      + JSON.stringify({ instructions, selection })
      + (fullMessage ? MESSAGE_HEADER + fullMessage : '')
      + LATER_HEADER,
  )
  const budget = Math.max(0, Math.min(context.after, inputLimit - overhead - 64))
  if (budget <= 0) return ''
  const { later } = await surroundingContext(
    ctx,
    { earlier: undefined, later: resolved.later },
    { before: 0, after: context.after },
    budget,
  )
  return later
}

async function resolveReadOnlyCacheId(
  prefix: PrefixRead,
  input: Parameters<typeof providerPrefixDigest>[0],
) {
  const sessionId = prefix.session._id
  const baseline = prefix.cacheIdState
  if (!baseline) return sessionId
  const route = baseline.route ?? sessionId
  const digest = await providerPrefixDigest(input)
  if (baseline.switchedAgents || baseline.agentId !== prefix.agent._id) {
    return baseline.prefixDigest === digest ? route : digest
  }
  return route
}

/** Shapes the read-only reword snapshot for `buildProviderHistory`. */
function buildReadOnlyStreamContext(prefix: PrefixRead): StreamContext {
  const syntheticStream = {
    _id: `reword:${prefix.session._id}` as Id<'streams'>,
    sessionId: prefix.session._id,
    agentId: prefix.agent._id,
    generation: 0,
    invokedBy: prefix.invoker._id,
    command: { kind: 'invoke' as const },
    state: {
      processingMessageId: '' as Id<'messages'>,
    },
    omitActiveMedia: false,
  } as unknown as StreamContext['stream']

  return {
    session: prefix.session as StreamContext['session'],
    agent: prefix.agent as StreamContext['agent'],
    invoker: prefix.invoker as Doc<'users'>,
    ownerSettings: prefix.ownerSettings,
    settings: prefix.ownerSettings,
    sessionCache: prefix.sessionCache,
    mcpServers: prefix.mcpServers as StreamContext['mcpServers'],
    stream: syntheticStream,
  } as unknown as StreamContext
}
