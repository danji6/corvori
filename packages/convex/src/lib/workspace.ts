import type { SkillTextSnapshot } from '@cv/core/skills/snapshot'
import { skillBlock } from '@cv/core/skills/snapshot'
import type { WorkspaceDirectoryLink, WorkspaceTextLink } from '@cv/core/types/workspace'
import { block, closeBlock, openBlock } from '@cv/core/utils/blocks'
import { blockPath, fileBlock } from '@cv/core/workspace/blocks'

import { SHELL_REPORT_PREFIX } from './shellReport'
import { SIDE_CHAT_MESSAGE_PREFIX } from './sideChatMessage'
import { SUBAGENT_REPORT_PREFIX } from './subagent'
import { USER_SHELL_BLOCK_PREFIX } from './userShell'

export const FILE_BLOCK_PREFIXES = ['<file path="', '<directory path="']
export const SKILL_BLOCK_PREFIX = '<skill path="'
export const PLAN_BLOCK_PREFIX = '<plan status="'
export const SUMMARY_BLOCK_TAG = 'summary'

/** All injected context blocks (skipped by sender name prefixing). */
export const INJECTED_BLOCK_PREFIXES = [
  ...FILE_BLOCK_PREFIXES,
  SKILL_BLOCK_PREFIX,
  PLAN_BLOCK_PREFIX,
  SUBAGENT_REPORT_PREFIX,
  SIDE_CHAT_MESSAGE_PREFIX,
  USER_SHELL_BLOCK_PREFIX,
  SHELL_REPORT_PREFIX,
]

export function toPlanBlock(snapshot: { content: string; status: string }) {
  return block('plan', snapshot.content, { status: snapshot.status })
}

export function toFileBlock(link: WorkspaceTextLink) {
  return fileBlock(link.path, link.content)
}

export function toDirectoryBlock(link: WorkspaceDirectoryLink) {
  return block('directory', link.entries.join('\n'), {
    path: blockPath(link.path),
  })
}

export function toSkillBlock(
  part: { name: string; skillId?: string; path: string },
  snapshot: SkillTextSnapshot,
) {
  return skillBlock({
    path: snapshot.path || part.path,
    name: part.name,
    skillId: part.skillId,
    content: snapshot.content,
  })
}

export function openFileBlock(path: string) {
  return openBlock('file', { path: blockPath(path) })
}

export function closeFileBlock() {
  return closeBlock('file')
}
