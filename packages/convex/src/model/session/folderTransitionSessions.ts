import { transitionActive } from '@cv/core/workspace/transition'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { revoke as revokeMcp } from '../mcp/runtime'
import { sessionGroup } from './folderContext'
import { moveSearchFolder } from './searchIndex'
import { positionInSlice, sessionSlices } from './segments'
import { getState, patchState } from './state'

export async function sessionFamilies(ctx: QueryCtx, roots: Doc<'sessions'>[]) {
  const result = [...roots]
  const seen = new Set(roots.map((session) => session._id))

  for (let index = 0; index < result.length; index++) {
    const currentId = result[index]!._id
    const [children, sideChats] = await Promise.all([
      ctx.db
        .query('sessions')
        .withIndex('by_parentSessionId', (q) => q.eq('parent.sessionId', currentId))
        .collect(),
      ctx.db
        .query('sessions')
        .withIndex('by_sideChatParentId',
          (q) => q.eq('sideChat.parentSessionId', currentId))
        .collect(),
    ])
    for (const child of [...children, ...sideChats]) {
      if (seen.has(child._id)) error('Invalid session hierarchy', 409)
      seen.add(child._id)
      result.push(child)
    }
  }

  return result
}

async function hasProcessingMessage(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
): Promise<boolean> {
  const slices = await sessionSlices(ctx, session)
  for (const slice of slices) {
    const docs = await ctx.db
      .query('messages')
      .withIndex('by_segmentId_status',
        (q) => q.eq('segmentId', slice.segmentId).eq('status', 'processing'))
      .collect()
    if (docs.some((doc) => positionInSlice(doc.position, slice))) return true
  }
  return false
}

export async function assertSessionsIdle(
  ctx: MutationCtx,
  sessions: Doc<'sessions'>[],
) {
  for (const session of sessions) {
    const [stream, pending] = await Promise.all([
      ctx.db
        .query('streams')
        .withIndex('by_sessionId', (q) => q.eq('sessionId', session._id))
        .first(),
      hasProcessingMessage(ctx, session),
    ])
    if (stream || pending || transitionActive(session.contextLock)) {
      error(
        'Wait for sessions and their tools to finish before changing sources',
        409,
      )
    }
  }
}

export async function invalidateWorkspaces(
  ctx: MutationCtx,
  sessions: Doc<'sessions'>[],
) {
  for (const session of sessions) {
    await revokeMcp(
      ctx,
      { sessionId: session._id },
      'Workspace authority changed',
    )
    const state = await getState(ctx, session._id)
    if (state?.toolApprovals?.paths || state?.pathApprovalRevision) {
      await patchState(ctx, session._id, {
        toolApprovals: { ...state.toolApprovals, paths: undefined },
        pathApprovalRevision: undefined,
      })
    }
  }
}

/** Changes organizational placement without touching other members' folders. */
export async function placeSession(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  folderId?: Id<'sessionFolders'>,
  unpin?: boolean,
) {
  await ctx.db.patch(session._id, { folderId })
  const members = await ctx.db
    .query('userSessions')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', session._id))
    .collect()
  for (const member of members) {
    if (member.role !== 'owner') continue
    const pinned = unpin ? undefined : member.pinned
    await ctx.db.patch(member._id, {
      pinned,
      groupKey: sessionGroup(folderId, pinned),
    })
  }
  await moveSearchFolder(ctx, session._id, session.ownerId, folderId)
}
