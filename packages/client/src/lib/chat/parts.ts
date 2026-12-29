import type { FileItem } from '@/hooks'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { DeleteMessageAttachmentArgs } from '@cv/convex/validators/messages'
import * as ToolNames from '@cv/core/tool-names'
import type { YieldToolOutput } from '@cv/core/types'
import type { ShellReportPart } from '@cv/core/types/tools'
import type { WorkspaceLinkSnapshot } from '@cv/core/types/workspace'
import { isPlanPresentationPart } from '@cv/core/utils/presented-plan'
import { collapseToolError } from '@cv/core/utils/tool-errors'
import { isMentionYieldPart } from '@cv/core/utils/yield'
import type { FileUIPart, ToolUIPart, UIMessage } from 'ai'
import { isFileUIPart, isReasoningUIPart, isTextUIPart, isToolUIPart } from './ui-parts'

export type PartGroup =
  | { type: 'single'; part: UIMessage['parts'][number]; index: number }
  | { type: 'files'; parts: FileUIPart[]; startIndex: number }
  | { type: 'tools'; parts: ToolUIPart[]; startIndex: number }

/**
 * A `@path/to/file` workspace reference. The optional snapshot (text/directory
 * only) is stored server-side for stable provider history and stripped before
 * reaching the client, so it is generally absent here.
 */
export type FileLinkPart = {
  type: 'file-link'
  path: string
  snapshot?: WorkspaceLinkSnapshot<Id<'_storage'>>
}

export function isFileLinkPart(part: unknown): part is FileLinkPart {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: string }).type === 'file-link'
  )
}

/**
 * A `$skill` reference snapshotted at send time. Snapshot bodies are
 * stripped server-side before reaching the client.
 */
export type SkillLinkPart = {
  type: 'skill-link'
  name: string
  skillId: string
  path: string
  origin?: string
  skippedReason?: string
}

export function isSkillLinkPart(part: unknown): part is SkillLinkPart {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: string }).type === 'skill-link'
  )
}

export type PlanLinkPart = {
  type: 'plan-link'
  /** Snapshot content is stripped before reaching the client. */
  snapshot: { content?: string; status: 'draft' | 'approved' }
}

export function isPlanLinkPart(part: unknown): part is PlanLinkPart {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: string }).type === 'plan-link'
  )
}

/**
 * A finished sub-agent's report, delivered to the parent session
 * as its own message.
 */
export type SubagentReportPart = {
  type: 'subagent-report'
  sessionId: string
  agentName: string
  title?: string
  status: 'complete' | 'failed' | 'stopped'
  text: string
}

export function isSubagentReportPart(
  part: unknown,
): part is SubagentReportPart {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: string }).type === 'subagent-report'
  )
}

export type { ShellReportPart } from '@cv/core/types/tools'

const SHELL_REPORT_STATUS_LABELS: Record<ShellReportPart['status'], string> = {
  done: 'finished',
  killed: 'was killed',
  timeout: 'timed out',
  lost: 'could no longer be tracked',
  failed: 'could not be checked',
}

export function isShellReportPart(part: unknown): part is ShellReportPart {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: string }).type === 'shell-report'
  )
}

/** Finds the shell report part on a message, if present. */
export function findShellReportPart(
  parts: readonly unknown[],
): ShellReportPart | undefined {
  return parts.find(isShellReportPart)
}

/** Formats the concise label shown for a background shell report. */
export function shellReportLabel(
  part: ShellReportPart,
  jobNumber: number | undefined = part.jobNumber,
): string {
  const job = jobNumber === undefined ? 'Shell job' : `Shell job #${jobNumber}`
  const failed = part.status === 'done'
    && part.exitCode != null
    && part.exitCode !== 0
  const outcome = failed
    ? `exited with code ${part.exitCode}`
    : SHELL_REPORT_STATUS_LABELS[part.status]
  return `${job} ${outcome}`
}

