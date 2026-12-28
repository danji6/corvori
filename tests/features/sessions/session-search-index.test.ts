import type { Id } from '@cv/convex/_generated/dataModel'
import { syncDisplayProfile } from '@cv/convex/model/displayProfiles'
import { syncActivity } from '@cv/convex/model/messages'
import { grantMembership, revokeMembership } from '@cv/convex/model/session/memberships'
import { refreshMessagePreviews } from '@cv/convex/model/session/messagePreviews'
import { indexSession, moveSearchFolder, removeSearchAgent } from '@cv/convex/model/session/searchIndex'
import { indexFolder } from '@cv/convex/model/session/searchNames'
import { list } from '@cv/convex/model/session/sessionQueries'
import { setHidden } from '@cv/convex/model/session/sessionSettings'
import { syncTitle } from '@cv/convex/model/userSessions'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

function fixture() {
  const { ctx, rows } = skillsDatabase({
    by_key: ['position'],
    by_p1: ['position'],
    by_p2: ['position'],
    by_p3: ['position'],
  })
  const userId = ctx.userId
  async function add(title: string, time: number, folderId?: Id<'sessionFolders'>) {
    const sessionId = await ctx.db.insert('sessions', {
      ownerId: userId,
      title,
      lastMessageAt: time,
      folderId,
    })
    await grantMembership(ctx, {
      sessionId,
      userId,
      role: 'owner',
      title,
      lastMessageAt: time,
    })
    return sessionId
  }
  function search(
    search: string,
    cursor: string | null = null,
    numItems = 20,
    endCursor?: string,
  ) {
    return list(ctx, { search, paginationOpts: { cursor, numItems, endCursor } })
  }
  return { ctx, rows, add, search }
}

test('title index orders ties consistently and follows renames and resumed activity', async () => {
  const { ctx, rows, add, search } = fixture()
  const a = await add('REA React review', 1)
  const b = await add('Review', 2)
  const c = await add('Recently', 2)
  await add('Unrelated', 3)
  const count = rows('sessionSearchEntries').length
  await indexSession(ctx, a)
  expect(rows('sessionSearchEntries')).toHaveLength(count)
  const first = await search('re', null, 2)
  const second = await search('re', first.continueCursor, 2)
  expect(new Set(first.page.map(s => s._id))).toEqual(new Set([b, c]))
  expect(second.page.map(s => s._id)).toEqual([a])
  expect(second.isDone).toBe(true)
  await syncActivity(ctx, a, 'resumed', { now: 4 })
  expect((await search('re')).page[0]!._id).toBe(a)
  await ctx.db.patch(a, { title: 'Other' })
  await syncTitle(ctx, a, 'Other')
  expect((await search('rea')).page).toEqual([])
  expect((await search('oth')).page[0]!._id).toBe(a)
})

test('filters merge duplicate hits and track live names, overrides and revoked access', async () => {
  const { ctx, rows, add, search } = fixture()
  const sessionId = await add('Ωmega notes', 1)
  const userId = 'guest' as Id<'users'>
  async function rename(targetId: string, name: string) {
    await syncDisplayProfile(ctx, { kind: 'user', targetId, name })
  }
  await rename(ctx.userId, 'Alice')
  await rename(userId, 'Alicia')
  const id = await grantMembership(ctx, {
    sessionId,
    userId,
    role: 'member',
    title: 'Ωmega notes',
  })
  expect((await search('participant:lic')).page).toHaveLength(1)
  await rename(userId, 'Bob')
  expect((await search('user:Bob user:Alice')).page).toHaveLength(1)
  rows('sessionProfiles').push({
    _id: 'name',
    sessionId,
    sender: { type: 'user', id: userId },
    name: 'Guest',
  })
  await indexSession(ctx, sessionId)
  expect((await search('user:Bob')).page).toHaveLength(0)
  expect((await search('Ωm user:ues')).page).toHaveLength(1)
  await revokeMembership(ctx, { _id: id, sessionId, userId })
  expect((await search('user:Guest')).page).toHaveLength(0)
  expect(rows('sessionSearchEntries').some(row => row.userId === userId)).toBe(false)
})

test('bounded fallback continues through empty pages without losing a descendant match', async () => {
  const { ctx, rows, add, search } = fixture()
  for (let i = 0; i < 10; i++) {
    const folder = {
      _id: ('f' + i) as Id<'sessionFolders'>,
      ownerId: ctx.userId,
      name: 'Office ' + i,
    }
    rows('sessionFolders').push(folder)
    await indexFolder(ctx, folder)
  }
  const child = 'child' as Id<'sessionFolders'>
  rows('sessionFolders').push({
    _id: child,
    ownerId: ctx.userId,
    name: 'Design',
    parentId: 'f0',
  })
  const old = await add('Older', 0, child)
  for (let i = 1; i <= 21; i++) await add('Other', i)
  const first = await search('folder:office', null, 1000)
  expect(first.page).toEqual([])
  expect(first.isDone).toBe(false)
  const last = await search('folder:office', first.continueCursor)
  expect(last.page.map(s => s._id)).toEqual([old])
  expect(last.isDone).toBe(true)
  expect((await search('folder:"office 0"')).page).toHaveLength(1)
})

