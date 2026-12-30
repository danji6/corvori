import { toDisplayName, toOptionalName } from '@cv/core/utils/names'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import { authorKey, type MessageSender } from '../../validators/messages'
import type { ConfirmSessionProfileAvatar, SessionProfileChanges, SessionProfileTarget, UpdateSessionProfile } from '../../validators/sessionAuthors'
import { _create as createAvatar, removeIfUnreferenced } from '../avatars'
import { getDisplayProfile } from '../displayProfiles'
import { getByOwnerId } from '../settings'
import { findUserBySubject } from '../users'
import { findLink } from './agents'
import { getAccess } from './memberships'
import { indexSession } from './searchIndex'
import { getSessionSegments, positionInSlice, sessionIncludesSegment } from './segments'

export type LiveSender = Exclude<MessageSender, { type: 'archived' }>

export type LiveProfile = {
  exists: boolean
  name?: string
  avatarId?: Id<'avatars'>
}

export type AuthorProfile = Pick<Doc<'sessionAuthors'>, 'kind' | 'name' | 'avatarId'>

export function findOverride(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  sender: MessageSender,
) {
  return ctx.db
    .query('sessionProfiles')
    .withIndex('by_sessionId_sender', (q) =>
      q
        .eq('sessionId', sessionId)
        .eq('sender.type', sender.type)
        .eq('sender.id', sender.id))
    .unique()
}

/** Resolves public attribution fields for a sender already authorized by the caller. */
export async function resolveAuthor(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  sender: MessageSender,
): Promise<AuthorProfile | null> {
  if (sender.type === 'archived') {
    const [author, slices, override] = await Promise.all([
      ctx.db.get(sender.id),
      getSessionSegments(ctx, sessionId),
      findOverride(ctx, sessionId, sender),
    ])
    if (!author || !sessionIncludesSegment(slices, author.segmentId)) return null
    const name = resolveName(override?.name ?? author.name)
    const avatarId = override?.avatarId === null
      ? undefined
      : (override?.avatarId ?? author.avatarId)
    return { kind: author.kind, name, avatarId }
  }

  const [override, profile] = await Promise.all([
    findOverride(ctx, sessionId, sender),
    readLiveProfile(ctx, sender),
  ])

  return mergeAuthorProfile(sender.type, override, profile)
}

/** Applies a session-level profile override on top of a live display profile. */
export function mergeAuthorProfile(
  kind: LiveSender['type'],
  override: Pick<Doc<'sessionProfiles'>, 'name' | 'avatarId'> | null | undefined,
  profile: Pick<LiveProfile, 'name' | 'avatarId'>,
): AuthorProfile {
  return {
    kind,
    name: resolveName(override?.name) ?? profile.name,
    avatarId: override?.avatarId === null
      ? undefined
      : (override?.avatarId ?? profile.avatarId),
  }
}

function resolveName(name: string | undefined) {
  return name === undefined ? undefined : toDisplayName(name)
}

/** Reads cold display metadata first, falling back to source tables when absent. */
export async function readLiveProfile(
  ctx: QueryCtx,
  sender: LiveSender,
): Promise<LiveProfile> {
  const display = await getDisplayProfile(ctx, sender.type, sender.id)
  if (display) {
    return {
      exists: true,
      name: toOptionalName(display.name),
      avatarId: display.avatarId,
    }
  }
  if (sender.type === 'agent') {
    const agent = await ctx.db.get(sender.id)
    return {
      exists: agent !== null,
      name: toOptionalName(agent?.name),
      avatarId: agent?.avatarId,
    }
  }
  const settings = await getByOwnerId(ctx, sender.id)
  return {
    exists: true,
    name: toOptionalName(settings?.displayName),
    avatarId: settings?.avatarId,
  }
}

/** Reuses lookups for the same author within one query. */
export function authorResolver(ctx: QueryCtx, sessionId: Id<'sessions'>) {
  const profiles = new Map<string, Promise<AuthorProfile | null>>()
  return (sender: MessageSender) => {
    const key = authorKey(sender)
    const cached = profiles.get(key)
    if (cached) return cached
    const profile = resolveAuthor(ctx, sessionId, sender)
    profiles.set(key, profile)
    return profile
  }
}

type ArchivedAuthorKindsArgs = {
  sessionId: Id<'sessions'>
  ids: Id<'sessionAuthors'>[]
}

export async function getArchivedAuthorKinds(
  ctx: QueryCtx,
  { sessionId, ids }: ArchivedAuthorKindsArgs,
): Promise<Record<string, AuthorProfile['kind']>> {
  const [rows, slices] = await Promise.all([
    Promise.all(ids.map((id) => ctx.db.get(id))),
    getSessionSegments(ctx, sessionId),
  ])
  return Object.fromEntries(
    rows.flatMap((row) =>
      row && sessionIncludesSegment(slices, row.segmentId)
        ? [[row._id, row.kind]]
        : []
    ),
  )
}