export function groupParts(parts: UIMessage['parts']): PartGroup[] {
  const groups: PartGroup[] = []
  let i = 0

  while (i < parts.length) {
    if (isFileUIPart(parts[i])) {
      const startIndex = i
      const fileParts: FileUIPart[] = []

      while (i < parts.length && isFileUIPart(parts[i])) {
        fileParts.push(parts[i] as FileUIPart)
        i++
      }

      groups.push({ type: 'files', parts: fileParts, startIndex })
      continue
    }

    if (parts[i].type === ToolNames.TASK_TOOL_PART_TYPE) {
      const startIndex = i
      const toolParts: ToolUIPart[] = []

      while (i < parts.length) {
        toolParts.push(parts[i] as ToolUIPart)
        const next = nextContentIndex(parts, i + 1)
        if (
          next >= parts.length
          || parts[next].type !== ToolNames.TASK_TOOL_PART_TYPE
        ) {
          i++
          break
        }
        i = next
      }

      groups.push({ type: 'tools', parts: toolParts, startIndex })
      continue
    }

    groups.push({ type: 'single', part: parts[i], index: i })
    i++
  }

  return groups
}

const groupCache = new WeakMap<UIMessage['parts'], PartGroup[]>()

export function groupPartsCached(parts: UIMessage['parts']): PartGroup[] {
  let groups = groupCache.get(parts)
  if (!groups) {
    groups = groupParts(parts)
    groupCache.set(parts, groups)
  }
  return groups
}

export function groupKey(group: PartGroup): string {
  if (group.type === 'tools') {
    return `tools:${group.parts[0]?.toolCallId ?? group.startIndex}`
  }
  if (group.type === 'files') {
    return `files:${group.startIndex}`
  }

  const { part, index } = group
  const presentation: unknown = part
  if (isPlanPresentationPart(presentation)) return `plan:${presentation.presentationId}`
  if (isMentionYieldPart(presentation)) return `mention-yield:${presentation.yieldId}`
  if (isToolUIPart(part)) return `tool:${part.toolCallId}`
  // Other parts have no id
  return `${part.type}:${index}`
}

/** Whether a group renders the given tool call. */
export function groupHasToolCall(
  group: PartGroup,
  toolCallId: string,
): boolean {
  if (group.type === 'tools') {
    return group.parts.some((part) => part.toolCallId === toolCallId)
  }
  if (group.type === 'files') return false
  return isToolUIPart(group.part) && group.part.toolCallId === toolCallId
}

/** Settled hand-off outcome folded into a message's footer row. */
export type FooterHandoff =
  | { accepted: true; agent: string }
  | { accepted: false; reason?: string }

/** Extracts a settled hand-off summary for footer folding, or null if it stays inline. */
export function settledHandoffFromPart(part: unknown): FooterHandoff | null {
  if (isMentionYieldPart(part)) {
    if (part.state === 'accepted') {
      return { accepted: true, agent: part.agent ?? part.targetName }
    }
    if (part.state === 'declined') {
      return { accepted: false, ...(part.reason && { reason: part.reason }) }
    }
    return null
  }

  const candidate = part as UIMessage['parts'][number]
  if (
    isToolUIPart(candidate)
    && candidate.type === ToolNames.YIELD_TOOL_PART_TYPE
    && candidate.state === 'output-available'
  ) {
    const output = candidate.output as YieldToolOutput | undefined
    if (output?.accepted === true) {
      return { accepted: true, agent: output.agent }
    }
    if (output?.accepted === false) {
      return {
        accepted: false,
        ...(output.reason && { reason: output.reason }),
      }
    }
  }

  return null
}

/** Whether a part group is a settled hand-off rendered in the message footer. */
export function isFoldedFooterHandoffGroup(group: PartGroup): boolean {
  return group.type === 'single' && settledHandoffFromPart(group.part) !== null
}

/** Returns the latest settled hand-off on a message, if any. */
export function findSettledHandoff(
  message: UIMessage,
): FooterHandoff | undefined {
  for (let index = message.parts.length - 1; index >= 0; index--) {
    const handoff = settledHandoffFromPart(message.parts[index])
    if (handoff) return handoff
  }
}

export function isRenderablePartGroup(group: PartGroup): boolean {
  if (group.type === 'files' || group.type === 'tools') {
    return group.parts.length > 0
  }

  const { part } = group

  if (isPlanPresentationPart(part)) {
    return true
  }
  if (isFileLinkPart(part) || isSkillLinkPart(part) || isPlanLinkPart(part)) {
    return true
  }
  if (isSubagentReportPart(part) || isShellReportPart(part) || isMentionYieldPart(part)) {
    return true
  }
  if (isTextUIPart(part) || isReasoningUIPart(part)) {
    return part.text.trim().length > 0
  }
  if (isToolUIPart(part)) {
    return part.type !== 'dynamic-tool'
  }

  return false
}

