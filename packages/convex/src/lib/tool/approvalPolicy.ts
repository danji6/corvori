import { type ApprovalHold, type ApprovalRememberOption, getCommand, toolDisplayName } from '@cv/core/approval-presentation'
import { browserOrigin } from '@cv/core/browser'
import { requestsHostShell } from '@cv/core/shell/access-request'
import * as ToolNames from '@cv/core/tool-names'
import { mcpProtocolBrokerSchema } from '@cv/core/types/mcp-protocol'
import type { ToolApprovals } from '@cv/core/types/tools'
import type { PathApprovalStatus } from '@cv/core/workspace/path-policy'

import { analyzeShellCommand, isFileMutationTool, isFileTool, isPathForbidden, isReadOnlyShellCommand } from './approval'
import { hostSessionGrant, type ShellHostReview } from './shellHostApproval'

type RememberOptions = {
  toolName: string
  input: unknown
  approvals?: ToolApprovals
  hold: ApprovalHold
  mode?: string
  paths?: string[]
  hostReview?: ShellHostReview
}

export function toolRememberOption({
  toolName,
  input,
  approvals,
  hold,
  mode,
  paths,
  hostReview,
}: RememberOptions): ApprovalRememberOption | undefined {
  if (
    toolName === ToolNames.READ_FILE_TOOL_NAME
    || toolName === ToolNames.ATTACH_FILE_TOOL_NAME
  ) {
    return
  }
  if (hold === 'paths') {
    if (!isFileTool(toolName)) return
    return {
      remember: 'paths',
      details: { kind: 'paths', values: paths ?? [] },
    }
  }

  if (hold === 'host') {
    const grant = hostSessionGrant(input, hostReview, approvals, mode)
    if (!grant) return
    return {
      remember: 'patterns',
      details: {
        kind: 'shell',
        values: grant.list === 'shell' ? grant.patterns : [grant.command],
      },
    }
  }
  if (hold !== null || isFileMutationTool(toolName)) return
  return ordinaryRememberOption(toolName, input, approvals)
}

function ordinaryRememberOption(
  toolName: string,
  input: unknown,
  approvals?: ToolApprovals,
): ApprovalRememberOption | undefined {
  if (toolName === ToolNames.BROWSER_TOOL_NAME) {
    const origin = browserOrigin(input)
    if (!origin) return
    return {
      remember: 'patterns',
      details: { kind: 'browser', values: [origin] },
    }
  }
  if (toolName === ToolNames.SHELL_TOOL_NAME) {
    const command = getCommand(input)
    if (!command || requestsHostShell(input)) return
    const { unapproved } = analyzeShellCommand(command, approvals?.shell ?? [])
    if (!unapproved.length) return
    return {
      remember: 'patterns',
      details: { kind: 'shell', values: unapproved },
    }
  }

  if (toolName === ToolNames.MCP_PROTOCOL_TOOL_NAME) {
    const request = mcpProtocolBrokerSchema.safeParse(input)
    if (request.success) {
      return {
        remember: 'patterns',
        details: {
          kind: 'mcpRequest',
          values: [JSON.stringify(request.data, null, 2)],
        },
      }
    }
  }

  return {
    remember: 'patterns',
    details: {
      kind: toolName === ToolNames.CALL_MCP_TOOL_NAME ? 'mcpTool' : 'tool',
      values: [toolDisplayName(toolName, input)],
    },
  }
}

export function approvalHold(
  toolName: string,
  input: unknown,
  mode: string | undefined,
  pathStatus?: PathApprovalStatus,
): ApprovalHold {
  if (toolName !== ToolNames.SHELL_TOOL_NAME) {
    if (isFileTool(toolName) && pathStatus) return pathStatus
    const path = (input as { path?: string } | undefined)?.path
    return typeof path === 'string' && isPathForbidden(path)
      ? 'forbidden'
      : null
  }

  const command = getCommand(input)
  if (command === null) return null
  if (requestsHostShell(input)) return mode === 'plan' ? 'plan' : 'host'
  if (pathStatus === 'forbidden') return 'forbidden'
  if (mode === 'plan' && !isReadOnlyShellCommand(command)) return 'plan'
  return null
}
