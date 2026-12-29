'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'
import type { ReasoningEffort } from '@cv/core/types'

import type { ToolReplay } from '../tool/sessionTools'
import type { ProviderCredentials } from './providers'

type BaseCompletion = {
  modelId: string
  effort?: ReasoningEffort
  sendReasoning?: boolean
  credentials: ProviderCredentials
  cacheId: string
  maxOutputTokens: number
  toolReplay?: ToolReplay
  toolChoice?: 'none'
}

type PromptCompletion = BaseCompletion & {
  system: string
  prompt: string
  messages?: undefined
}

type MessagesCompletion = BaseCompletion & {
  system?: string
  messages: ModelMessage[]
  prompt?: undefined
}

type Completion = PromptCompletion | MessagesCompletion

/** Runs a single text completion with the connection's supported transport. */
export async function completeText(request: Completion) {
  const [{ getProviderOptions }, { generateText, streamText }] = await Promise.all([
    import('./options'),
    import('ai'),
  ])
  const resolved = await getProviderOptions(
    request.modelId,
    request.effort,
    request.credentials,
    { placeholderResolvers: { cacheId: () => request.cacheId } },
  )

  const hasReplayTools = Boolean(request.toolReplay?.wireDefinitions.length)
  let model = resolved.languageModel
  if (hasReplayTools && request.toolReplay) {
    const { replayLanguageModel } = await import('../tool/dispatchTransport')
    model = await replayLanguageModel(model, request.toolReplay)
  }

  const generate = request.credentials.auth === 'chatgpt'
    ? streamText
    : generateText
  const shared = {
    model,
    ...(request.system !== undefined && { system: request.system }),
    ...(hasReplayTools && request.toolChoice && { toolChoice: request.toolChoice }),
    maxRetries: 1,
    maxOutputTokens: request.maxOutputTokens,
    providerOptions: resolved.providerOptions,
    ...(request.sendReasoning !== false && { reasoning: resolved.reasoning }),
  }
  return request.messages
    ? generate({ ...shared, allowSystemInMessages: true, messages: request.messages })
    : generate({ ...shared, prompt: request.prompt })
}
