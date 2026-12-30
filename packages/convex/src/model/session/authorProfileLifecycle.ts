import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { removeIfUnreferenced } from '../avatars'
import { listOverrides } from './authorProfiles'

/** Copies per-session display profile overrides into a branched or duplicated session. */
export async function duplicateSessionProfiles(
  ctx: MutationCtx,
  source: Id<'sessions'>,
  sessionId: Id<'sessions'>,
) {
  const overrides = await listOverrides(ctx, source)
  for (const { sender, name, avatarId } of overrides) {
    await ctx.db.insert('sessionProfiles', {
      sessionId,
      sender,
      name,
      avatarId,
    })
  }
}

/** Removes per-session display profile overrides on session teardown. */
export async function removeSessionProfiles(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const overrides = await listOverrides(ctx, sessionId)
  const avatars = new Set<Id<'avatars'>>()
  for (const { _id, avatarId } of overrides) {
    if (avatarId) avatars.add(avatarId)
    await ctx.db.delete(_id)
  }
  for (const id of avatars) await removeIfUnreferenced(ctx, id)
}
