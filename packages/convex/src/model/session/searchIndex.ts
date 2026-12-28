import { toDisplayName } from '@cv/core/utils/names'
import type { WithoutSystemFields } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { findOverride, type LiveSender, readLiveProfile } from './authorProfiles'
import { type EntryKey, MAX_WORD_LENGTH, namePayload, searchableTitle, searchPosition, titleWords, wordKeys } from './searchKeys'
import { findName, nameScope, saveName, type SearchName } from './searchNames'

type Entry = WithoutSystemFields<Doc<'sessionSearchEntries'>>
type EntryDoc = Doc<'sessionSearchEntries'>
type Member = Doc<'userSessions'>
type Person = Omit<SearchName, 'userId'>

// Leave room for the rest of the mutation, including the message itself.
const MAX_ENTRIES = 512
const MAX_WORDS = 32
const MAX_PEOPLE = 32

function sessionEntries(ctx: MutationCtx, sessionId: Id<'sessions'>) {
  return ctx.db.query('sessionSearchEntries')
    .withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).collect()
}

/** Activity changes don't require resolving names or tokenizing titles. */
export async function moveSearchEntries(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  now: number,
) {
  const position = searchPosition(now, sessionId)
  const rows = await sessionEntries(ctx, sessionId)
  const changed = rows.filter(row => row.position !== position)
  await Promise.all(changed.map(row => ctx.db.patch(row._id, { position })))
}

/** Updates only this viewer's hidden flag on existing search entries. */
export async function setSearchHidden(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
  hidden: boolean,
) {
  const userHidden = hidden || undefined
  const rows = await sessionEntries(ctx, sessionId)
  const changed = rows.filter(
    row => row.userId === userId && row.userHidden !== userHidden,
  )
  await Promise.all(changed.map(row => ctx.db.patch(row._id, { userHidden })))
}

/** Swaps only this viewer's folder entry without re-resolving profiles. */
export async function moveSearchFolder(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
  folderId?: Id<'sessionFolders'>,
) {
  const rows = (await sessionEntries(ctx, sessionId)).filter(
    row => row.userId === userId,
  )
  if (!rows.length) return

  const folderRow = rows.find(row => row.key.startsWith('folder:'))
  if (rows.some(row => row.key === 'overflow')) {
    if (folderRow) await ctx.db.delete(folderRow._id)
    return
  }

  const nextKey = folderId ? 'folder:' + folderId : null
  if (folderRow?.key === nextKey) return

  if (folderRow && nextKey) {
    await ctx.db.patch(folderRow._id, { key: nextKey })
  } else if (folderRow) {
    await ctx.db.delete(folderRow._id)
  } else if (nextKey) {
    const sample = rows[0]!
    await ctx.db.insert('sessionSearchEntries', {
      userId,
      sessionId,
      userHidden: sample.userHidden,
      membershipId: sample.membershipId,
      position: sample.position,
      key: nextKey,
    })
  }
}

/** Removes only a deleted agent's entries so bulk agent removal stays bounded. */
export async function removeSearchAgent(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  agentId: Id<'agents'>,
) {
  const [rows, override] = await Promise.all([
    sessionEntries(ctx, sessionId),
    findOverride(ctx, sessionId, { type: 'agent', id: agentId }),
  ])
  const keys = new Set(['agent:' + agentId])
  if (override) keys.add('agent:' + override._id)
  const stale = rows.filter(row => keys.has(row.key))
  if (!stale.length) return
  await Promise.all(stale.map(row => ctx.db.delete(row._id)))
  await pruneRemovedNames(ctx, stale)
}

/** Reindexes only title words when the session stays within entry limits. */
export async function updateSearchTitle(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const [session, rows] = await Promise.all([
    ctx.db.get(sessionId),
    sessionEntries(ctx, sessionId),
  ])
  if (!session || session.parent) {
    return removeSearchEntries(ctx, sessionId)
  }
  if (!rows.length || rows.some(row => row.key === 'overflow')) {
    return indexSession(ctx, sessionId)
  }
  const words = [...new Set(titleWords(searchableTitle(session)))]
  if (words.length > MAX_WORDS || words.some(w => w.length > MAX_WORD_LENGTH)) {
    return indexSession(ctx, sessionId)
  }

  const byUser = new Map<Id<'users'>, EntryDoc>()
  const wordRows: EntryDoc[] = []
  let nonWordCount = 0
  for (const row of rows) {
    if (!byUser.has(row.userId)) byUser.set(row.userId, row)
    if (row.key.startsWith('word:')) wordRows.push(row)
    else nonWordCount += 1
  }

  if (nonWordCount + words.length * byUser.size > MAX_ENTRIES) {
    return indexSession(ctx, sessionId)
  }

  const nextWordKeys = wordKeys(words)
  const nextEntries = [...byUser.values()].flatMap(sample =>
    nextWordKeys.map(key => ({
      userId: sample.userId,
      sessionId,
      userHidden: sample.userHidden,
      membershipId: sample.membershipId,
      position: sample.position,
      ...key,
    }))
  )

  await reconcileRows(ctx, wordRows, nextEntries, false)
}

