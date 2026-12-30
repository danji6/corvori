import type { Id } from '@cv/convex/_generated/dataModel'
import { messageDestinationPreview, messageDestinations } from '@cv/convex/model/chat/navigation'
import { messagesWindow, processingMessageSegments } from '@cv/convex/model/chat/queries'
import { autoCompact } from '@cv/convex/model/chat/scheduling'
import { insertMessage } from '@cv/convex/model/messageContents'
import { createInitialSegment } from '@cv/convex/model/session/segments'
import { messagePosition } from '@cv/core/message-position'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

async function fixture() {
  const { ctx, db } = skillsDatabase({
    by_messageId_version_segment: ['messageId', 'version', 'segmentIndex'],
  })
  const sessionId = (await db.insert('sessions', {
    ownerId: ctx.userId,
  })) as Id<'sessions'>
  const initial = await createInitialSegment(ctx, sessionId)
  await db.patch(sessionId, initial)
  const segmentId = initial.tailSegmentId
  await db.insert('userSessions', { sessionId, userId: ctx.userId })
  const ids: Id<'messages'>[] = []
  for (let i = 1; i <= 3; i++) {
    const id = await db.insert('messages', {
      segmentId,
      _creationTime: i,
      selectedVersion: 1,
    })
    await db.patch(id, {
      position: messagePosition({ _id: id, _creationTime: i }),
    })
    ids.push(id as Id<'messages'>)
    for (let segmentIndex = 0; segmentIndex < 2; segmentIndex++) {
      await db.insert('messageContents', {
        segmentId,
        messageId: id,
        version: 1,
        segmentIndex,
        parts: [{ type: 'text', text: `${i}:${segmentIndex}` }],
      })
    }
  }
  return { ctx, db, sessionId, segmentId, ids }
}

test('navigation pages exclude hidden activity and authorize previews separately', async () => {
  const { ctx, db, sessionId, ids } = await fixture()
  const sender = { type: 'user', id: ctx.userId }
  await db.patch(ids[0], { sender, role: 'user' })
  await db.patch(ids[1], { sender, role: 'assistant' })
  await db.patch(ids[2], { sender, role: 'user', hidden: true })

  const read = (cursor: string | null) => messageDestinations(ctx, {
    sessionId,
    paginationOpts: { cursor, numItems: 1 },
  })
  const start = await read(null)
  expect(start.page).toEqual([])
  expect(start.isDone).toBe(false)
  const next = await read(start.continueCursor)
  expect(next.page).toEqual([{ id: ids[1], role: 'assistant' }])
  expect((await read(next.continueCursor)).page).toEqual([
    { id: ids[0], role: 'user' },
  ])
  const target = { sessionId, messageId: ids[1] }
  expect(await messageDestinationPreview(ctx, target)).toBe('2:1')
  expect(await messageDestinationPreview(ctx, { sessionId, messageId: ids[0] })).toBe(
    '1:0',
  )
  expect(await messageDestinationPreview(ctx, { sessionId, messageId: ids[2] }))
    .toBeNull()

  await db.patch(ids[2], {
    hidden: false,
    sender: { type: 'agent', id: 'reporter' },
  })
  expect((await read(null)).page).toEqual([])
  await db.patch(sessionId, { parent: { agentId: 'reporter' } })
  expect((await read(null)).page).toEqual([{ id: ids[2], role: 'user' }])

  const outsider = { ...ctx, userId: 'other' as Id<'users'> }
  const paginationOpts = { cursor: null, numItems: 10 }
  const denied = await messageDestinations(outsider, { sessionId, paginationOpts })
  expect(denied.page).toEqual([])
  expect(await messageDestinationPreview(outsider, target)).toBeNull()
})

