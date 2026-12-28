import type { Id } from '@cv/convex/_generated/dataModel'
import { syncDisplayProfile } from '@cv/convex/model/displayProfiles'
import { indexSession, moveSearchEntries, moveSearchFolder, removeSearchAgent } from '@cv/convex/model/session/searchIndex'
import { indexFolder } from '@cv/convex/model/session/searchNames'
import { list } from '@cv/convex/model/session/sessionQueries'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

async function fixture() {
  const { ctx: baseCtx, rows } = skillsDatabase({
    by_key: ['position'],
    by_p1: ['position'],
    by_p2: ['position'],
    by_p3: ['position'],
    by_userId_hidden_lastMessageAt: ['lastMessageAt', '_creationTime', '_id'],
    by_userId_hidden_userHidden_lastMessageAt: [
      'lastMessageAt',
      '_creationTime',
      '_id',
    ],
    by_user_group_activity: ['lastMessageAt', '_creationTime', '_id'],
    by_user_group_userHidden_activity: ['lastMessageAt', '_creationTime', '_id'],
  })
  const ctx = { ...baseCtx, userId: 'user_1' as Id<'users'> }

  const folders = [
    {
      _id: 'project' as Id<'sessionFolders'>,
      ownerId: 'user_1' as Id<'users'>,
      name: 'MyProject',
      position: 0,
    },
    {
      _id: 'design' as Id<'sessionFolders'>,
      ownerId: 'user_1' as Id<'users'>,
      name: 'Design',
      parentId: 'project' as Id<'sessionFolders'>,
      position: 0,
    },
    {
      _id: 'other' as Id<'sessionFolders'>,
      ownerId: 'user_2' as Id<'users'>,
      name: 'Secret',
      position: 0,
    },
  ]
  rows('sessionFolders').push(...folders)
  for (const folder of folders) await indexFolder(ctx, folder)

  rows('agents').push(
    { _id: 'alice', name: 'Alice "The Architect"' },
    { _id: 'code', name: 'Code,Codebase Explorer' },
    { _id: 'bob', name: 'Bob' },
  )
  rows('settings').push(
    { _id: 'me', ownerId: 'user_1', displayName: 'Jane' },
    { _id: 'them', ownerId: 'user_2', displayName: 'Alice Human' },
  )

  async function add(
    id: string,
    agents: string[],
    folderId?: string,
    fields: Record<string, unknown> = {},
    memberFields: Record<string, unknown> = {},
  ) {
    const time = rows('sessions').length + 1
    const title = (fields.title as string | undefined) ?? 'Bug fix'
    rows('sessions').push({
      _id: id,
      ownerId: 'user_1',
      folderId,
      title,
      lastMessageAt: time,
      ...fields,
    })
    rows('userSessions').push({
      _id: `member_${id}`,
      sessionId: id,
      userId: 'user_1',
      role: 'owner',
      folderId,
      groupKey: folderId ?? 'ungrouped',
      title,
      lastMessageAt: time,
      ...memberFields,
    })
    for (const agentId of agents) {
      rows('sessionAgents').push({
        _id: `${id}_${agentId}`,
        sessionId: id,
        agentId,
      })
    }
    await indexSession(ctx, id as Id<'sessions'>)
  }

  const search = (term: string, showHidden = false) =>
    list(ctx, {
      search: term,
      showHidden,
      paginationOpts: { numItems: 20, cursor: null },
    })
  return { rows, ctx, add, search }
}

test('filters span every group in activity order', async () => {
  const f = await fixture()
  await f.add('root', ['alice'], 'project')
  await f.add('child', ['alice'], 'design')
  await f.add('unfiled', ['alice'])
  await f.add('nonmatch', ['bob'], 'project')

  const result = await f.search('agent:ARCHITECT')
  expect(result.page.map((item) => String(item._id))).toEqual([
    'unfiled',
    'child',
    'root',
  ])
})