test('long titles stay searchable and live ranges request a split after growth', async () => {
  const { add, search } = fixture()
  const long = await add('test ' + 'a'.repeat(150), 1)
  await add('Testing', 2)
  const first = await search('test', null, 1)
  const next = await search('test', first.continueCursor, 1)
  expect(next.page.map(s => s._id)).toEqual([long])
  await add('Test', 3)
  const grown = await search('test', null, 1, first.continueCursor)
  expect(grown).toMatchObject({
    pageStatus: 'SplitRequired',
    continueCursor: first.continueCursor,
  })
})

test('hidden sessions do not consume visible slots or escape viewer scope', async () => {
  const { ctx, add, search } = fixture()
  const older = await add('Test', 1)
  const newer = await add('Testing', 2)
  await setHidden(ctx, { sessionId: newer, hidden: true })
  const visible = await search('test', null, 1)
  expect(visible.page.map(item => item._id)).toEqual([older])
  expect(visible.isDone).toBe(true)

  const args = {
    search: 'test',
    paginationOpts: { cursor: null, numItems: 20 },
    showHidden: true,
  }
  const both = await list(ctx, args)
  expect(both.page.map(item => item._id)).toEqual([newer, older])
  const other = { ...ctx, userId: 'other' as Id<'users'> }
  expect((await list(other, args)).page).toEqual([])
})

test('a selective filter can skip pages of unrelated title matches', async () => {
  const { ctx, rows, add, search } = fixture()
  const agentId = 'agent' as Id<'agents'>
  rows('agents').push({ _id: agentId, name: 'Code, Explorer' })
  const match = await add('Test project', 1)
  await ctx.db.insert('sessionAgents', { sessionId: match, agentId, addedBy: ctx.userId })
  await indexSession(ctx, match)
  await add('Test session', 2)
  await add('Test notes', 3)
  const page = await search('test agent:Missing,"code, exp"', null, 1)
  expect(page.page.map(item => item._id)).toEqual([match])
  expect(page.isDone).toBe(true)
})

test('participant search ignores matching folders and multi-trigram queries narrow shared suffixes', async () => {
  const { ctx, rows, add, search } = fixture()
  for (let i = 0; i < 10; i++) {
    const folder = {
      _id: ('folder_' + i) as Id<'sessionFolders'>,
      ownerId: ctx.userId,
      name: `Designer ${i}`,
    }
    rows('sessionFolders').push(folder)
    await indexFolder(ctx, folder)
    const agentId = ('other_agent_' + i) as Id<'agents'>
    rows('agents').push({ _id: agentId, name: `Helper ${i}er` })
    const filler = await add(`Filler ${i}`, i + 10)
    await ctx.db.insert('sessionAgents', {
      sessionId: filler,
      agentId,
      addedBy: ctx.userId,
    })
    await indexSession(ctx, filler)
  }
  const targetAgent = 'target_agent' as Id<'agents'>
  rows('agents').push({ _id: targetAgent, name: 'Codebase Designer' })
  const match = await add('Old match', 1)
  await ctx.db.insert('sessionAgents', {
    sessionId: match,
    agentId: targetAgent,
    addedBy: ctx.userId,
  })
  await indexSession(ctx, match)
  for (let i = 0; i < 25; i++) await add('Noise', 100 + i)

  const byParticipant = await search('participant:design', null, 5)
  expect(byParticipant.page.map(item => item._id)).toEqual([match])
  expect(byParticipant.isDone).toBe(true)

  const byMultiTrigram = await search('agent:"Codebase Designer"', null, 5)
  expect(byMultiTrigram.page.map(item => item._id)).toEqual([match])
  expect(byMultiTrigram.isDone).toBe(true)
})

test('oversize participant names stay searchable via B-tree lookup and punctuation-only queries exhaust immediately', async () => {
  const { ctx, rows, add, search } = fixture()
  const longAgent = 'long_agent' as Id<'agents'>
  rows('agents').push({ _id: longAgent, name: 'Long ' + 'x'.repeat(420) + ' Needle' })
  const match = await add('Normal title', 1)
  await ctx.db.insert('sessionAgents', {
    sessionId: match,
    agentId: longAgent,
    addedBy: ctx.userId,
  })
  await indexSession(ctx, match)
  for (let i = 0; i < 25; i++) await add('Noise', 10 + i)

  const found = await search('agent:Needle', null, 5)
  expect(found.page.map(item => item._id)).toEqual([match])
  expect(found.isDone).toBe(true)

  const empty = await search('---', null, 5)
  expect(empty.page).toEqual([])
  expect(empty.isDone).toBe(true)
})

