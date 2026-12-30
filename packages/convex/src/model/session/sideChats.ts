import type { Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import { insertSideChatNote } from '../chat/notes'
import { sessionGroup } from './folderContext'
import { getActiveStream, getMember, requireOwner } from './memberships'
import { indexSession } from './searchIndex'

export type SideChatListItem = {
  _id: Id<'sessions'>
  _creationTime: number
  title?: string
  firstMessagePreview?: string
  lastMessagePreview?: string
  lastMessageAt?: number
  activeAgentId?: Id<'agents'>
  branchedFrom?: {
    sessionId: Id<'sessions'>
    messageId: Id<'messages'>
  }
  branchPosition?: string
  isStreaming: boolean
}

/** Lists active (unpromoted) side chats belonging to a parent session. */
export async function listSideChats(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
): Promise<SideChatListItem[]> {
  const member = await getMember(ctx, sessionId, ctx.userId)
  if (!member || member.session.ownerId !== ctx.userId || member.session.parent) {
    return []
  }

  const rootId = member.session.sideChat?.parentSessionId ?? sessionId
  const rows = await ctx.db
    .query('sessions')
    .withIndex('by_sideChatParentId', (q) => q.eq('sideChat.parentSessionId', rootId))
    .collect()

  const owned = rows.filter(
    (row) => row.ownerId === ctx.userId && !row.parent && !row.sessionFilesPending,
  )
  owned.sort((a, b) =>
    (b.lastMessageAt ?? b._creationTime) - (a.lastMessageAt ?? a._creationTime)
  )

  return Promise.all(
    owned.map(async (session) => {
      const stream = await getActiveStream(ctx, session._id)
      return {
        _id: session._id,
        _creationTime: session._creationTime,
        title: session.title,
        firstMessagePreview: session.firstMessagePreview,
        lastMessagePreview: session.lastMessagePreview,
        lastMessageAt: session.lastMessageAt,
        activeAgentId: session.activeAgentId,
        branchedFrom: session.branchedFrom,
        branchPosition: session.sideChat?.branchPosition,
        isStreaming: Boolean(stream),
      }
    }),
  )
}

/** Promotes a side chat into a full standalone session in the left sidebar. */
export async function promoteSideChat(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
): Promise<{ sessionId: Id<'sessions'> }> {
  const { session, membership } = await requireOwner(ctx, sessionId, ctx.userId)
  if (!session.sideChat) error('Session is not a side chat', 409)
  if (session.contextLock) error('Folder sources are being updated', 409)

  const now = session.lastMessageAt ?? Date.now()
  await ctx.db.patch(sessionId, {
    sideChat: undefined,
    folderId: session.folderId,
    lastMessageAt: now,
  })

  await ctx.db.patch(membership._id, {
    hidden: undefined,
    groupKey: sessionGroup(session.folderId, membership.pinned),
    lastMessageAt: now,
    title: session.title,
  })

  await indexSession(ctx, sessionId)

  await insertSideChatNote(ctx, {
    sessionId,
    agentId: session.activeAgentId,
    userId: ctx.userId,
    phase: 'promoted',
  })

  return { sessionId }
}
