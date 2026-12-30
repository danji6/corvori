import type { Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import { listVersionHeads, setSelectedVersion } from '../messageContents'
import { textFromParts } from '../messages'
import * as Memberships from '../session/memberships'
import { ensureWritableMessage } from '../session/segmentCow'
import { canReadSegmentMessage } from '../session/segmentReader'
import { reserveRetryStream } from './reserve'
import { latestMessageBefore } from './send'

const PREVIEW_LENGTH = 280

/** Regenerates an agent message in place (or via O(1) CoW override if frozen). */
export async function retryMessage(
  ctx: AuthMutationCtx,
  { sessionId, messageId }: { sessionId: Id<'sessions'>; messageId: Id<'messages'> },
) {
  const { session } = await Memberships.requireMember(
    ctx,
    sessionId,
    ctx.userId,
  )
  Memberships.requireEnabled(session)

  const original = await ctx.db.get(messageId)
  if (!original || !(await canReadSegmentMessage(ctx, session, original))) {
    error('Not found', 404)
  }

  if (await Memberships.getActiveStream(ctx, sessionId)) {
    error('Session is busy', 409)
  }
  if (original.status === 'processing') {
    error('Message is being processed', 409)
  }
  if (
    original.role !== 'assistant'
    || original.type === 'summary'
    || original.sender.type !== 'agent'
  ) error('Only agent messages can be retried', 400)

  const { message } = await ensureWritableMessage(ctx, session, original)
  const boundary = await latestMessageBefore(ctx, sessionId, message.position)

  return reserveRetryStream(ctx, {
    sessionId,
    agentId: original.sender.id,
    invokedBy: ctx.userId,
    messageId: message._id,
    boundaryId: boundary?._id,
  })
}

/** Points a message at a different version (CoW-cloning first if in a shared prefix). */
export async function selectMessageVersion(
  ctx: AuthMutationCtx,
  {
    sessionId,
    messageId,
    version,
  }: { sessionId: Id<'sessions'>; messageId: Id<'messages'>; version: number },
) {
  await Memberships.requireAccess(ctx, sessionId, ctx.userId)
  const session = await ctx.db.get(sessionId)
  if (!session) error('Not found', 404)
  const original = await ctx.db.get(messageId)
  if (!original || !(await canReadSegmentMessage(ctx, session, original))) {
    error('Not found', 404)
  }

  if (await Memberships.getActiveStream(ctx, sessionId)) {
    error('Session is busy', 409)
  }
  if (original.status === 'processing') {
    error('Message is being processed', 409)
  }
  if (version < 1 || version > original.versionCount) {
    error('Invalid version', 400)
  }
  if (version === original.selectedVersion) return

  const { message } = await ensureWritableMessage(ctx, session, original)
  await setSelectedVersion(ctx, sessionId, message, version)
}

export type MessageVersionSummary = {
  version: number
  preview: string
  selected: boolean
}

/** Lists a message's versions with text previews for the switcher UI. */
export async function listMessageVersions(
  ctx: AuthQueryCtx,
  { sessionId, messageId }: { sessionId: Id<'sessions'>; messageId: Id<'messages'> },
): Promise<MessageVersionSummary[]> {
  const access = await Memberships.getAccess(ctx, sessionId, ctx.userId)
  if (!access) return []

  const message = await ctx.db.get(messageId)
  if (!message || !(await canReadSegmentMessage(ctx, sessionId, message))) {
    return []
  }

  const rows = await listVersionHeads(ctx, message)
  return rows.map((row) => ({
    version: row.version,
    preview: textFromParts(row.parts).trim().slice(0, PREVIEW_LENGTH),
    selected: row.version === message.selectedVersion,
  }))
}
