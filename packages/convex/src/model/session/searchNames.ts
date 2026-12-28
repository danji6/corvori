import { toDisplayName } from '@cv/core/utils/names'
import type { WithoutSystemFields } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { namePayload } from './searchKeys'

export type SearchName = WithoutSystemFields<Doc<'sessionSearchNames'>>

export function nameScope(kind: SearchName['kind']): SearchName['scope'] {
  return kind === 'folder' ? 'folder' : 'participant'
}

export function findName(ctx: MutationCtx, userId: Id<'users'>, key: string) {
  return ctx.db.query('sessionSearchNames')
    .withIndex('by_key', q => q.eq('key', key).eq('userId', userId))
    .unique()
}

/** One searchable name per viewer and identity, shared by all their sessions. */
export async function saveName(ctx: MutationCtx, name: SearchName) {
  const existing = await findName(ctx, name.userId, name.key)
  if (!existing) {
    await ctx.db.insert('sessionSearchNames', name)
    return
  }
  const changed = existing.fragments !== name.fragments
    || existing.oversize !== name.oversize
    || existing.scope !== name.scope
  if (changed) {
    await ctx.db.patch(existing._id, {
      fragments: name.fragments,
      oversize: name.oversize,
      scope: name.scope,
    })
  }
}

export async function indexFolder(
  ctx: MutationCtx,
  folder: Pick<Doc<'sessionFolders'>, '_id' | 'ownerId' | 'name'>,
) {
  await saveName(ctx, {
    userId: folder.ownerId,
    key: 'folder:' + folder._id,
    kind: 'folder',
    scope: 'folder',
    ...namePayload(folder.name),
  })
}

export async function removeFolderName(ctx: MutationCtx, folder: Doc<'sessionFolders'>) {
  const row = await findName(ctx, folder.ownerId, 'folder:' + folder._id)
  if (row) await ctx.db.delete(row._id)
}

export async function renameParticipant(ctx: MutationCtx, key: string, name?: string) {
  const rows = await ctx.db.query('sessionSearchNames')
    .withIndex('by_key', q => q.eq('key', key)).collect()
  const payload = namePayload(toDisplayName(name))
  const changed = rows.filter(
    row => row.fragments !== payload.fragments || row.oversize !== payload.oversize,
  )
  await Promise.all(
    changed.map(row =>
      ctx.db.patch(row._id, {
        fragments: payload.fragments,
        oversize: payload.oversize,
      })
    ),
  )
}
