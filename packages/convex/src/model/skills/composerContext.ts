import { isSkillName } from '@cv/core/skills/names'
import { normalizeToolkitName } from '@cv/core/types/toolkit'

import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { sharedSessionId } from '../../lib/subagent'
import type { ComposerProjectSkillReadArgs, ComposerSkillContextArgs, ComposerSkillReadArgs, ComposerToolkitSkillReadArgs } from '../../validators/skills'
import { requireFolder } from '../session/folderContext'
import { requireEnabled, requireMember } from '../session/memberships'
import { availableToolkits } from '../toolkits/access'
import { findUserBySubject } from '../users'
import { requireOwnedAgent } from './access'
import { agentWithHome } from './homes'
import { isSkillEnabled } from './preferences'

async function requireUser(ctx: QueryCtx, subject: string) {
  const user = await findUserBySubject(ctx, subject)
  if (!user) error('Profile not initialized', 409)
  return user
}

async function composerSessionScope(
  ctx: QueryCtx,
  subject: string,
  sessionId: Id<'sessions'>,
) {
  const user = await requireUser(ctx, subject)
  const { session } = await requireMember(ctx, sessionId, user._id)
  requireEnabled(session)
  const agent = session.activeAgentId
    ? await agentWithHome(ctx, session.activeAgentId)
    : null
  return {
    rootId: sharedSessionId(session),
    session,
    agent,
  }
}

/** Resolves the session or draft workspace, active agent, and available toolkits for composer skills. */
export async function composerSkillContext(
  ctx: QueryCtx,
  args: ComposerSkillContextArgs,
) {
  if (args.sessionId) {
    const { rootId, session, agent } = await composerSessionScope(
      ctx,
      args.subject,
      args.sessionId,
    )
    const workspace = session.contextLock ? undefined : session.workspace
    const toolkits = agent && !session.contextLock
      ? await availableToolkits(ctx, agent._id, session._id)
      : []
    return {
      rootId,
      sessionId: session._id,
      agent,
      workspace,
      toolkits,
    }
  }

  const user = await requireUser(ctx, args.subject)
  const agent = args.agentId
    ? await agentWithHome(
      ctx,
      (await requireOwnedAgent(ctx, args.agentId, user._id))._id,
    )
    : null
  const folder = args.folderId
    ? await requireFolder(ctx, args.folderId, user._id)
    : null
  const toolkits = agent ? await availableToolkits(ctx, agent._id) : []
  return {
    rootId: undefined,
    sessionId: undefined,
    agent,
    workspace: folder?.workspace,
    toolkits,
  }
}

/** Resolves an enabled personal skill for any authenticated session member during composer send. */
export async function composerAssignedSkillAccess(
  ctx: QueryCtx,
  args: ComposerSkillReadArgs,
) {
  if (!isSkillName(args.name)) error('Invalid agent skill name', 400)

  const { agent } = await composerSessionScope(ctx, args.subject, args.sessionId)
  if (!agent) {
    error('Agent skill unavailable', 404)
  }
  if (agent.fileOperationId || agent.home?.operationId) {
    error('Personal folder is being updated', 409)
  }

  const { homeId, home } = agent
  if (!homeId || !home?.path) error('Agent skill unavailable', 404)

  const assignment = await ctx.db
    .query('agentSkills')
    .withIndex('by_homeId_name', (q) => q.eq('homeId', homeId).eq('name', args.name))
    .unique()
  if (assignment?.ownerId !== agent.ownerId) {
    error('Agent skill unavailable', 403)
  }
  if (!isSkillEnabled(agent, assignment.skillId)) {
    error('Agent skill unavailable', 403)
  }

  return {
    homeId,
    path: home.path,
    revision: home.revision,
    ownerId: agent.ownerId,
    agentId: agent._id,
    originAgentId: home.originAgentId,
    name: args.name,
    resource: 'SKILL.md',
    offset: args.offset,
    length: args.length,
  }
}

/** Resolves an enabled project `.agents/skills` source for any session member during composer send. */
export async function composerProjectSkillAccess(
  ctx: QueryCtx,
  args: ComposerProjectSkillReadArgs,
) {
  if (!isSkillName(args.name)) error('Invalid project skill name', 400)

  const { rootId, session, agent } = await composerSessionScope(
    ctx,
    args.subject,
    args.sessionId,
  )
  if (session.contextLock) error('Folder sources are being updated', 409)

  const workspace = session.workspace
  const source = workspace?.sources?.find((item) => item.id === args.sourceId)
  if (
    !workspace
    || !source
    || workspace.agentOnly
    || source.discoverSkills === false
  ) error('Project skill unavailable', 403)

  return {
    root: source.path,
    agentDir: agent?.home?.path,
    sessionId: rootId,
    workspaceId: workspace.workspaceId,
    revision: workspace.revision ?? 0,
    name: args.name,
    resource: 'SKILL.md',
    offset: args.offset,
    length: args.length,
  }
}

/** Resolves an enabled linked toolkit skill for any session member during composer send. */
export async function composerToolkitSkillAccess(
  ctx: QueryCtx,
  args: ComposerToolkitSkillReadArgs,
) {
  if (!isSkillName(args.name)) error('Invalid toolkit skill name', 400)

  const { session, agent } = await composerSessionScope(
    ctx,
    args.subject,
    args.sessionId,
  )
  if (session.contextLock) error('Folder sources are being updated', 409)
  if (!agent) error('Toolkit skill unavailable', 404)

  const toolkitName = normalizeToolkitName(args.toolkitName)
  const rows = await availableToolkits(ctx, agent._id, session._id)
  const matches = rows.filter(
    (row) => normalizeToolkitName(row.name) === toolkitName,
  )
  const row = matches[0]
  if (matches.length > 1) {
    error('Toolkit name is ambiguous; rename one toolkit', 409)
  }
  if (!row?.skillsEnabled || row.disabledSkills.includes(args.name)) {
    error('Toolkit skill unavailable', 403)
  }

  return {
    toolkitId: row._id,
    root: row.root,
    revision: row.revision,
    name: args.name,
    resource: 'SKILL.md',
    offset: args.offset,
    length: args.length,
  }
}