async function peopleForSession(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  members: Member[],
): Promise<Person[] | null> {
  const agents = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId', q => q.eq('sessionId', sessionId))
    .take(MAX_PEOPLE + 1)
  if (agents.length + members.length > MAX_PEOPLE) return null

  const senders: LiveSender[] = [
    ...members.map(m => ({ type: 'user' as const, id: m.userId })),
    ...agents.map(a => ({ type: 'agent' as const, id: a.agentId })),
  ]
  const overrides = await ctx.db
    .query('sessionProfiles')
    .withIndex('by_sessionId_sender', q => q.eq('sessionId', sessionId))
    .collect()

  const bySender = new Map(overrides.map(o => [`${o.sender.type}:${o.sender.id}`, o]))

  const resolved = await Promise.all(senders.map(async sender => {
    const override = bySender.get(`${sender.type}:${sender.id}`)
    const custom = override?.name !== undefined
    const live = custom && sender.type === 'user'
      ? null
      : await readLiveProfile(ctx, sender)
    if (sender.type === 'agent' && !live?.exists) return null
    const name = custom ? override.name : live?.name
    const key = sender.type + ':' + (custom ? override._id : sender.id)
    return {
      key,
      kind: sender.type,
      scope: nameScope(sender.type),
      ...namePayload(toDisplayName(name)),
    }
  }))

  return resolved.filter((person) => person !== null)
}

async function indexKeys(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  members: Member[],
) {
  const words = [...new Set(titleWords(searchableTitle(session)))]
  if (words.length > MAX_WORDS || words.some(w => w.length > MAX_WORD_LENGTH)) {
    return null
  }

  const people = await peopleForSession(ctx, session._id, members)
  if (!people) return null

  const keys: EntryKey[] = [
    { key: 'all' },
    ...wordKeys(words),
    ...people.map(({ key }) => ({ key })),
  ]
  if ((keys.length + 1) * members.length > MAX_ENTRIES) {
    return null
  }

  return { keys, people }
}

function entriesFor(
  session: Doc<'sessions'>,
  member: Member,
  keys: EntryKey[],
): Entry[] {
  const { userId, sessionId } = member
  const folderId = userId === session.ownerId ? session.folderId : member.folderId
  const time = session.lastMessageAt ?? session._creationTime
  const position = searchPosition(time, sessionId)
  const overflow = keys.length === 1 && keys[0]?.key === 'overflow'
  const entries = folderId && !overflow
    ? [...keys, { key: 'folder:' + folderId }]
    : keys
  return entries.map(key => ({
    userId,
    sessionId,
    userHidden: member.userHidden || undefined,
    membershipId: member._id,
    position,
    ...key,
  }))
}

async function hasIdentityEntry(
  ctx: MutationCtx,
  userId: Id<'users'>,
  key: string,
) {
  const [visible, hidden] = await Promise.all([
    ctx.db.query('sessionSearchEntries')
      .withIndex('by_key',
        q => q.eq('userId', userId).eq('userHidden', undefined).eq('key', key))
      .first(),
    ctx.db.query('sessionSearchEntries')
      .withIndex('by_key',
        q => q.eq('userId', userId).eq('userHidden', true).eq('key', key))
      .first(),
  ])
  return Boolean(visible || hidden)
}

async function pruneRemovedNames(ctx: MutationCtx, removed: Entry[]) {
  const targets = new Map<string, Pick<Entry, 'userId' | 'key'>>()
  for (const row of removed) {
    if (!row.key.startsWith('agent:') && !row.key.startsWith('user:')) continue
    targets.set(row.userId + ':' + row.key, row)
  }
  await Promise.all([...targets.values()].map(async ({ userId, key }) => {
    if (await hasIdentityEntry(ctx, userId, key)) return
    const name = await findName(ctx, userId, key)
    if (name) await ctx.db.delete(name._id)
  }))
}

function entryChanged(row: Entry, entry: Entry) {
  return row.position !== entry.position || row.membershipId !== entry.membershipId
    || row.userHidden !== entry.userHidden || row.p1 !== entry.p1
    || row.p2 !== entry.p2 || row.p3 !== entry.p3
}

async function reconcileRows(
  ctx: MutationCtx,
  rows: EntryDoc[],
  entries: Entry[],
  pruneNames = true,
) {
  const identity = (e: Entry) => e.userId + ':' + e.key
  const previous = new Map(rows.map(row => [identity(row), row]))
  const writes: Promise<unknown>[] = []

  for (const entry of entries) {
    const key = identity(entry)
    const row = previous.get(key)
    previous.delete(key)
    if (!row) writes.push(ctx.db.insert('sessionSearchEntries', entry))
    else if (entryChanged(row, entry)) {
      writes.push(ctx.db.replace(row._id, entry))
    }
  }

  const removed = [...previous.values()]
  for (const row of removed) writes.push(ctx.db.delete(row._id))
  await Promise.all(writes)
  if (pruneNames && removed.length) await pruneRemovedNames(ctx, removed)
}

async function reconcile(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  entries: Entry[],
) {
  await reconcileRows(ctx, await sessionEntries(ctx, sessionId), entries)
}

export function removeSearchEntries(ctx: MutationCtx, sessionId: Id<'sessions'>) {
  return reconcile(ctx, sessionId, [])
}

/** Rebuild search entries on structural changes. */
export async function indexSession(ctx: MutationCtx, sessionId: Id<'sessions'>) {
  const session = await ctx.db.get(sessionId)
  if (!session || session.parent) return removeSearchEntries(ctx, sessionId)

  const members = await ctx.db
    .query('userSessions')
    .withIndex('by_sessionId', q => q.eq('sessionId', sessionId))
    .collect()
  const visible = members.filter(m => !m.hidden)
  if (!visible.length) return removeSearchEntries(ctx, sessionId)

  const indexed = await indexKeys(ctx, session, members)
  // Oversized sessions participate in every lookup through one ordered stream.
  const keys = indexed?.keys ?? [{ key: 'overflow' }]
  if (indexed) {
    await Promise.all(
      visible.flatMap(({ userId }) =>
        indexed.people.map(person => saveName(ctx, { userId, ...person }))
      ),
    )
  }
  const entries = visible.flatMap(m => entriesFor(session, m, keys))
  await reconcile(ctx, sessionId, entries)
}
