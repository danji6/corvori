'use node'

import { initialContextWindow } from '@cv/core/discovered-model'
import { MAX_PROMPT_CONTENT_CHARS } from '@cv/core/limits'
import { MAX_REWORD_SELECTION_CHARS, resolveRewordContext, type RewordContext } from '@cv/core/reword'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { getSubject } from '../../functions'
import type { RewordArgs } from '../../validators/reword'
import { estimateTokens } from '../context'
import { buildPromptMessages, buildPrompts, buildSystemPrompt } from '../prompt/prompts'
import { appendOperationMessages, applyPromptCaching } from '../provider/cache'
import { buildPrefixRewordRequest, createOperationMessages, operationPromptText, type PreparedRewordRequest, type RewordRead } from './prefix'
import { surroundingContext } from './surroundingContext'

const DEFAULT_PROMPT = 'Improve clarity and flow.'
const EARLIER_HEADER = '\n\nEarlier messages for reference:\n'
const MESSAGE_HEADER = '\n\nFull message for reference:\n'
const LATER_HEADER = '\n\nLater messages for reference:\n'

export async function reword(ctx: ActionCtx, args: RewordArgs): Promise<string> {
  const subject = await getSubject(ctx)
  const selection = args.selection.trim()
  const instructions = args.prompt.trim() || DEFAULT_PROMPT
  if (!selection || selection.length > MAX_REWORD_SELECTION_CHARS) {
    error('Select a shorter passage to reword', 400)
  }
  if (instructions.length > MAX_PROMPT_CONTENT_CHARS) {
    error('The rewrite instructions are too long', 400)
  }

  const context = resolveRewordContext(args.context)
  const resolved = await ctx.runQuery(internal.chat._readReword, {
    ...args,
    subject,
    context,
  })

  const model = resolved.credentials.model
  const window = initialContextWindow(model)
  const maxOutputTokens = Math.max(
    1,
    Math.min(model?.outputTokens || 4096, Math.floor(window / 2)),
  )
  const inputLimit = window - maxOutputTokens

  const prepared = resolved.prefix
    ? await buildPrefixRewordRequest(ctx, {
      resolved,
      prefix: resolved.prefix,
      context,
      instructions,
      selection,
      inputLimit,
    })
    : await buildBoundedRewordRequest(ctx, {
      resolved,
      context,
      instructions,
      selection,
      inputLimit,
    })

  return completeRewrite(args, resolved, prepared, maxOutputTokens)
}

async function buildBoundedRewordRequest(
  ctx: ActionCtx,
  {
    resolved,
    context,
    instructions,
    selection,
    inputLimit,
  }: {
    resolved: RewordRead
    context: RewordContext
    instructions: string
    selection: string
    inputLimit: number
  },
): Promise<PreparedRewordRequest> {
  const providerId = resolved.credentials.providerId
  const { systemPrompt, remainingPrompts } = buildSystemPrompt(
    resolved.agentPrompts,
    (value) => value,
  )
  const agentMessages = buildPrompts(remainingPrompts, [], (value) => value)
  const agentText = [
    systemPrompt ?? '',
    ...agentMessages.map((message) =>
      typeof message.content === 'string' ? message.content : ''
    ),
  ].join('\n')

  const operationText = operationPromptText(
    buildPromptMessages(resolved.rewordPrompts, (value) => value),
  )
  const basePayload = JSON.stringify({ instructions, selection })
  const headings = (resolved.earlier ? EARLIER_HEADER : '')
    + (resolved.later ? LATER_HEADER : '')
  const available = inputLimit - 64 - await estimateTokens(
    agentText + operationText + basePayload + headings,
  )
  if (available < 0) {
    error('The selection exceeds the model context window', 413)
  }

  const fullMessage = resolved.fullMessage
    ? MESSAGE_HEADER + resolved.fullMessage
    : ''
  const remaining = available - await estimateTokens(fullMessage)
  if (remaining < 0) {
    error(
      'The message exceeds the model context window. Select a model with a larger context window.',
      413,
    )
  }

  const { earlier, later } = await surroundingContext(
    ctx,
    resolved,
    context,
    remaining,
  )
  const operationMessages = createOperationMessages({
    prompts: resolved.rewordPrompts,
    instructions,
    selection,
    earlier,
    fullMessage: resolved.fullMessage,
    later,
  })

  const cached = applyPromptCaching(
    { systemPrompt, messages: agentMessages },
    providerId,
  )
  const request = appendOperationMessages(cached, operationMessages, providerId)

  return {
    system: request.systemPrompt,
    messages: request.messages,
    cacheId: `reword:${resolved.sessionId}:${resolved.agentId}`,
  }
}

async function completeRewrite(
  args: RewordArgs,
  resolved: RewordRead,
  prepared: PreparedRewordRequest,
  maxOutputTokens: number,
) {
  let text: string
  const { completeText } = await import('../provider/completeText')
  try {
    const result = await completeText({
      modelId: args.modelId,
      effort: resolved.effort,
      credentials: resolved.credentials,
      cacheId: prepared.cacheId,
      system: prepared.system,
      messages: prepared.messages,
      toolReplay: prepared.toolReplay,
      toolChoice: prepared.toolChoice,
      maxOutputTokens,
    })
    text = (await result.text).trim()
    if (await result.finishReason === 'length') {
      error(
        'The rewrite reached the model output limit. Try a shorter selection.',
        413,
      )
    }
  } catch (cause) {
    // Preserve user-facing limits and configuration errors from Convex.
    const { ConvexError } = await import('convex/values')
    if (cause instanceof ConvexError) throw cause
    error('Could not generate a rewrite with the selected model', 502)
  }
  if (!text) error('The model returned an empty rewrite', 502)
  return text
}