test('selectRows prefers an older cutoff when multiple clauses fill the candidate budget and rejects foreign cursors', async () => {
  const { ctx, rows, add, search } = fixture()
  const rareAgent = 'rare_agent' as Id<'agents'>
  rows('agents').push({ _id: rareAgent, name: 'Rare Specialist' })
  const match = await add('Test target', 5)
  await ctx.db.insert('sessionAgents', {
    sessionId: match,
    agentId: rareAgent,
    addedBy: ctx.userId,
  })
  await indexSession(ctx, match)
  for (let i = 0; i < 4; i++) {
    const s = await add('Unrelated', 20 + i)
    await ctx.db.insert('sessionAgents', {
      sessionId: s,
      agentId: rareAgent,
      addedBy: ctx.userId,
    })
    await indexSession(ctx, s)
  }
  for (let i = 0; i < 10; i++) await add('Test noise', 100 + i)

  // Page 1 picks rareAgent (older cutoff at 22 vs 108), skipping all 10 Test noise rows.
  // Page 2 then sees title < 22 is exhausted with only `match` remaining.
  const page = await search('test agent:"Rare Specialist"', null, 2)
  expect(page.page).toEqual([])
  expect(page.isDone).toBe(false)
  const second = await search('test agent:"Rare Specialist"', page.continueCursor, 2)
  expect(second.page.map(item => item._id)).toEqual([match])
  expect(second.isDone).toBe(true)

  await expect(search('test', 'opaque-convex-cursor', 5)).rejects.toThrow('InvalidCursor')
})

test('targeted folder move, stopword title lookup, and agent removal keep index consistent', async () => {
  const { ctx, rows, add, search } = fixture()
  const folderA = {
    _id: 'f_a' as Id<'sessionFolders'>,
    ownerId: ctx.userId,
    name: 'Alpha',
  }
  const folderB = {
    _id: 'f_b' as Id<'sessionFolders'>,
    ownerId: ctx.userId,
    name: 'Beta',
  }
  rows('sessionFolders').push(folderA, folderB)
  await indexFolder(ctx, folderA)
  await indexFolder(ctx, folderB)

  const agentId = 'removable_agent' as Id<'agents'>
  rows('agents').push({ _id: agentId, name: 'Removable' })
  const target = await add('a authentication guide', 1, folderA._id)
  await ctx.db.insert('sessionAgents', {
    sessionId: target,
    agentId,
    addedBy: ctx.userId,
  })
  await indexSession(ctx, target)
  for (let i = 0; i < 25; i++) await add('a general chat', 10 + i)

  const stopwordQuery = await search('a auth', null, 5)
  expect(stopwordQuery.page.map(item => item._id)).toEqual([target])
  expect(stopwordQuery.isDone).toBe(true)

  await ctx.db.patch(target, { folderId: folderB._id })
  await moveSearchFolder(ctx, target, ctx.userId, folderB._id)
  expect((await search('folder:Alpha')).page).toEqual([])
  expect((await search('folder:Beta')).page.map(item => item._id)).toEqual([target])

  await removeSearchAgent(ctx, target, agentId)
  expect(rows('sessionSearchEntries').some(row => row.key === `agent:${agentId}`)).toBe(
    false,
  )
  expect(rows('sessionSearchNames').some(row => row.key === `agent:${agentId}`)).toBe(
    false,
  )
})

test('untitled sessions stay searchable by firstMessagePreview until a title replaces it', async () => {
  const { ctx, search } = fixture()
  const sessionId = await ctx.db.insert('sessions', {
    ownerId: ctx.userId,
    lastMessageAt: 1,
  })
  await grantMembership(ctx, {
    sessionId,
    userId: ctx.userId,
    role: 'owner',
    lastMessageAt: 1,
  })

  await syncActivity(ctx, sessionId, '$ git init', { now: 2 })
  expect((await search('git')).page.map(item => item._id)).toEqual([sessionId])

  await ctx.db.patch(sessionId, { title: 'Repo setup' })
  await syncTitle(ctx, sessionId, 'Repo setup')
  expect((await search('git')).page).toEqual([])
  expect((await search('repo')).page.map(item => item._id)).toEqual([sessionId])

  // Clearing the title falls back to firstMessagePreview, matching the sidebar.
  await ctx.db.patch(sessionId, { title: '' })
  await syncTitle(ctx, sessionId, '')
  expect((await search('repo')).page).toEqual([])
  expect((await search('git')).page.map(item => item._id)).toEqual([sessionId])

  // Removing the opening message clears firstMessagePreview and its word entries.
  await refreshMessagePreviews(ctx, sessionId)
  expect((await search('git')).page).toEqual([])
})
