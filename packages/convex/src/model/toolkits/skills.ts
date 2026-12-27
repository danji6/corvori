import { normalizeToolkitName } from '@cv/core/types/toolkit'

import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { ToolkitSkillReadArgs } from '../../validators/skills'
import type { StreamExecutionArgs } from '../../validators/streams'
import { requireExecution } from '../mcp/operations/access'
import { hasInvocationAccess } from '../mcp/runtime'
import { getSessionWithWorkspace } from '../session/folderContext'
import { requireEnabled } from '../session/memberships'
import { skillWorkspaceContext } from '../tool/filesystemContext'
import { availableToolkits } from './access'

/** Resolves a toolkit skill through current session, membership, and component policy. */
export async function skillAccess(ctx: QueryCtx, args: ToolkitSkillReadArgs) {
  const stream = await requireExecution(ctx, args)
  const [invoker, agent] = await Promise.all([
    ctx.db.get(stream.invokedBy),
    ctx.db.get(stream.agentId),
  ])

  if (!invoker) error('Forbidden', 403)
  if (
    !(await hasInvocationAccess(ctx, stream.sessionId, stream.invokedBy))
    || !agent?.tools?.includes('skills')
  ) error('Skill access revoked', 403)

  const session = await getSessionWithWorkspace(ctx, stream.sessionId)
  if (!session) error('Skill session unavailable', 404)
  requireEnabled(session)
  if (session.contextLock) error('Folder sources are being updated', 409)

  const { name, resource, offset, length } = args
  const toolkitName = normalizeToolkitName(args.toolkitName)
  const rows = await availableToolkits(ctx, stream.agentId, stream.sessionId)
  const matches = rows.filter((row) => normalizeToolkitName(row.name) === toolkitName)
  const row = matches[0]
  if (matches.length > 1) {
    error('Toolkit name is ambiguous; rename one toolkit', 409)
  }
  if (!row?.skillsEnabled || row.disabledSkills.includes(name)) {
    error('Toolkit skill unavailable', 403)
  }

  return {
    toolkitId: row._id,
    root: row.root,
    revision: row.revision,
    name,
    resource,
    offset,
    length,
  }
}

export async function skillContext(ctx: QueryCtx, args: StreamExecutionArgs) {
  const stream = await requireExecution(ctx, args)
  if (!(await hasInvocationAccess(ctx, stream.sessionId, stream.invokedBy))) {
    error('Skill access revoked', 403)
  }
  const context = await skillWorkspaceContext(ctx, args)
  if (!context.agent.tools?.includes('skills')) {
    error('Skill access revoked', 403)
  }
  return {
    ...context,
    sessionId: stream.sessionId,
  }
}