export async function getProfile(
  ctx: AuthQueryCtx,
  target: SessionProfileTarget,
) {
  const { sessionId, sender } = target
  if (!(await getAccess(ctx, sessionId, ctx.userId))) return null
  if (
    sender.type !== 'archived'
    && !(await isKnownSender(ctx, sessionId, sender))
  ) {
    return null
  }
  return resolveAuthor(ctx, sessionId, sender)
}

async function isKnownSender(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  sender: LiveSender,
) {
  const current = await (sender.type === 'user'
    ? getAccess(ctx, sessionId, sender.id)
    : findLink(ctx, { sessionId, agentId: sender.id }))
  if (current) return true

  const slices = await getSessionSegments(ctx, sessionId)
  for (const slice of slices) {
    const [messages, quotes] = await Promise.all([
      ctx.db
        .query('messages')
        .withIndex('by_segmentId_sender', (q) =>
          q
            .eq('segmentId', slice.segmentId)
            .eq('sender.type', sender.type)
            .eq('sender.id', sender.id))
        .collect(),
      ctx.db
        .query('messageQuoteLinks')
        .withIndex('by_segmentId_sender', (q) =>
          q.eq('segmentId', slice.segmentId)
            .eq('sender.type', sender.type)
            .eq('sender.id', sender.id))
        .collect(),
    ])

    if (messages.some((msg) => positionInSlice(msg.position, slice))) return true

    for (const link of quotes) {
      const msg = await ctx.db.get(link.messageId)
      if (
        msg && msg.segmentId === slice.segmentId
        && positionInSlice(msg.position, slice)
      ) return true
    }
  }

  return false
}

export async function getEditableProfile(
  ctx: AuthQueryCtx,
  target: SessionProfileTarget,
) {
  const editable = await editableProfile(ctx, target)
  if (!editable) return null
  return describeProfile(ctx, target.sender, editable.record)
}

/** Reads the caller's saved identity after the invite has been authorized. */
export async function getJoiningProfile(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
) {
  const sender = { type: 'user', id: userId } as const
  return describeProfile(
    ctx,
    sender,
    await findOverride(ctx, sessionId, sender),
  )
}

async function describeProfile(
  ctx: QueryCtx,
  sender: MessageSender,
  record: ProfileRecord,
) {
  const inherited = sender.type === 'archived'
    ? undefined
    : await readLiveProfile(ctx, sender)
  return {
    name: record?.name,
    avatarId: record?.avatarId,
    inherited,
  }
}

export async function listImportedAuthors(
  ctx: AuthQueryCtx,
  { sessionId }: Pick<SessionProfileTarget, 'sessionId'>,
) {
  if (!(await getAccess(ctx, sessionId, ctx.userId))) return []
  const [authors, overrides] = await Promise.all([
    listSessionAuthors(ctx, sessionId),
    listOverrides(ctx, sessionId),
  ])
  const overrideById = new Map(
    overrides
      .filter((item) => item.sender.type === 'archived')
      .map((item) => [item.sender.id, item]),
  )
  return authors.map(({ _id, kind, name, avatarId }) => {
    const override = overrideById.get(_id)
    return {
      _id,
      kind,
      name: override?.name ?? name,
      avatarId: override?.avatarId === null
        ? undefined
        : (override?.avatarId ?? avatarId),
    }
  })
}

type ProfileReader = QueryCtx & { userId: Id<'users'> }

async function editableProfile(
  ctx: ProfileReader,
  { sessionId, sender }: SessionProfileTarget,
) {
  const access = await getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null

  if (sender.type === 'archived') {
    const isOwner = access.role
      ? access.role === 'owner'
      : (await ctx.db.get(sessionId))?.ownerId === ctx.userId
    if (!isOwner) return null
    const [author, slices, override] = await Promise.all([
      ctx.db.get(sender.id),
      getSessionSegments(ctx, sessionId),
      findOverride(ctx, sessionId, sender),
    ])
    return author && sessionIncludesSegment(slices, author.segmentId)
      ? { record: override ?? author }
      : null
  }
  if (sender.type === 'user' && sender.id !== ctx.userId) {
    return null
  }
  if (sender.type === 'agent') {
    const [agent, link] = await Promise.all([
      ctx.db.get(sender.id),
      findLink(ctx, { sessionId, agentId: sender.id }),
    ])
    if (agent?.ownerId !== ctx.userId || !link) return null
  }

  return { record: await findOverride(ctx, sessionId, sender) }
}

async function requireEditableProfile(
  ctx: ProfileReader,
  target: SessionProfileTarget,
) {
  const editable = await editableProfile(ctx, target)
  if (!editable) error('Forbidden', 403)
  return editable.record
}

