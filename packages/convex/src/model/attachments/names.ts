import { attachmentNameSuffix, namelessAttachment, suffixFilename } from '@cv/core/utils/attachment-names'

import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { getSessionSegments, positionInSlice } from '../session/segments'

type AttachmentName = {
  sessionId: Id<'sessions'>
  filename: string
  mediaType: string
}

/** Allocates a filename in the same transaction that inserts the attachment. */
export async function allocateAttachmentName(
  ctx: MutationCtx,
  { sessionId, filename, mediaType }: AttachmentName,
) {
  const slices = await getSessionSegments(ctx, sessionId)

  const taken = async (name: string) => {
    const direct = await ctx.db
      .query('attachments')
      .withIndex('by_sessionId_filename',
        (q) => q.eq('sessionId', sessionId).eq('filename', name))
      .first()
    if (direct) return true

    for (const slice of slices) {
      const inherited = await ctx.db
        .query('attachments')
        .withIndex('by_segmentId_filename',
          (q) => q.eq('segmentId', slice.segmentId).eq('filename', name))
        .collect()
      for (const row of inherited) {
        if (!row.messageId) return true
        const msg = await ctx.db.get(row.messageId)
        if (
          msg
          && msg.segmentId === slice.segmentId
          && positionInSlice(msg.position, slice)
        ) {
          return true
        }
      }
    }
    return false
  }

  if (filename.trim() && !(await taken(filename))) return filename

  const base = filename.trim() ? filename : namelessAttachment(mediaType)
  let candidate = base
  for (let attempt = 0; attempt < 3; attempt++) {
    candidate = suffixFilename(base, attachmentNameSuffix())
    if (!(await taken(candidate))) return candidate
  }

  let number = 2
  while (await taken(suffixFilename(candidate, number))) number++
  return suffixFilename(candidate, number)
}