test('message previews preserve bounded Markdown before a tool-only segment', async () => {
  const { ctx, db, sessionId, segmentId } = await fixture()
  const markdown =
    '## Summary\n\n- **Done** with `code`\n- [Details](https://example.com)'
  const { messageId } = await insertMessage(ctx, {
    role: 'assistant',
    sender: { type: 'user', id: ctx.userId },
    sessionId,
    status: 'done',
  }, [
    { type: 'text', text: 'Checking progress' },
    { type: 'reasoning', text: 'Work in progress' },
    { type: 'text', text: markdown + '\n\n' + 'Long answer. '.repeat(100) },
  ])
  await db.insert('messageContents', {
    segmentId,
    messageId,
    version: 1,
    segmentIndex: 1,
    parts: [{ type: 'tool-exec', toolCallId: 'check', state: 'output-available' }],
  })
  const preview = await messageDestinationPreview(ctx, { sessionId, messageId })
  expect(preview?.startsWith(markdown)).toBe(true)
  expect(preview).toHaveLength(600)
  expect(preview?.endsWith('…')).toBe(true)
})

test('projects exec descriptions and exact source in the live and saved transcript', async () => {
  const { ctx, db, sessionId } = await fixture()
  const code = '  // Review files\r\n\r\nreturn 42;  \r\n'
  const desc = 'Review the files'
  const tool = {
    type: 'tool-exec',
    toolCallId: 'cell',
    state: 'input-streaming',
    input: { description: desc },
  }
  const parts = [
    { type: 'reasoning', text: 'Work in progress' },
    tool,
    { type: 'text', text: 'Result' },
  ]
  const { messageId } = await insertMessage(ctx, {
    role: 'assistant',
    sender: { type: 'user', id: ctx.userId },
    sessionId,
    status: 'processing',
  }, parts)

  const visible = {
    type: tool.type,
    toolCallId: tool.toolCallId,
    state: tool.state,
    input: { desc },
  }
  const [live] = await processingMessageSegments(ctx, { sessionId })
  expect(live.segment.parts).toEqual([parts[0], visible, parts[2]])

  const row = await db.query('messageContents').withIndex(
    'by_messageId_version_segment',
    (q) => q.eq('messageId', messageId).eq('version', 1).eq('segmentIndex', 0),
  ).unique()
  if (!row) throw new Error('Missing fixture segment')
  const state = 'output-available'
  const completed = {
    ...tool,
    state,
    input: { code, desc, structured: true },
    bootId: 'sidecar-boot',
    cellId: 'sidecar-cell',
    output: 42,
    outputRef: 'blob',
  }
  await db.patch(row._id, {
    parts: [parts[0], completed, parts[2]],
  })
  const [liveCompleted] = await processingMessageSegments(ctx, { sessionId })
  const transcript = [
    parts[0],
    { ...visible, state, input: { code, desc } },
    parts[2],
  ]
  expect(liveCompleted.segment.parts).toEqual(transcript)
  await db.patch(messageId, { status: 'done' })

  const window = await messagesWindow(ctx, {
    sessionId,
    anchor: { messageId },
    direction: 'older',
    limit: 1,
  })
  expect(window.page[0].segments[0].parts).toEqual(transcript)
})

test('exclusive older anchors retain hasNewer even when the excluded message is the newest', async () => {
  const { ctx, sessionId, ids } = await fixture()
  const result = await messagesWindow(ctx, {
    sessionId,
    anchor: { position: messagePosition({ _id: ids[2], _creationTime: 3 }) },
    anchorInclusive: false,
    anchorSegment: 0,
    direction: 'older',
    limit: 1,
  })
  expect(result.page.map((message) => message._id)).toEqual([ids[1]])
  expect(result.page[0].segments).toHaveLength(2)
  expect(result.hasOlder).toBe(true)
  expect(result.hasNewer).toBe(true)
  expect(result.atTail).toBe(false)
})

test('anchors remain inclusive by default and earlier-segment bounds preserve continuation flags', async () => {
  const { ctx, sessionId, ids } = await fixture()
  const result = await messagesWindow(ctx, {
    sessionId,
    anchor: { messageId: ids[2] },
    anchorSegment: 0,
    direction: 'older',
    limit: 1,
  })
  expect(result.page.map((message) => message._id)).toEqual([ids[2]])
  expect(
    result.page[0].segments.map((segment) => segment.segmentIndex),
  ).toEqual([0])
  expect(result.hasNewer).toBe(true)
  expect(result.hasOlder).toBe(true)
})