export function groupPartIndices(
  messageParts: UIMessage['parts'],
  group: PartGroup,
): number[] {
  if (group.type === 'single') return [group.index]
  return group.parts
    .map((part) => messageParts.indexOf(part))
    .filter((index) => index >= 0)
}

/** Addresses one part within a message's selected version. */
export type PartAddress = { segmentIndex: number; partIndex: number }

/** Expresses a selected attachment as a checked transcript part selection. */
export function attachmentPartSelection({
  address,
  expectedVersion,
  expectedSegmentPartCount,
  expectedFileKey,
}: DeleteMessageAttachmentArgs) {
  return {
    addresses: [address],
    expected: {
      version: expectedVersion,
      partCount: expectedSegmentPartCount,
      keys: [expectedFileKey],
    },
  }
}

/** Addresses of a group's parts within its segment. */
export function groupPartAddresses(
  segmentIndex: number,
  segmentParts: UIMessage['parts'],
  group: PartGroup,
): PartAddress[] {
  return groupPartIndices(segmentParts, group).map((partIndex) => ({
    segmentIndex,
    partIndex,
  }))
}

/**
 * The address of a group's first part. The server expands it across all
 * later parts and segments for "delete from here".
 */
export function fromAddressForGroup(
  segmentIndex: number,
  group: PartGroup,
): PartAddress {
  return {
    segmentIndex,
    partIndex: group.type === 'single' ? group.index : group.startIndex,
  }
}

export function isPreliminary(part: ToolUIPart): boolean {
  return (
    part.state === 'output-available'
    && Boolean((part as { preliminary?: boolean }).preliminary)
  )
}

export function getToolStatus(
  part: ToolUIPart,
): 'pending' | 'running' | 'complete' | 'error' {
  switch (part.state) {
    case 'input-streaming':
      return 'running'
    case 'input-available':
    case 'approval-requested':
    case 'approval-responded':
      return 'pending'
    case 'output-available':
      if (getToolErrorText(part)) return 'error'
      if (isPreliminary(part)) return 'running'
      return 'complete'
    case 'output-error':
    case 'output-denied':
      return 'error'
    default:
      return 'pending'
  }
}

export function isToolInFlight(part: ToolUIPart): boolean {
  if (getToolStatus(part) === 'running') return true

  return part.state === 'input-available' || part.state === 'approval-responded'
}

export function hasToolFailed(part: ToolUIPart, forceError = false): boolean {
  return (
    part.state !== 'output-denied'
    && (forceError || getToolStatus(part) === 'error')
  )
}

export function getToolErrorText(part: ToolUIPart) {
  if (part.state !== 'output-error') return undefined
  return part.errorText === undefined
    ? undefined
    : collapseToolError(part.errorText)
}

export function buildFileItemFromPart(
  part: FileUIPart,
  id: string,
  originalUrl?: string,
  previewUrl?: string,
  shareUrl?: string,
  byteLength?: number,
): FileItem {
  const isPlaceholder = part.url.startsWith('attachment:')
  const isDataUrl = part.url.startsWith('data:')

  const isKnownUrl = isDataUrl || part.url.startsWith('http')
    || part.url.startsWith('blob:')

  let type = part.mediaType ?? 'application/octet-stream'
  if (isDataUrl && !part.mediaType) {
    const matches = part.url.match(/^data:([^;]+)/)
    if (matches) type = matches[1]
  }

  const url = isPlaceholder
    ? (previewUrl ?? originalUrl ?? part.url)
    : isKnownUrl
    ? part.url
    : `data:${type};base64,${part.url}`

  let filename = part.filename
  if (!filename) {
    if (isDataUrl || isPlaceholder || !isKnownUrl) {
      const extension = type.split('/')[1]?.split('+')[0] || 'bin'
      filename = `attachment.${extension}`
    } else {
      filename = part.url.split('/').pop()?.split('?')[0] || 'attachment'
    }
  }

  return {
    id,
    url,
    originalUrl,
    shareUrl,
    byteLength,
    file: new File([], filename, { type }),
  }
}

function nextContentIndex(parts: UIMessage['parts'], from: number): number {
  // Find the next part that is not a step boundary, so tool runs
  // split across steps still group together.
  let i = from
  while (i < parts.length && parts[i].type === 'step-start') i++
  return i
}
