import * as ToolNames from '@cv/core/tool-names'
import { SEND_MESSAGE_TO_MAIN_DESCRIPTION, SEND_MESSAGE_TO_TASK_OR_MAIN_DESCRIPTION, TOOL_DESCRIPTIONS } from '@cv/core/types'

import { taskFields } from './collaborationFields'

export type SendMessageToolOptions = {
  canMessageTasks?: boolean
  canMessageMain?: boolean
}

export async function createSendMessageTool(
  options: SendMessageToolOptions = {},
) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  const canMessageMain = Boolean(options.canMessageMain)
  const canMessageTasks = options.canMessageTasks ?? !canMessageMain

  if (canMessageMain) {
    const description = canMessageTasks
      ? SEND_MESSAGE_TO_TASK_OR_MAIN_DESCRIPTION
      : SEND_MESSAGE_TO_MAIN_DESCRIPTION
    const taskDescription = canMessageTasks
      ? 'Exact assigned task name, or "main" (or omit) to message the main chat'
      : 'Target chat. Omit or pass "main" to message the main chat'
    return tool({
      description,
      inputSchema: z.object({
        task: z.string().trim().min(1).optional().describe(taskDescription),
        message: z.string().trim().min(1),
      }),
    })
  }

  return tool({
    description: TOOL_DESCRIPTIONS[ToolNames.SEND_MESSAGE_TOOL_NAME],
    inputSchema: z.object({
      task: z.string().trim().min(1).describe('Exact assigned task name'),
      message: z.string().trim().min(1),
    }),
  })
}

/**
 * Delegates a task to a spawnable sub-agent. The engine spawns a hidden
 * background child session and settles the tool part with a started
 * acknowledgment, and the child's report arrives later as its own
 * message in the parent session (see model/stream/subagents.ts).
 */
export async function createTaskTool(roster: string) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])

  return tool({
    description: `${
      TOOL_DESCRIPTIONS[ToolNames.TASK_TOOL_NAME]
    }\n\nAvailable agents:\n${roster}`,
    inputSchema: z.object(taskFields),
  })
}