test('exclusive newer anchors count the excluded oldest message as older history', async () => {
  const { ctx, sessionId, ids } = await fixture()
  const result = await messagesWindow(ctx, {
    sessionId,
    anchor: { messageId: ids[0] },
    anchorInclusive: false,
    direction: 'newer',
    limit: 10,
  })
  expect(result.page.map((message) => message._id)).toEqual([ids[1], ids[2]])
  expect(result.hasOlder).toBe(true)
  expect(result.hasNewer).toBe(false)
})

test('pages across the chip and summary in both directions using persisted positions', async () => {
  const {
    ctx,
    db,
    sessionId,
    ids: [summaryId, queuedId, chipId],
  } = await fixture()
  const summary = { _id: summaryId, _creationTime: 1 }
  const chip = { _id: chipId, _creationTime: 3 }
  const position = messagePosition(chip, {
    anchor: summary,
    kind: 'compactionChip',
  })
  await db.patch(chipId, { position, type: 'command', hidden: true })
  const older = await messagesWindow(ctx, {
    sessionId,
    anchor: { messageId: summaryId },
    anchorInclusive: false,
    direction: 'older',
    limit: 1,
  })
  expect(older.page.map((message) => message._id)).toEqual([chipId])
  const newer = await messagesWindow(ctx, {
    sessionId,
    anchor: { position },
    anchorInclusive: false,
    direction: 'newer',
    limit: 2,
  })
  expect(newer.page.map((message) => message._id)).toEqual([
    summaryId,
    queuedId,
  ])
})

test('a queued autoCompact stays where it was sent as newer output arrives', async () => {
  const { ctx, db, sessionId } = await fixture()
  const agentId = (await db.insert('agents', {
    name: 'Code',
  })) as Id<'agents'>
  await db.patch(sessionId, { activeAgentId: agentId })
  let time = 3
  const insert = db.insert
  db.insert = (table, fields) => insert(table, { ...fields, _creationTime: ++time })
  await autoCompact(ctx, { sessionId })

  const laterMessages = []
  for (const text of ['Later work', 'More work']) {
    const { messageId } = await insertMessage(
      ctx,
      {
        sessionId,
        sender: { type: 'agent', id: agentId },
        role: 'assistant',
        status: 'done',
      },
      [{ type: 'text', text }],
    )
    laterMessages.push(messageId)
  }
  const newest = await messagesWindow(ctx, {
    sessionId,
    anchor: null,
    direction: 'older',
    limit: 3,
  })
  expect(newest.atTail).toBe(true)
  expect(newest.page[0].extra).toMatchObject({
    name: 'autoCompact',
    status: 'queued',
  })
  expect(newest.page.slice(1).map(({ _id }) => _id)).toEqual(laterMessages)
})

test('keeps tied messages and multiple notes in deterministic transcript order', () => {
  const identity = (_id: string, _creationTime: number) => ({
    _id,
    _creationTime,
  })
  const anchor = identity('anchor', 1.5)
  const placements = [
    ['unrelated', messagePosition(identity('unrelated', 1.5))],
    ['summary', messagePosition(anchor)],
    [
      'second note',
      messagePosition(identity('note-b', 2), { anchor, kind: 'contextNote' }),
    ],
    [
      'chip',
      messagePosition(identity('chip', 2), { anchor, kind: 'compactionChip' }),
    ],
    [
      'first note',
      messagePosition(identity('note-a', 2), { anchor, kind: 'contextNote' }),
    ],
    ['previous', messagePosition(identity('previous', 1.25))],
  ]
  const ordered = placements.sort(([, a], [, b]) => (a < b ? -1 : 1))
  expect(ordered.map(([label]) => label)).toEqual([
    'previous',
    'first note',
    'second note',
    'chip',
    'summary',
    'unrelated',
  ])
})