export async function updateProfile(
  ctx: AuthMutationCtx,
  args: UpdateSessionProfile,
) {
  const record = await requireEditableProfile(ctx, args)
  await saveProfile(ctx, args, record, applyChanges(record, args))
}

export async function saveJoiningProfile(
  ctx: MutationCtx,
  target: {
    sessionId: Id<'sessions'>
    sender: { type: 'user'; id: Id<'users'> }
  },
  changes: SessionProfileChanges,
  avatarId?: Id<'avatars'>,
) {
  const record = await findOverride(ctx, target.sessionId, target.sender)
  const fields = applyChanges(record, changes)
  if (avatarId) fields.avatarId = avatarId
  // grantMembership indexes the session right after the joining profile is saved.
  await saveProfile(ctx, target, record, fields, true)
}

function applyChanges(
  record: ProfileRecord,
  changes: SessionProfileChanges,
): ProfileFields {
  const name = applyNameChange(record, changes.name)
  let avatarId = record?.avatarId
  if (changes.avatar === 'inherit') avatarId = undefined
  if (changes.avatar === 'clear') avatarId = null
  return { name, avatarId }
}

/** Keeps an empty name as an explicit override. Null restores inheritance. */
function applyNameChange(
  record: ProfileRecord,
  name: SessionProfileChanges['name'],
) {
  return name === undefined ? record?.name : name?.trim()
}

export async function confirmProfileAvatar(
  ctx: MutationCtx,
  args: ConfirmSessionProfileAvatar & { subject: string },
) {
  const user = await findUserBySubject(ctx, args.subject)
  if (!user) error('Profile not initialized', 409)

  const record = await requireEditableProfile({ ...ctx, userId: user._id }, args) // prettier-ignore
  const name = applyNameChange(record, args.name)
  const avatarId = await createAvatar(ctx, {
    storageId: args.originalStorageId,
    thumbStorageId: args.thumbStorageId,
  })

  await saveProfile(ctx, args, record, { name, avatarId })
  return avatarId
}

type ProfileRecord = Doc<'sessionProfiles'> | Doc<'sessionAuthors'> | null
type ProfileFields = Pick<Doc<'sessionProfiles'>, 'name' | 'avatarId'>

async function isArchivedAuthorShared(
  ctx: QueryCtx,
  authorId: Id<'sessionAuthors'>,
): Promise<boolean> {
  const author = await ctx.db.get(authorId)
  if (!author) return false
  const links = await ctx.db
    .query('sessionSegments')
    .withIndex('by_segmentId', (q) => q.eq('segmentId', author.segmentId))
    .collect()
  return new Set(links.map((link) => link.sessionId)).size > 1
}

async function saveProfile(
  ctx: MutationCtx,
  { sessionId, sender }: SessionProfileTarget,
  record: ProfileRecord,
  fields: ProfileFields,
  skipIndex = false,
) {
  const hasOverride = fields.name !== undefined || fields.avatarId !== undefined

  if (sender.type === 'archived') {
    const existingOverride = await findOverride(ctx, sessionId, sender)
    const shared = existingOverride !== null
      || (await isArchivedAuthorShared(ctx, sender.id))
    if (shared) {
      if (existingOverride) {
        if (hasOverride) await ctx.db.patch(existingOverride._id, fields)
        else await ctx.db.delete(existingOverride._id)
      } else if (hasOverride) {
        await ctx.db.insert('sessionProfiles', { sessionId, sender, ...fields })
      }
    } else {
      await ctx.db.patch(sender.id, {
        ...fields,
        avatarId: fields.avatarId ?? undefined,
      })
    }
  } else if (record) {
    if (hasOverride) await ctx.db.patch(record._id, fields)
    else await ctx.db.delete(record._id)
  } else if (hasOverride) {
    await ctx.db.insert('sessionProfiles', { sessionId, sender, ...fields })
  }

  if (!skipIndex && sender.type !== 'archived' && record?.name !== fields.name) {
    await indexSession(ctx, sessionId)
  }
  if (record?.avatarId && record.avatarId !== fields.avatarId) {
    await removeIfUnreferenced(ctx, record.avatarId)
  }
}

export function listOverrides(ctx: QueryCtx, sessionId: Id<'sessions'>) {
  return ctx.db
    .query('sessionProfiles')
    .withIndex('by_sessionId_sender', (q) => q.eq('sessionId', sessionId))
    .collect()
}

export async function listSessionAuthors(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
) {
  const slices = await getSessionSegments(ctx, sessionId)
  const uniqueSegments = [...new Set(slices.map((slice) => slice.segmentId))]
  const rows = await Promise.all(
    uniqueSegments.map((segmentId) =>
      ctx.db
        .query('sessionAuthors')
        .withIndex('by_segmentId', (q) => q.eq('segmentId', segmentId))
        .collect()
    ),
  )
  return rows.flat()
}
