import { FILE_TEXT_MAX_BYTES } from '../const'
import { block } from '../utils/blocks'
import { utf8ByteLength } from '../utils/size'
import { blockPath } from '../workspace/blocks'
import { MAX_SNAPSHOT_LABEL_CHARS, MAX_TEXT_SNAPSHOT_CHARS } from '../workspace/files'

const FRONTMATTER_PATTERN = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/

export type SkillTextSnapshot = {
  kind: 'text'
  path: string
  content: string
  truncated: boolean
}

export type SkillSkippedSnapshot = {
  kind: 'skipped'
  path: string
  reason: string
}

/** What a persisted `skill-link` part may carry. */
export type SkillLinkSnapshot = SkillTextSnapshot | SkillSkippedSnapshot

export type SkillBlockInput = {
  path: string
  name: string
  skillId?: string
  content: string
}

const label = (value: string) => value.slice(0, MAX_SNAPSHOT_LABEL_CHARS)

/** Removes leading YAML frontmatter from a `SKILL.md` document. */
export function stripSkillFrontmatter(raw: string): string {
  return raw.replace(FRONTMATTER_PATTERN, '').trim()
}

export function isCompleteSkillSnapshot(link: SkillTextSnapshot): boolean {
  return (
    !link.truncated
    && !link.content.includes('\0')
    && link.content.length <= FILE_TEXT_MAX_BYTES
    && utf8ByteLength(link.content) <= FILE_TEXT_MAX_BYTES
  )
}

/** Reapplies snapshot caps to a skill snapshot handed back by the client. */
export function clampSkillSnapshot(
  snapshot: SkillLinkSnapshot,
): SkillLinkSnapshot {
  const path = label(snapshot.path)

  if (snapshot.kind === 'text') {
    return {
      ...snapshot,
      path,
      content: snapshot.content.slice(0, MAX_TEXT_SNAPSHOT_CHARS),
      truncated: snapshot.truncated || snapshot.content.length > MAX_TEXT_SNAPSHOT_CHARS,
    }
  }

  return {
    ...snapshot,
    path,
    reason: label(snapshot.reason),
  }
}

/** Wrap skill instructions in a `<skill path="..." name="..." skill_id="...">` block. */
export function skillBlock({
  path,
  name,
  skillId,
  content,
}: SkillBlockInput): string {
  return block('skill', content, {
    path: blockPath(path),
    name,
    ...(skillId && { skill_id: skillId }),
  })
}