test('reads adjoining exclusive ranges through a segmented message', async () => {
  const { ctx, db, sessionId, ids } = await fixture()
  const position = messagePosition({ _id: ids[1], _creationTime: 2 })
  const between = { position, segmentIndex: 1 }
  const options = { sessionId, anchor: null, limit: 10 } as const
  const older = await messagesWindow(ctx, {
    ...options,
    direction: 'older',
    range: { upper: between },
  })
  const newer = await messagesWindow(ctx, {
    ...options,
    direction: 'newer',
    range: { lower: between },
  })
  expect(older.page.map((row) => row._id)).toEqual(ids.slice(0, 2))
  expect(newer.page.map((row) => row._id)).toEqual(ids.slice(1))
  expect(
    older.page.at(-1)?.segments.map(({ segmentIndex }) => segmentIndex),
  ).toEqual([0])
  expect(
    newer.page[0].segments.map(({ segmentIndex }) => segmentIndex),
  ).toEqual([1])
  expect(older.hasNewer).toBe(true)
  expect(newer.hasOlder).toBe(true)
  expect(newer.atTail).toBe(true)

  await db.patch(ids[1], { selectedVersion: 2 })
  await db.insert('messageContents', {
    sessionId,
    messageId: ids[1],
    version: 2,
    segmentIndex: 0,
    parts: [{ type: 'text', text: 'Retry' }],
  })
  const updated = await messagesWindow(ctx, {
    ...options,
    direction: 'newer',
    range: { lower: between },
  })
  expect(updated.page.map((row) => row._id)).toEqual(ids.slice(2))

  const previousVersion = { ...between, selectedVersion: 1 }
  const pages = await Promise.all([
    messagesWindow(ctx, {
      ...options,
      direction: 'older',
      range: { upper: previousVersion },
    }),
    messagesWindow(ctx, {
      ...options,
      direction: 'newer',
      range: { lower: previousVersion },
    }),
  ])
  expect(pages[0].page.map((row) => row._id)).toEqual(ids.slice(0, 1))
  expect(pages[1].page.map((row) => row._id)).toEqual(ids.slice(1))
  expect(
    pages[1].page[0].segments.map(({ segmentIndex }) => segmentIndex),
  ).toEqual([0])
  expect(pages[1].page[0].selectedVersion).toBe(2)
})

test('reports when a ranged response needs splitting and excludes the upper message at segment zero', async () => {
  const { ctx, sessionId, ids } = await fixture()
  const upper = {
    position: messagePosition({ _id: ids[2], _creationTime: 3 }),
    segmentIndex: 0,
  }
  const bounded = await messagesWindow(ctx, {
    sessionId,
    direction: 'newer',
    anchor: null,
    limit: 1,
    range: { upper },
  })
  expect(bounded.page.map((row) => row._id)).toEqual([ids[0]])
  expect(bounded.hasMoreInRange).toBe(true)

  const next = await messagesWindow(ctx, {
    sessionId,
    direction: 'newer',
    anchor: null,
    limit: 1,
    range: {
      lower: {
        position: bounded.page[0].position,
        segmentIndex: 2,
      },
      upper,
    },
  })
  expect(next.page.map((row) => row._id)).toEqual([ids[1]])
  expect(next.hasMoreInRange).toBe(false)
  expect(next.hasNewer).toBe(true)
})

test('message URL anchors only resolve within an accessible session', async () => {
  const { ctx, db, sessionId, ids } = await fixture()
  const otherSessionId = (await db.insert('sessions', {
    ownerId: ctx.userId,
  })) as Id<'sessions'>
  await db.patch(otherSessionId, await createInitialSegment(ctx, otherSessionId))
  await db.insert('userSessions', {
    sessionId: otherSessionId,
    userId: ctx.userId,
  })
  const windowFrom = (sessionId: Id<'sessions'>, messageId: string) =>
    messagesWindow(ctx, {
      sessionId,
      anchor: { messageId },
      direction: 'newer',
      limit: 1,
    })

  expect((await windowFrom(sessionId, ids[0])).page).toHaveLength(1)
  expect((await windowFrom(sessionId, 'bad-id')).page).toEqual([])
  expect((await windowFrom(otherSessionId, ids[0])).page).toEqual([])
  await db.delete(ids[0])
  expect((await windowFrom(sessionId, ids[0])).page).toEqual([])
})

