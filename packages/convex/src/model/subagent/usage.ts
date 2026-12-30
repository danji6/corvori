import type { Id } from '../../_generated/dataModel'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import { readSegmentPage } from '../session/segmentReader'
import { getSessionSegments } from '../session/segments'

type UsageShape = { inputTokens?: number } | undefined

/** Input tokens sent on a session's most recent request. */
export async function lastRequestInputTokens(
  ctx: AuthQueryCtx | AuthMutationCtx,
  sessionId: Id<'sessions'>,
): Promise<number | null> {
  const slices = await getSessionSegments(ctx, sessionId)
  const { page: recent } = await readSegmentPage(ctx, slices, {
    order: 'desc',
    maxRows: 10,
  })

  for (const message of recent) {
    const usage = message.metadata?.usage as UsageShape
    if (usage?.inputTokens != null) return usage.inputTokens
  }

  return null
}
