'use node'

import { FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import { parseSkillReference } from '@cv/core/mentions/skills'
import { isCompleteSkillSnapshot, type SkillLinkSnapshot, stripSkillFrontmatter } from '@cv/core/skills/snapshot'
import type { ComposerSkillEntry, SkillCatalogEntry } from '@cv/core/skills/types'
import { stableStringify } from '@cv/core/stable-json'
import type { FolderWorkspace } from '@cv/core/types/workspace'
import { WORKSPACE_TEXT_LIMIT_REASON } from '@cv/core/workspace/files'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { getSubject } from '../../functions'
import type { ListComposerSkillsArgs, ResolvedSkillLink, ResolveSkillLinksArgs } from '../../validators/skills'
import { postSidecar } from '../sidecar'
import { toolkitRequest } from '../toolkits/transport'
import { combinedSkillCatalog } from './catalog'
import type { AgentWithHome } from './homes'
import { resolvePersonalWorkspace } from './runtime'

const MAX_COMPOSER_SKILLS = 500
const MAX_SKILL_REFS_PER_MESSAGE = 50

type SkillReadResponse = {
  content: string
  truncated: boolean
}

/** Lists all skills available to the active agent and session for composer `$` autocomplete. */
export async function listComposerSkills(
  ctx: ActionCtx,
  args: ListComposerSkillsArgs,
): Promise<ComposerSkillEntry[]> {
  const subject = await getSubject(ctx)
  const { entries, workspace } = await loadComposerCatalog(ctx, subject, args)
  return entries
    .filter((entry): entry is SkillCatalogEntry & { skill_id: string } =>
      Boolean(!entry.error && entry.skill_id)
    )
    .map((entry) => ({
      skillId: entry.skill_id,
      name: entry.name,
      description: entry.description,
      origin: entry.origin ?? 'Agent',
      path: displaySkillPath(entry, workspace),
    }))
}

/**
 * Resolves `$skill` mentions against the session's live skill catalog and
 * snapshots each matched `SKILL.md` body at send time.
 */
export async function resolveSkillLinks(
  ctx: ActionCtx,
  args: ResolveSkillLinksArgs,
): Promise<ResolvedSkillLink[]> {
  const subject = await getSubject(ctx)
  const refs = dedupeRefs(args.refs)
  if (!refs.length) return []

  const { entries, workspace } = await loadComposerCatalog(ctx, subject, {
    sessionId: args.sessionId,
  })
  const usable = entries.filter(
    (entry): entry is SkillCatalogEntry & { skill_id: string } =>
      Boolean(!entry.error && entry.skill_id),
  )

  const matched = matchRequestedRefs(refs, usable, workspace)
  const results = await Promise.all(
    matched.map((item) => snapshotMatchedSkill(ctx, subject, args.sessionId, item)),
  )
  return results
}

async function loadComposerCatalog(
  ctx: ActionCtx,
  subject: string,
  args: ListComposerSkillsArgs,
) {
  const scope = await ctx.runQuery(internal.skills._getComposerSkillContext, {
    subject,
    ...args,
  })

  const agentHomeReady = scope.agent
    && !scope.agent.fileOperationId
    && !scope.agent.home?.operationId
  const workspace = agentHomeReady
    ? await resolvePersonalWorkspace(scope.agent!, scope.workspace)
    : scope.workspace
  const catalogAgent: AgentWithHome | null = agentHomeReady ? scope.agent : null

  const page = await combinedSkillCatalog(
    ctx,
    catalogAgent,
    workspace,
    { limit: MAX_COMPOSER_SKILLS },
    scope.toolkits,
  )

  return { entries: page.entries, workspace }
}

type MatchedSkill =
  | {
    kind: 'entry'
    entry: SkillCatalogEntry & { skill_id: string }
    path: string
  }
  | {
    kind: 'ambiguous'
    name: string
    choices: string[]
    path: string
  }

function dedupeRefs(rawRefs: string[]): string[] {
  const seen = new Set<string>()
  const refs: string[] = []
  for (const raw of rawRefs) {
    const parsed = parseSkillReference(raw)
    if (!parsed || seen.has(parsed.ref)) continue
    seen.add(parsed.ref)
    refs.push(parsed.ref)
    if (refs.length >= MAX_SKILL_REFS_PER_MESSAGE) break
  }
  return refs
}

function matchRequestedRefs(
  refs: string[],
  usable: Array<SkillCatalogEntry & { skill_id: string }>,
  workspace: FolderWorkspace | undefined,
): MatchedSkill[] {
  const byId = new Map(usable.map((entry) => [entry.skill_id, entry]))
  const byName = new Map<string, Array<SkillCatalogEntry & { skill_id: string }>>()
  for (const entry of usable) {
    const list = byName.get(entry.name)
    if (list) list.push(entry)
    else byName.set(entry.name, [entry])
  }

  const seenIds = new Set<string>()
  const matched: MatchedSkill[] = []
  for (const ref of refs) {
    if (ref.includes('@')) {
      const entry = byId.get(ref)
      if (!entry || seenIds.has(entry.skill_id)) continue
      seenIds.add(entry.skill_id)
      matched.push({
        kind: 'entry',
        entry,
        path: displaySkillPath(entry, workspace),
      })
      continue
    }

    const candidates = byName.get(ref)
    if (!candidates?.length) continue
    if (candidates.length === 1) {
      const entry = candidates[0]!
      if (seenIds.has(entry.skill_id)) continue
      seenIds.add(entry.skill_id)
      matched.push({
        kind: 'entry',
        entry,
        path: displaySkillPath(entry, workspace),
      })
      continue
    }

    const key = `ambiguous:${ref}`
    if (seenIds.has(key)) continue
    seenIds.add(key)
    matched.push({
      kind: 'ambiguous',
      name: ref,
      choices: candidates.map((entry) => entry.skill_id),
      path: ref,
    })
  }
  return matched
}

async function snapshotMatchedSkill(
  ctx: ActionCtx,
  subject: string,
  sessionId: Id<'sessions'>,
  item: MatchedSkill,
): Promise<ResolvedSkillLink> {
  if (item.kind === 'ambiguous') {
    const choices = item.choices.map((id) => `$${id}`).join(', ')
    return {
      name: item.name,
      skillId: item.name,
      path: item.path,
      snapshot: {
        kind: 'skipped',
        path: item.path,
        reason: `more than one skill is named "${item.name}" (${choices})`,
      },
    }
  }

  const { entry, path } = item
  const base = {
    name: entry.name,
    skillId: entry.skill_id,
    path,
    origin: entry.origin,
  }
  try {
    const read = await readComposerSkill(ctx, subject, sessionId, entry.skill_id)
    return { ...base, snapshot: toSkillSnapshot(path, read) }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'skill instructions unavailable'
    return {
      ...base,
      snapshot: { kind: 'skipped', path, reason },
    }
  }
}

function toSkillSnapshot(
  path: string,
  read: SkillReadResponse,
): SkillLinkSnapshot {
  if (read.truncated) {
    return { kind: 'skipped', path, reason: WORKSPACE_TEXT_LIMIT_REASON }
  }
  const body = stripSkillFrontmatter(read.content)
  const snapshot = {
    kind: 'text' as const,
    path,
    content: body,
    truncated: false,
  }
  if (!isCompleteSkillSnapshot(snapshot)) {
    return { kind: 'skipped', path, reason: WORKSPACE_TEXT_LIMIT_REASON }
  }
  return snapshot
}

async function readComposerSkill(
  ctx: ActionCtx,
  subject: string,
  sessionId: Id<'sessions'>,
  skillId: string,
): Promise<SkillReadResponse> {
  const separator = skillId.indexOf('@')
  const name = skillId.slice(0, separator)
  const source = skillId.slice(separator + 1)
  const base = {
    subject,
    sessionId,
    name,
    offset: 0,
    length: FILE_TEXT_MAX_BYTES,
  }

  if (source === 'agent') {
    const access = await ctx.runQuery(
      internal.skills._composerAssignedSkillAccess,
      base,
    )
    const result = await postSidecar<SkillReadResponse>(
      '/agent-files/read-skill',
      access,
    )
    const current = await ctx.runQuery(
      internal.skills._composerAssignedSkillAccess,
      base,
    )
    if (stableStringify(access) !== stableStringify(current)) {
      error('Agent skill access changed while reading', 409)
    }
    return result
  }

  if (source.startsWith('project:')) {
    const sourceId = source.slice('project:'.length)
    const args = { ...base, sourceId }
    const access = await ctx.runQuery(
      internal.skills._composerProjectSkillAccess,
      args,
    )
    const result = await postSidecar<SkillReadResponse>(
      '/agent-files/read-project-skill',
      access,
    )
    const current = await ctx.runQuery(
      internal.skills._composerProjectSkillAccess,
      args,
    )
    if (stableStringify(access) !== stableStringify(current)) {
      error('Project skill access changed while reading', 409)
    }
    return result
  }

  if (source.startsWith('toolkit:')) {
    const toolkitName = source.slice('toolkit:'.length)
    const args = { ...base, toolkitName }
    const { toolkitId, ...access } = await ctx.runQuery(
      internal.skills._composerToolkitSkillAccess,
      args,
    )
    const result = await toolkitRequest<SkillReadResponse>('read', access)
    const current = await ctx.runQuery(
      internal.skills._composerToolkitSkillAccess,
      args,
    )
    if (stableStringify({ toolkitId, ...access }) !== stableStringify(current)) {
      error('Toolkit skill access changed while reading', 409)
    }
    return result
  }

  error('Invalid skill_id', 400)
}

function displaySkillPath(
  entry: SkillCatalogEntry & { skill_id: string },
  workspace: FolderWorkspace | undefined,
): string {
  const source = entry.skill_id.slice(entry.skill_id.indexOf('@') + 1)
  if (source === 'agent') return `agent://skills/${entry.name}/SKILL.md`
  if (source.startsWith('project:')) {
    const sourceId = source.slice('project:'.length)
    const primary = workspace?.sources?.[0]
    if (primary && primary.id === sourceId) {
      return `.agents/skills/${entry.name}/SKILL.md`
    }
  }
  return entry.path
}
