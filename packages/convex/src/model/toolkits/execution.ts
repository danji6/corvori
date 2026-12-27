import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { minRole } from '../../lib/roles'
import type { StreamExecutionArgs } from '../../validators/streams'
import { requireExecution } from '../mcp/operations/access'
import { hasInvocationAccess } from '../mcp/runtime'
import { availableToolkits } from './access'

/** Verifies live stream ownership and toolkit observation access for the invoker. */
export async function requireToolkitExecutionAccess(
  ctx: QueryCtx,
  args: StreamExecutionArgs,
) {
  const stream = await requireExecution(ctx, args)
  const [invoker, agent] = await Promise.all([
    ctx.db.get(stream.invokedBy),
    ctx.db.get(stream.agentId),
  ])
  const canObserveSkills = Boolean(agent?.tools?.includes('skills'))
  if (!invoker || (!minRole(invoker.role, 'admin') && !canObserveSkills)) {
    error('Forbidden', 403)
  }
  if (!(await hasInvocationAccess(ctx, stream.sessionId, stream.invokedBy))) {
    error('Toolkit access revoked', 403)
  }
  return stream
}

export async function executionToolkits(
  ctx: QueryCtx,
  args: StreamExecutionArgs,
) {
  const stream = await requireToolkitExecutionAccess(ctx, args)
  return availableToolkits(ctx, stream.agentId, stream.sessionId)
}