test('Recents paginates across folders and pins in activity order for the viewer', async () => {
  const f = await fixture()
  await f.add('unfiled', [])
  await f.add(
    'shared',
    [],
    undefined,
    { ownerId: 'user_2' },
    { role: 'member', folderId: 'design', groupKey: 'design' },
  )
  await f.add('pinned', [], 'project', {}, { pinned: true, groupKey: 'pinned' })
  await f.add('hidden', [], undefined, {}, { userHidden: true })
  await f.add('foreign', [], undefined, {}, { userId: 'user_2' })
  await f.add('child', [], 'design', { parent: { sessionId: 'pinned' } })

  const recents = (cursor: string | null, showHidden = false) =>
    list(f.ctx, {
      groupKey: 'recents',
      paginationOpts: { cursor, numItems: 3 },
      showHidden,
    })
  const first = await recents(null)
  expect(first.page.map((item) => String(item._id))).toEqual([
    'pinned',
    'shared',
  ])
  expect(first.page[1]!.folderPath).toBe('MyProject / Design')
  const next = await recents(first.continueCursor)
  expect(next.page.map((item) => String(item._id))).toEqual(['unfiled'])
  expect(next.isDone).toBe(true)
  expect(
    (await recents(null, true)).page.map((item) => String(item._id)),
  ).toEqual(['hidden', 'pinned'])
  f.rows('userSessions')[0]!.lastMessageAt = 20
  expect(String((await recents(null)).page[0]!._id)).toBe('unfiled')
})

test('title matches follow last activity across page boundaries', async () => {
  const f = await fixture()
  await f.add('resumed', [])
  await f.add('oldest', [])
  await f.add('unrelated', [], undefined, { title: 'Elsewhere' })
  await f.add('newest', [])
  f.rows('sessions')[0]!.lastMessageAt = 5
  f.rows('userSessions')[0]!.lastMessageAt = 5
  await moveSearchEntries(f.ctx, 'resumed' as Id<'sessions'>, 5)

  const page = (cursor: string | null) =>
    list(f.ctx, { search: 'Fi', paginationOpts: { cursor, numItems: 2 } })
  const first = await page(null)
  const next = await page(first.continueCursor)
  expect(first.page.map((item) => String(item._id))).toEqual(['resumed', 'newest'])
  expect(next.page.map((item) => String(item._id))).toEqual(['oldest'])
  expect(next.isDone).toBe(true)
})

test('title search supports case-insensitive final word prefixes', async () => {
  const f = await fixture()
  await f.add('match', [])
  await f.add('wrong-word', [], undefined, { title: 'Debug fix' })
  await f.add('wrong-prefix', [], undefined, { title: 'Bug suffix' })

  const result = await f.search('BUG fi')
  expect(result.page.map((item) => String(item._id))).toEqual(['match'])
})

test('combines title matching with AND clauses and OR alternatives', async () => {
  const f = await fixture()
  await f.add('match', ['alice', 'code'], 'design')
  await f.add('missing-agent', ['alice'], 'project')
  await f.add('wrong-title', ['alice', 'code'], 'project', { title: 'Elsewhere' })

  const result = await f.search(
    'Bug agent:Missing,Alice agent:Explorer user:Jane folder:Project',
  )
  expect(result.page.map((item) => String(item._id))).toEqual(['match'])
  expect(result.page[0]!.folderPath).toBe('MyProject / Design')
})

test('folder clauses use ancestor names and personal folders for shared sessions', async () => {
  const f = await fixture()
  await f.add(
    'shared',
    ['alice'],
    'other',
    { ownerId: 'user_2' },
    { role: 'member', folderId: 'design', groupKey: 'design' },
  )

  expect(
    (await f.search('folder:Project folder:Design')).page.map((item) => String(item._id)),
  ).toEqual(['shared'])
  expect((await f.search('folder:Secret')).page).toEqual([])
})

test('matches current people by kind, including the viewer, but not historical senders', async () => {
  const f = await fixture()
  await f.add('session', ['alice'])
  expect((await f.search('user:Jane')).page).toHaveLength(1)
  expect((await f.search('user:Alice')).page).toHaveLength(0)
  expect((await f.search('agent:Jane')).page).toHaveLength(0)
  expect(
    (await f.search('participant:Jane participant:Alice')).page,
  ).toHaveLength(1)
  f.rows('messages').push({
    _id: 'old',
    sessionId: 'session',
    sender: { type: 'agent', id: 'bob' },
  })
  expect((await f.search('agent:Bob')).page).toHaveLength(0)
  f.rows('userSessions').push({
    _id: 'join',
    sessionId: 'session',
    userId: 'user_2',
    role: 'member',
  })
  await indexSession(f.ctx, 'session' as Id<'sessions'>)
  expect((await f.search('user:Alice')).page).toHaveLength(1)
})

