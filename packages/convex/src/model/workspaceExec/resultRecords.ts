import * as ToolNames from '@cv/core/tool-names'
import { execResultNumber } from '@cv/core/workspace/exec'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { LoadExecResultArgs } from '../../validators/execResults'
import { positionInSlice, sessionSlices } from '../session/segments'
import { ownsExecution } from '../stream/execution'
import type { ScriptPart } from './parts'

/** Locates the blob only through the session that owns the current execution. */
export async function savedExecResult(
  ctx: QueryCtx,
  args: LoadExecResultArgs,
) {
  const number = execResultNumber(args.id)
  if (number === undefined) return null

  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return null

  const session = await ctx.db.get(stream.sessionId)
  if (!session) return null

  const ref = await findVisibleExecResult(ctx, session, number)
  if (!ref) return null

  const row = await ctx.db.get(ref.contentId)
  if (!row || row.messageId !== ref.messageId || !ownsResult(row, ref)) {
    return null
  }

  return { storageId: ref.storageId, bytes: ref.bytes }
}

async function findVisibleExecResult(
  ctx: QueryCtx,
  session: Doc<'sessions'>,
  number: number,
): Promise<Doc<'execResults'> | null> {
  const slices = await sessionSlices(ctx, session)

  // Search slices newest-first so CoW override copies win over excised originals.
  for (let i = slices.length - 1; i >= 0; i--) {
    const slice = slices[i]
    const candidates = await ctx.db
      .query('execResults')
      .withIndex('by_segmentId_number',
        (q) => q.eq('segmentId', slice.segmentId).eq('number', number))
      .collect()

    for (const ref of candidates) {
      const message = await ctx.db.get(ref.messageId)
      if (
        message
        && message.segmentId === slice.segmentId
        && positionInSlice(message.position, slice)
      ) {
        return ref
      }
    }
  }

  return null
}

function ownsResult(row: Doc<'messageContents'>, ref: Doc<'execResults'>) {
  const owner = (row.parts as ScriptPart[]).find((part) =>
    part?.type === ToolNames.EXEC_TOOL_PART_TYPE
    && part.toolCallId === ref.toolCallId
    && part.cellId === ref.cellId
  )
  if (ref.sequence !== undefined) {
    return owner?.storedExecResults?.some((result) =>
      result.number === ref.number && result.storageId === ref.storageId
    )
  }
  return owner?.state === 'output-available'
    && owner.execResultNumber === ref.number && owner.outputRef === ref.storageId
}

export async function removeExecResultForBlob(
  ctx: MutationCtx,
  storageId: Id<'_storage'>,
  messageId?: Id<'messages'>,
) {
  const refs = await ctx.db
    .query('execResults')
    .withIndex('by_storageId', (q) => q.eq('storageId', storageId))
    .collect()
  for (const ref of refs) {
    if (messageId === undefined || ref.messageId === messageId) {
      await ctx.db.delete(ref._id)
    }
  }
}

export async function removeExecResultsForMessage(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
) {
  const refs = await ctx.db
    .query('execResults')
    .withIndex('by_messageId_version_call', (q) => q.eq('messageId', messageId))
    .collect()
  for (const ref of refs) await ctx.db.delete(ref._id)
}
