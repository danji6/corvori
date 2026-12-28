import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { sessionGroup } from './folderContext'
import { folderWorkspace, readFolderTrail } from './folderTree'
import { moveSearchFolder } from './searchIndex'

/** Moves only the caller's membership, preserving the owner's workspace. */
export async function moveSharedSession(
  ctx: MutationCtx,
  membership: Doc<'userSessions'>,
  folder: Doc<'sessionFolders'> | null,
  unpin?: boolean,
) {
  const trail = folder ? await readFolderTrail(ctx, folder._id, folder.ownerId) : [] // prettier-ignore
  if (trail[0] && folderWorkspace(trail[0])) {
    error('Shared sessions can only be placed in folders without sources', 409)
  }

  const pinned = unpin ? undefined : membership.pinned
  await ctx.db.patch(membership._id, {
    folderId: folder?._id,
    pinned,
    groupKey: sessionGroup(folder?._id, pinned),
  })
  await moveSearchFolder(ctx, membership.sessionId, membership.userId, folder?._id)
}

/** Prevents an organizational folder from gaining sources while it has joined chats. */
export async function assertNoSharedSessions(
  ctx: QueryCtx,
  folderId: Id<'sessionFolders'>,
) {
  const member = await ctx.db
    .query('userSessions')
    .withIndex('by_folderId', (q) => q.eq('folderId', folderId))
    .first()
  if (member) {
    error('Move shared sessions out of this folder before adding sources', 409)
  }
}

/** Returns joined chats to Ungrouped when their personal folder is deleted. */
export async function clearSharedFolder(
  ctx: MutationCtx,
  folderId: Id<'sessionFolders'>,
  targetId?: Id<'sessionFolders'>,
) {
  const members = await ctx.db
    .query('userSessions')
    .withIndex('by_folderId', (q) => q.eq('folderId', folderId))
    .collect()
  for (const member of members) {
    await ctx.db.patch(member._id, {
      folderId: targetId,
      groupKey: sessionGroup(targetId, member.pinned),
    })
    await moveSearchFolder(ctx, member.sessionId, member.userId, targetId)
  }
}
