import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { collectToolOutputStorageIds } from './stream/toolOutput'

/** Records an additional owner for a storage blob shared by a CoW clone. */
export async function retainStorageBlob(
  ctx: MutationCtx,
  storageId: Id<'_storage'>,
) {
  const existing = await ctx.db
    .query('storageBlobRefs')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .unique()

  if (existing) {
    await ctx.db.patch(existing._id, { count: existing.count + 1 })
    return
  }

  // Implicit count was 1 (original owner); cloning brings it to 2.
  await ctx.db.insert('storageBlobRefs', { storageId, count: 2 })
}

/** Releases one owner of a storage blob, deleting the blob only when unshared. */
export async function releaseStorageBlob(
  ctx: MutationCtx,
  storageId: Id<'_storage'>,
) {
  const existing = await ctx.db
    .query('storageBlobRefs')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .unique()

  if (existing) {
    if (existing.count > 2) {
      await ctx.db.patch(existing._id, { count: existing.count - 1 })
    } else {
      await ctx.db.delete(existing._id)
    }
    return
  }

  await ctx.storage.delete(storageId).catch(() => {})
}

/** Returns true when more than one content row currently references the blob. */
export async function isStorageBlobShared(
  ctx: QueryCtx,
  storageId: Id<'_storage'>,
): Promise<boolean> {
  const existing = await ctx.db
    .query('storageBlobRefs')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .unique()
  return existing !== null
}

/** Retains every tool-output and link-preview image blob referenced by a content row. */
export async function retainContentRowBlobs(
  ctx: MutationCtx,
  row: Pick<Doc<'messageContents'>, 'parts' | 'linkPreviews'>,
) {
  const ids = new Set<Id<'_storage'>>(collectToolOutputStorageIds(row.parts))
  for (const entry of row.linkPreviews ?? []) {
    if (entry.state === 'ready' && entry.imageStorageId) {
      ids.add(entry.imageStorageId)
    }
  }
  for (const storageId of ids) {
    await retainStorageBlob(ctx, storageId)
  }
}