test('reads renamed agents, users, folders, and changed memberships on subsequent queries', async () => {
  const f = await fixture()
  await f.add('session', ['alice'], 'design')
  expect(
    (await f.search('agent:Alice user:Jane folder:Project')).page,
  ).toHaveLength(1)
  f.rows('agents')[0]!.name = 'Renamed'
  await syncDisplayProfile(f.ctx, { kind: 'agent', targetId: 'alice', name: 'Renamed' })
  f.rows('settings')[0]!.displayName = 'New User'
  await syncDisplayProfile(f.ctx, { kind: 'user', targetId: 'user_1', name: 'New User' })
  f.rows('sessionFolders')[0]!.name = 'New Folder'
  await indexFolder(f.ctx, {
    _id: 'project' as Id<'sessionFolders'>,
    ownerId: 'user_1' as Id<'users'>,
    name: 'New Folder',
  })
  expect((await f.search('agent:Alice')).page).toHaveLength(0)
  expect((await f.search('user:Jane')).page).toHaveLength(0)
  expect((await f.search('folder:Project')).page).toHaveLength(0)
  expect(
    (await f.search('agent:Renamed user:"New User" folder:"New Folder"')).page,
  ).toHaveLength(1)
  f.rows('sessionAgents').length = 0
  await removeSearchAgent(f.ctx, 'session' as Id<'sessions'>, 'alice' as Id<'agents'>)
  expect((await f.search('agent:Renamed')).page).toHaveLength(0)
  f.rows('sessions')[0]!.folderId = undefined
  await moveSearchFolder(f.ctx, 'session' as Id<'sessions'>, 'user_1' as Id<'users'>,
    undefined)
  expect((await f.search('folder:"New Folder"')).page).toHaveLength(0)
})

test('keeps hidden-session controls, child exclusions, and viewer isolation', async () => {
  const f = await fixture()
  await f.add('visible', ['alice'])
  await f.add('hidden', ['alice'], undefined, {}, { userHidden: true })
  await f.add(
    'child',
    ['alice'],
    undefined,
    { parent: { sessionId: 'visible' } },
    { hidden: true },
  )
  await f.add('outsider', ['alice'], undefined, { ownerId: 'user_2' }, {
    userId: 'user_2',
  })

  expect(
    (await f.search('agent:Alice')).page.map((item) => String(item._id)),
  ).toEqual(['visible'])
  expect(
    (await f.search('agent:Alice', true)).page.map((item) => String(item._id)),
  ).toEqual(['hidden', 'visible'])
})

test('paginates selective filters without gaps or duplicates', async () => {
  const f = await fixture()
  await f.add('old-match', ['alice'])
  for (let i = 0; i < 6; i++) await f.add(`nonmatch-${i}`, ['bob'])
  await f.add('new-match', ['alice'])

  const first = await list(f.ctx, {
    search: 'agent:Alice',
    paginationOpts: { numItems: 1, cursor: null },
  })
  expect(first.page.map((item) => String(item._id))).toEqual(['new-match'])
  expect(first.isDone).toBe(false)

  const second = await list(f.ctx, {
    search: 'agent:Alice',
    paginationOpts: { numItems: 1, cursor: first.continueCursor },
  })
  expect(second.page.map((item) => String(item._id))).toEqual(['old-match'])
  expect(second.isDone).toBe(true)
})

test('tolerates empty filters and preserves unknown prefixes as title text', async () => {
  const f = await fixture()
  await f.add('first', ['alice'], 'design')
  await f.add('second', ['bob'])
  expect(
    (await f.search('agent:')).page.map((item) => String(item._id)),
  ).toEqual(['second', 'first'])
  expect((await f.search('unknown:Alice')).page).toHaveLength(0)
  expect(
    (await f.search('agent:"Alice')).page.map((item) => String(item._id)),
  ).toEqual(['first'])
})