test('afterPosition hides earlier context across window modes and destinations', async () => {
  const { ctx, db, sessionId, ids } = await fixture()
  const sender = { type: 'user', id: ctx.userId }
  for (const id of ids) await db.patch(id, { sender, role: 'user' })
  const floor = messagePosition({ _id: ids[0], _creationTime: 1 })
  const last = messagePosition({ _id: ids[2], _creationTime: 3 })

  // No messages after the last position -> clean empty transcript at live tail.
  const empty = await messagesWindow(ctx, {
    sessionId,
    anchor: null,
    direction: 'older',
    limit: 10,
    afterPosition: last,
  })
  expect(empty).toEqual({ page: [], hasOlder: false, hasNewer: false, atTail: true })

  // Live tail (`older`), head (`newer`), and steady-state `range: {}` only see ids[1..2].
  const live = await messagesWindow(ctx, {
    sessionId,
    anchor: null,
    direction: 'older',
    limit: 10,
    afterPosition: floor,
  })
  expect(live.page.map((row) => row._id)).toEqual([ids[1], ids[2]])
  expect(live.hasOlder).toBe(false)
  expect(live.atTail).toBe(true)

  const head = await messagesWindow(ctx, {
    sessionId,
    anchor: null,
    direction: 'newer',
    limit: 10,
    afterPosition: floor,
  })
  expect(head.page.map((row) => row._id)).toEqual([ids[1], ids[2]])
  expect(head.hasOlder).toBe(false)

  const steady = await messagesWindow(ctx, {
    sessionId,
    anchor: null,
    direction: 'newer',
    limit: 10,
    range: {},
    afterPosition: floor,
  })
  expect(steady.page.map((row) => row._id)).toEqual([ids[1], ids[2]])
  expect(steady.hasOlder).toBe(false)
  expect(steady.hasNewer).toBe(false)

  // Seeking a pre-floor message returns empty; seeking the first post-floor message has no older.
  const hiddenSeek = await messagesWindow(ctx, {
    sessionId,
    anchor: { messageId: ids[0] },
    direction: 'newer',
    limit: 10,
    afterPosition: floor,
  })
  expect(hiddenSeek.page).toEqual([])

  const visibleSeek = await messagesWindow(ctx, {
    sessionId,
    anchor: { messageId: ids[1] },
    direction: 'newer',
    limit: 1,
    afterPosition: floor,
  })
  expect(visibleSeek.page.map((row) => row._id)).toEqual([ids[1]])
  expect(visibleSeek.hasOlder).toBe(false)
  expect(visibleSeek.hasNewer).toBe(true)

  // Ranged upper boundary at or below the floor returns empty without leaking pre-floor rows.
  const belowFloor = await messagesWindow(ctx, {
    sessionId,
    anchor: null,
    direction: 'older',
    limit: 10,
    range: { upper: { position: floor, segmentIndex: 0 } },
    afterPosition: floor,
  })
  expect(belowFloor.page).toEqual([])
  expect(belowFloor.hasOlder).toBe(false)
  expect(belowFloor.hasNewer).toBe(true)

  // Destinations respect afterPosition too, and omitting it reveals the full transcript.
  const filteredDestinations = await messageDestinations(ctx, {
    sessionId,
    afterPosition: floor,
    paginationOpts: { numItems: 10, cursor: null },
  })
  expect(filteredDestinations.page.map((row) => row.id)).toEqual([ids[2], ids[1]])

  const fullWindow = await messagesWindow(ctx, {
    sessionId,
    anchor: null,
    direction: 'older',
    limit: 10,
  })
  expect(fullWindow.page.map((row) => row._id)).toEqual(ids)
})
