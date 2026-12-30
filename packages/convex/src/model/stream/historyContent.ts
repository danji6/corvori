'use node'

import { toDirectoryBlock, toFileBlock, toPlanBlock, toSkillBlock } from '@cv/convex/lib/workspace'
import { isCompleteSkillSnapshot, type SkillTextSnapshot } from '@cv/core/skills/snapshot'
import { decodeMcpOutput } from '@cv/core/types/mcp-result'
import type { MessageRole } from '@cv/core/types/roles'
import type { WorkspaceDirectoryLink, WorkspaceSkippedLink, WorkspaceTextLink } from '@cv/core/types/workspace'
import { block } from '@cv/core/utils/blocks'
import { isPlanSnapshotPart } from '@cv/core/utils/presented-plan'
import { isMentionYieldPart } from '@cv/core/utils/yield'
import { blockPath } from '@cv/core/workspace/blocks'
import { isSavedExecResult, isScriptChild } from '@cv/core/workspace/exec'
import { WORKSPACE_BINARY_LINK_REASON, WORKSPACE_TEXT_LIMIT_REASON } from '@cv/core/workspace/files'
import { isCompleteTextSnapshot } from '@cv/core/workspace/snapshot'
import type { UIMessage } from 'ai'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { isShellReportPart, toShellReportBlock } from '../../lib/shellReport'
import { isSideChatMessagePart, toSideChatMessageBlock } from '../../lib/sideChatMessage'
import { isSubagentReportPart, toSubagentReportBlock } from '../../lib/subagent'
import { isShellToolPart, toUserShellBlock } from '../../lib/userShell'
import type { PlanLinkPart } from '../plans'
import { type AttachmentResolveOptions, resolveAttachmentHistoryParts } from './attachmentHistory'
import { hasOutputRef, isFileImagePart, withoutFileImageBytes } from './toolOutput'

export async function resolveParts(
  ctx: ActionCtx,
  parts: unknown[],
  role: MessageRole,
  attachmentOptions: AttachmentResolveOptions,
  expireAttachmentToolPart?: (part: unknown) => unknown,
) {
  const expire = attachmentOptions.toolMediaActive
    ? undefined
    : (expireAttachmentToolPart
      ?? (await import('../tool/attachments')).expireAttachmentToolPart)
  const resolve = async (part: unknown) => {
    if (
      isScriptChild(part) && !attachmentOptions.toolMediaActive
      && !isFileImagePart(part)
    ) return [part]
    if ((part as { type?: string } | null)?.type === 'file') {
      return resolveAttachmentHistoryParts(ctx, part, attachmentOptions)
    }
    const resolved = await resolvePart(ctx, part, role, attachmentOptions)
    if (resolved === undefined) return []
    return [expire?.(resolved) ?? resolved]
  }
  if (attachmentOptions.clips && attachmentOptions.mediaActive) {
    const resolved: unknown[] = []
    // Reserve the clip budget in transcript order before loading another file.
    for (const part of parts) resolved.push(...await resolve(part))
    return resolved as UIMessage['parts']
  }
  const resolved = await Promise.all(parts.map(resolve))
  return resolved.flat() as UIMessage['parts']
}

export async function resolvePart(
  ctx: ActionCtx,
  part: unknown,
  role: MessageRole,
  attachmentOptions: AttachmentResolveOptions,
) {
  if (role === 'user' && isShellToolPart(part)) {
    // Tool parts are stripped off user messages, so this becomes a text part
    return { type: 'text' as const, text: toUserShellBlock(part) }
  }
  if (isFileImagePart(part) && !attachmentOptions.toolMediaActive) {
    return withoutFileImageBytes(part)
  }
  if (isSavedExecResult(part)) return part
  if (hasOutputRef(part)) {
    return resolveOffloadedOutput(ctx, part)
  }
  if (isPlanLinkPart(part)) {
    return { type: 'text' as const, text: toPlanBlock(part.snapshot) }
  }
  if (isPlanSnapshotPart(part)) {
    const snapshot = await ctx.runQuery(internal.plans._readPresentation, {
      id: part.presentationId,
    })
    return snapshot ? { type: 'text' as const, text: toPlanBlock(snapshot) } : undefined
  }
  if (isSubagentReportPart(part)) {
    return { type: 'text' as const, text: toSubagentReportBlock(part) }
  }
  if (isSideChatMessagePart(part)) {
    return { type: 'text' as const, text: toSideChatMessageBlock(part) }
  }
  if (isShellReportPart(part)) {
    return { type: 'text' as const, text: toShellReportBlock(part) }
  }
  if (isMentionYieldPart(part)) {
    return undefined
  }
  if (isFileLinkPart(part)) {
    return resolveFileLink(part)
  }
  if (isSkillLinkPart(part)) {
    return resolveSkillLink(part)
  }
  return part
}

export async function resolveOffloadedOutput(
  ctx: ActionCtx,
  part: { outputRef: Id<'_storage'> },
) {
  const blob = await ctx.storage.get(part.outputRef)
  if (!blob) return part
  try {
    const stored: unknown = JSON.parse(await blob.text())
    const output = typeof stored === 'string' ? decodeMcpOutput(stored) : stored
    return { ...part, output, outputRef: undefined }
  } catch {
    return part
  }
}

function resolveFileLink(
  part: { type: 'file-link'; path: string; snapshot?: unknown },
) {
  // Links snapshotted at send time never touch disk again.
  const snapshot = part.snapshot
  if (isSkippedLink(snapshot)) {
    return skippedFileLink(snapshot.path, snapshot.reason)
  }
  const kind = (snapshot as { kind?: string } | null)?.kind
  if (kind === 'binary' || kind === 'binary-ref') {
    return skippedFileLink(part.path, WORKSPACE_BINARY_LINK_REASON)
  }
  if (isTextOrDirectoryLink(snapshot)) {
    if (snapshot.kind === 'directory') {
      return { type: 'text' as const, text: toDirectoryBlock(snapshot) }
    }
    if (isCompleteTextSnapshot(snapshot)) {
      return { type: 'text' as const, text: toFileBlock(snapshot) }
    }
    return skippedFileLink(snapshot.path, WORKSPACE_TEXT_LIMIT_REASON)
  }
  // Missing snapshots stay unavailable; rereading would rewrite earlier input.
  return unavailableFileLink(part.path)
}

function isSkippedLink(value: unknown): value is WorkspaceSkippedLink {
  const snapshot = value as Partial<WorkspaceSkippedLink> | null
  return snapshot?.kind === 'skipped'
    && typeof snapshot.path === 'string'
    && typeof snapshot.reason === 'string'
}

/** Names a link the user made but that is deliberately not injected. */
export function skippedFileLink(path: string, reason: string) {
  return {
    type: 'text' as const,
    text: block('file', `Not included: ${reason}.`, {
      path: blockPath(path),
      status: 'skipped',
    }),
  }
}

export function unavailableFileLink(path: string) {
  return {
    type: 'text' as const,
    text: block('file', 'This file is no longer available.', {
      path: blockPath(path),
      status: 'unavailable',
    }),
  }
}

type StoredSkillLinkPart = {
  type: 'skill-link'
  name: string
  skillId?: string
  path: string
  snapshot?: unknown
}

function resolveSkillLink(part: StoredSkillLinkPart) {
  // Skills snapshotted at send time never touch disk again.
  const snapshot = part.snapshot
  if (isSkippedLink(snapshot)) {
    return skippedSkillLink(part, snapshot.reason, snapshot.path)
  }
  if (isSkillTextSnapshot(snapshot)) {
    if (isCompleteSkillSnapshot(snapshot)) {
      return { type: 'text' as const, text: toSkillBlock(part, snapshot) }
    }
    return skippedSkillLink(part, WORKSPACE_TEXT_LIMIT_REASON, snapshot.path)
  }
  return unavailableSkillLink(part)
}

export function skippedSkillLink(
  part: Pick<StoredSkillLinkPart, 'name' | 'skillId' | 'path'>,
  reason: string,
  path = part.path,
) {
  return {
    type: 'text' as const,
    text: block('skill', `Not included: ${reason}.`, {
      path: blockPath(path),
      name: part.name,
      ...(part.skillId && { skill_id: part.skillId }),
      status: 'skipped',
    }),
  }
}

export function unavailableSkillLink(
  part: Pick<StoredSkillLinkPart, 'name' | 'skillId' | 'path'>,
) {
  return {
    type: 'text' as const,
    text: block('skill', 'This skill is no longer available.', {
      path: blockPath(part.path),
      name: part.name,
      ...(part.skillId && { skill_id: part.skillId }),
      status: 'unavailable',
    }),
  }
}

export function isSkillLinkPart(part: unknown): part is StoredSkillLinkPart {
  return (
    typeof part === 'object'
    && part !== null
    && 'type' in part
    && part.type === 'skill-link'
    && 'name' in part
    && typeof (part as { name: unknown }).name === 'string'
    && 'path' in part
    && typeof (part as { path: unknown }).path === 'string'
  )
}

function isSkillTextSnapshot(value: unknown): value is SkillTextSnapshot {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return false
  }
  const link = value as Record<string, unknown>
  return (
    link.kind === 'text'
    && typeof link.path === 'string'
    && typeof link.content === 'string'
    && typeof link.truncated === 'boolean'
  )
}

export function isPlanLinkPart(part: unknown): part is PlanLinkPart {
  return (
    typeof part === 'object'
    && part !== null
    && 'type' in part
    && part.type === 'plan-link'
    && 'snapshot' in part
    && typeof (part as { snapshot: unknown }).snapshot === 'object'
  )
}

export function isFileLinkPart(
  part: unknown,
): part is { type: 'file-link'; path: string; snapshot?: unknown } {
  return (
    typeof part === 'object'
    && part !== null
    && 'type' in part
    && part.type === 'file-link'
    && 'path' in part
    && typeof (part as { path: unknown }).path === 'string'
  )
}

function isTextOrDirectoryLink(
  value: unknown,
): value is WorkspaceTextLink | WorkspaceDirectoryLink {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return false
  }

  const link = value as Record<string, unknown>
  if (typeof link.path !== 'string') return false

  if (link.kind === 'text') {
    return (
      typeof link.content === 'string' && typeof link.truncated === 'boolean'
    )
  }

  if (link.kind === 'directory') {
    return (
      Array.isArray(link.entries)
      && link.entries.every((entry) => typeof entry === 'string')
      && typeof link.truncated === 'boolean'
    )
  }

  return false
}
