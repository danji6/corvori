/// <reference types="bun-types" />
import type { Id } from '@cv/convex/_generated/dataModel'
import { getUrlMap } from '@cv/convex/model/attachments/files'
import { deleteMessage, deleteMessagesFrom, editMessage, editMessagePart } from '@cv/convex/model/chat/mutations'
import { messageDestinations } from '@cv/convex/model/chat/navigation'
import { getToolOutputUrl, messagesWindow, processingMessageSegments, searchMessages } from '@cv/convex/model/chat/queries'
import { getReplyAttachment } from '@cv/convex/model/chat/replies'
import { retryMessage, selectMessageVersion } from '@cv/convex/model/chat/retry'
import { insertMessage, listSelectedSegments } from '@cv/convex/model/messageContents'
import { listMessagesInRange } from '@cv/convex/model/session/segmentReader'
import { createInitialSegment, getSessionSegments } from '@cv/convex/model/session/segments'
import { branch, createSideChat, duplicate } from '@cv/convex/model/session/sessionDuplicate'
import { _getProviderHistory } from '@cv/convex/model/stream/providerHistory'
import { describe, expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const OWNER = 'owner' as Id<'users'>
const GUEST = 'guest' as Id<'users'>
const AGENT = 'agent_1' as Id<'agents'>

async function createFixture() {
  const f = skillsDatabase({
    by_messageId_version_segment: ['messageId', 'version', 'segmentIndex'],
  })
  const { ctx, db, rows } = f
  let clock = 100
  const origInsert = db.insert
  db.insert = (table, fields) => origInsert(table, { _creationTime: clock++, ...fields })
  Object.assign(ctx, {
    userId: OWNER,
    role: 'admin',
    storage: {
      delete: async () => {},
      getUrl: async (id: string) => `https://storage.test/${id}`,
    },
  })
  Object.assign(ctx.scheduler, { cancel: async () => {} })

  rows('users').push(
    { _id: OWNER, subject: 'owner', role: 'admin' },
    { _id: GUEST, subject: 'guest', role: 'user' },
  )
  rows('agents').push({ _id: AGENT, ownerId: OWNER, name: 'Code' })

  const rootId = (await db.insert('sessions', {
    ownerId: OWNER,
    title: 'Root',
    activeAgentId: AGENT,
  })) as Id<'sessions'>
  await db.patch(rootId, await createInitialSegment(ctx, rootId))
  await db.insert('userSessions', {
    sessionId: rootId,
    userId: OWNER,
    role: 'owner',
    groupKey: 'ungrouped',
  })
  await db.insert('sessionAgents', { sessionId: rootId, agentId: AGENT })

  async function addTurn(
    sessionId: Id<'sessions'>,
    role: 'user' | 'assistant',
    text: string,
    extra: Record<string, unknown> = {},
  ) {
    const sender = role === 'user'
      ? ({ type: 'user', id: OWNER } as const)
      : ({ type: 'agent', id: AGENT } as const)
    const { messageId, contentId } = await insertMessage(
      ctx,
      { sessionId, sender, role, status: 'done', ...extra },
      [{ type: 'text', text }],
    )
    return { messageId, contentId }
  }

  async function visibleTexts(sessionId: Id<'sessions'>) {
    const slices = await getSessionSegments(ctx, sessionId)
    const msgs = await listMessagesInRange(ctx, slices, { order: 'asc' })
    const texts: string[] = []
    for (const msg of msgs) {
      if (msg.hidden) continue
      const segs = await listSelectedSegments(ctx, msg)
      const joined = segs
        .flatMap((seg) => seg.parts)
        .filter((part): part is { type: 'text'; text: string } =>
          typeof part === 'object' && part !== null
          && (part as { type?: string }).type === 'text'
        )
        .map((part) => part.text)
        .join('')
      texts.push(joined)
    }
    return { msgs, texts }
  }

  return { ...f, rootId, addTurn, visibleTexts }
}

describe('zero-copy O(1) branching and multi-level chains', () => {
  test('branch, duplicate, and side chats share prefix with zero row copies and propagate branchRootId', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'First question')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'First answer')
    const m3 = await f.addTurn(f.rootId, 'user', 'Second question')
    const msgCountBefore = f.rows('messages').length
    const contentCountBefore = f.rows('messageContents').length

    // Branch A at m2: 0 message rows copied, branchRootId = rootId.
    const { sessionId: branchA } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m2.messageId,
    })
    expect(f.rows('messages')).toHaveLength(msgCountBefore)
    expect(f.rows('messageContents')).toHaveLength(contentCountBefore)
    expect((await f.ctx.db.get(branchA))?.branchRootId).toBe(f.rootId)
    expect((await f.visibleTexts(branchA)).texts).toEqual([
      'First question',
      'First answer',
    ])

    // Append to branch A, then branch B from branch A at m1 (an ancestor cutoff).
    const a4 = await f.addTurn(branchA, 'user', 'Branch A follow-up')
    const { sessionId: branchB } = await branch(f.ctx, {
      sessionId: branchA,
      upToMessageId: m1.messageId,
    })
    expect((await f.ctx.db.get(branchB))?.branchRootId).toBe(f.rootId)
    expect((await f.visibleTexts(branchB)).texts).toEqual(['First question'])

    // Branch C from branch A at a4 chains root's segment + branch A's segment + branch C's tail.
    const { sessionId: branchC } = await branch(f.ctx, {
      sessionId: branchA,
      upToMessageId: a4.messageId,
    })
    expect((await f.ctx.db.get(branchC))?.branchRootId).toBe(f.rootId)
    expect((await getSessionSegments(f.ctx, branchC)).length).toBe(3)
    expect((await f.visibleTexts(branchC)).texts).toEqual([
      'First question',
      'First answer',
      'Branch A follow-up',
    ])

    // Full duplicate freezes through m3, leaving root's tail writable for future appends.
    const { sessionId: dupId } = await duplicate(f.ctx, { sessionId: f.rootId })
    expect((await f.visibleTexts(dupId)).texts).toEqual([
      'First question',
      'First answer',
      'Second question',
    ])
    const m4 = await f.addTurn(f.rootId, 'assistant', 'Post-duplicate root reply')
    expect((await f.visibleTexts(f.rootId)).texts).toContain('Post-duplicate root reply')
    expect((await f.visibleTexts(dupId)).texts).not.toContain('Post-duplicate root reply')
    // m4 is after frozenThroughPosition so root can still edit it in place without CoW.
    const segCountBeforeEdit = f.rows('messageSegments').length
    await editMessage(f.ctx, {
      sessionId: f.rootId,
      messageId: m4.messageId,
      content: 'Edited post-duplicate reply',
    })
    expect(f.rows('messageSegments')).toHaveLength(segCountBeforeEdit)
    expect(m3.messageId).toBeDefined()

    // Side chat shares root prefix with only 1 hidden sideChat system note added.
    const msgsBeforeSide = f.rows('messages').length
    const { sessionId: sideId } = await createSideChat(f.ctx, { sessionId: f.rootId })
    expect(f.rows('messages')).toHaveLength(msgsBeforeSide + 1)
    expect((await f.ctx.db.get(sideId))?.branchRootId).toBe(f.rootId)
  })
})

describe('transparent O(1) copy-on-write isolation', () => {
  test('editing a frozen message clones only that 1 message; a second edit mutates S_override in place', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'Shared prompt')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'Shared reply')
    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m2.messageId,
    })

    // First edit on branch: 1-message CoW override at identical position.
    await editMessage(f.ctx, {
      sessionId: branchId,
      messageId: m1.messageId,
      content: 'Edited in branch v1',
    })
    const rootView = await f.visibleTexts(f.rootId)
    const branchView1 = await f.visibleTexts(branchId)
    expect(rootView.texts).toEqual(['Shared prompt', 'Shared reply'])
    expect(branchView1.texts).toEqual(['Edited in branch v1', 'Shared reply'])
    expect(branchView1.msgs[0]!._id).not.toBe(m1.messageId)
    expect(branchView1.msgs[0]!.position).toBe(rootView.msgs[0]!.position)

    // Second edit on the same message in branch mutates S_override in place (no extra slice).
    const slicesBefore = await getSessionSegments(f.ctx, branchId)
    const overrideId = branchView1.msgs[0]!._id
    await editMessagePart(f.ctx, {
      sessionId: branchId,
      messageId: overrideId,
      segmentIndex: 0,
      partIndex: 0,
      text: 'Edited in branch v2',
    })
    const slicesAfter = await getSessionSegments(f.ctx, branchId)
    expect(slicesAfter).toEqual(slicesBefore)
    expect((await f.visibleTexts(branchId)).texts).toEqual([
      'Edited in branch v2',
      'Shared reply',
    ])
    expect((await f.visibleTexts(f.rootId)).texts).toEqual([
      'Shared prompt',
      'Shared reply',
    ])
  })

  test('deleting a single frozen message performs zero copies and leaves sibling intact', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'One')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'Two')
    const m3 = await f.addTurn(f.rootId, 'user', 'Three')
    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m3.messageId,
    })
    const msgCountBefore = f.rows('messages').length

    await deleteMessage(f.ctx, {
      sessionId: branchId,
      messageId: m2.messageId,
    })

    expect(f.rows('messages')).toHaveLength(msgCountBefore)
    expect((await f.visibleTexts(branchId)).texts).toEqual(['One', 'Three'])
    expect((await f.visibleTexts(f.rootId)).texts).toEqual([
      'One',
      'Two',
      'Three',
    ])
    expect(m1.messageId).toBeDefined()
  })

  test('deleteMessagesFrom truncates frozen slices in O(1) while preserving sibling', async () => {
    const f = await createFixture()
    await f.addTurn(f.rootId, 'user', 'One')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'Two')
    const m3 = await f.addTurn(f.rootId, 'user', 'Three')
    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m3.messageId,
    })
    await f.addTurn(branchId, 'assistant', 'Branch tail')

    await deleteMessagesFrom(f.ctx, {
      sessionId: branchId,
      messageId: m2.messageId,
    })

    expect((await f.visibleTexts(branchId)).texts).toEqual(['One'])
    expect((await f.visibleTexts(f.rootId)).texts).toEqual([
      'One',
      'Two',
      'Three',
    ])
  })

  test('retryMessage and selectMessageVersion on a frozen message isolate via S_override', async () => {
    const f = await createFixture()
    await f.addTurn(f.rootId, 'user', 'Prompt')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'Original answer')
    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m2.messageId,
    })

    const streamId = await retryMessage(f.ctx, {
      sessionId: branchId,
      messageId: m2.messageId,
    })
    expect(streamId).toBeTruthy()
    const stream = (await f.ctx.db.get(streamId!))!
    const retryMsgId = stream.state.processingMessageId!
    expect(retryMsgId).not.toBe(m2.messageId)

    // Live streaming query sees the retried message in S_override.
    const live = await processingMessageSegments(f.ctx, { sessionId: branchId })
    expect(live.map((entry) => entry.messageId)).toEqual([retryMsgId])

    // Finish retry and switch version back and forth without affecting root.
    await f.ctx.db.patch(stream.state.processingContentId!, {
      parts: [{ type: 'text', text: 'Retried answer' }],
    })
    await f.ctx.db.patch(retryMsgId, { status: 'done' })
    await f.ctx.db.delete(streamId!)

    expect((await f.visibleTexts(branchId)).texts).toEqual([
      'Prompt',
      'Retried answer',
    ])
    expect((await f.visibleTexts(f.rootId)).texts).toEqual([
      'Prompt',
      'Original answer',
    ])

    await selectMessageVersion(f.ctx, {
      sessionId: branchId,
      messageId: retryMsgId,
      version: 1,
    })
    expect((await f.visibleTexts(branchId)).texts).toEqual([
      'Prompt',
      'Original answer',
    ])
  })

  test('anchored slot-0 context notes do not duplicate on CoW edit or delete of their anchor', async () => {
    const f = await createFixture()
    await f.addTurn(f.rootId, 'user', 'Prompt')
    const reply = await f.addTurn(f.rootId, 'assistant', 'Answer')
    const replyDoc = (await f.ctx.db.get(reply.messageId))!
    const note = await insertMessage(
      f.ctx,
      {
        sessionId: f.rootId,
        sender: { type: 'agent', id: AGENT },
        role: 'system',
        status: 'done',
        type: 'workspace',
        hidden: true,
        extra: { fingerprint: 'ws-1', anchorMessageId: reply.messageId },
      },
      [{ type: 'text', text: '<system-note>Workspace</system-note>' }],
      { anchor: replyDoc, kind: 'contextNote' },
    )
    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: reply.messageId,
    })

    await editMessage(f.ctx, {
      sessionId: branchId,
      messageId: reply.messageId,
      content: 'Edited answer',
    })
    const branchSlices = await getSessionSegments(f.ctx, branchId)
    const branchMsgs = await listMessagesInRange(f.ctx, branchSlices, {
      order: 'asc',
    })
    const branchNotes = branchMsgs.filter((m) => m.type === 'workspace')
    expect(branchNotes).toHaveLength(1)
    expect(branchNotes[0]!._id).not.toBe(note.messageId)

    // Root still has its original note untouched.
    const rootMsgs = await listMessagesInRange(
      f.ctx,
      await getSessionSegments(f.ctx, f.rootId),
      { order: 'asc' },
    )
    expect(rootMsgs.filter((m) => m.type === 'workspace').map((m) => m._id)).toEqual([
      note.messageId,
    ])
  })
})

describe('multi-segment reads, search, provider history, and authorization', () => {
  test('messagesWindow, messageDestinations, searchMessages, and providerHistory span multiple segments cleanly', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'Alpha pineapple')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'Beta banana')
    await f.addTurn(f.rootId, 'user', 'PostCutoff secretword')

    const { sessionId: branchA } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m2.messageId,
    })
    const a3 = await f.addTurn(branchA, 'user', 'Gamma grape')
    const { sessionId: branchB } = await branch(f.ctx, {
      sessionId: branchA,
      upToMessageId: a3.messageId,
    })
    const b4 = await f.addTurn(branchB, 'assistant', 'Delta pineapple')

    // messagesWindow: older, newer, anchored seek, and afterPosition across 3 segments.
    const older = await messagesWindow(f.ctx, {
      sessionId: branchB,
      anchor: null,
      direction: 'older',
      limit: 2,
    })
    expect(older.page.map((m) => m._id)).toEqual([a3.messageId, b4.messageId])
    expect(older.hasOlder).toBe(true)
    expect(older.atTail).toBe(true)

    const prev = await messagesWindow(f.ctx, {
      sessionId: branchB,
      anchor: { position: older.page[0]!.position },
      anchorInclusive: false,
      direction: 'older',
      limit: 10,
    })
    expect(prev.page.map((m) => m._id)).toEqual([m1.messageId, m2.messageId])
    expect(prev.hasOlder).toBe(false)
    expect(prev.hasNewer).toBe(true)

    // messageDestinations paginates in reverse chronological order across all 3 segments.
    const destPage1 = await messageDestinations(f.ctx, {
      sessionId: branchB,
      paginationOpts: { cursor: null, numItems: 2 },
    })
    const destPage2 = await messageDestinations(f.ctx, {
      sessionId: branchB,
      paginationOpts: { cursor: destPage1.continueCursor, numItems: 10 },
    })
    expect([...destPage1.page, ...destPage2.page].map((d) => d.id)).toEqual([
      b4.messageId,
      a3.messageId,
      m2.messageId,
      m1.messageId,
    ])

    // searchMessages paginates across all 3 segments via composite cursor and excludes post-cutoff parent text.
    const collectSearch = async (term: string) => {
      const ids: Id<'messages'>[] = []
      let cursor: string | null = null
      for (;;) {
        const res = await searchMessages(f.ctx, {
          sessionId: branchB,
          term,
          paginationOpts: { cursor, numItems: 10 },
        })
        ids.push(...res.page.map((hit) => hit._id))
        if (res.isDone) break
        cursor = res.continueCursor
      }
      return ids
    }
    expect(await collectSearch('pineapple')).toEqual([b4.messageId, m1.messageId])
    expect(await collectSearch('secretword')).toEqual([])

    // _getProviderHistory spans all 3 segments in ascending position order.
    const b4Doc = (await f.ctx.db.get(b4.messageId))!
    const streamId = await f.ctx.db.insert('streams', {
      sessionId: branchB,
      agentId: AGENT,
      invokedBy: OWNER,
      generation: 1,
      attempt: 0,
      leaseExpiresAt: Date.now() + 60_000,
      command: { kind: 'invoke' },
      state: {
        phase: 'streaming',
        processingMessageId: 'pending_out' as Id<'messages'>,
      },
      contextBoundaryMessageId: b4.messageId,
      contextBoundaryCreationTime: b4Doc._creationTime,
      contextBoundaryPosition: b4Doc.position,
    })
    const history = await _getProviderHistory(f.ctx, {
      streamId,
      generation: 1,
    })
    expect(history.map((row) => row._id)).toEqual([
      m1.messageId,
      m2.messageId,
      a3.messageId,
      b4.messageId,
    ])
  })

  test('shared branch member can read pre-cutoff attachments/outputs and is denied post-cutoff parent rows', async () => {
    const f = await createFixture()
    const rootSeg = (await f.ctx.db.get(f.rootId))!.tailSegmentId!

    // Pre-cutoff message with attachment + tool output.
    const pre = await f.addTurn(f.rootId, 'assistant', 'Before cutoff')
    const preFileId = await f.ctx.db.insert('attachmentFiles', {
      filename: 'before.png',
      storageId: 'blob_pre' as Id<'_storage'>,
      mediaType: 'image/png',
      byteLength: 10,
    })
    const preAttId = await f.ctx.db.insert('attachments', {
      sessionId: f.rootId,
      segmentId: rootSeg,
      messageId: pre.messageId,
      uploaderId: OWNER,
      fileId: preFileId,
      storageId: 'blob_pre' as Id<'_storage'>,
      filename: 'before.png',
      mediaType: 'image/png',
    })
    await f.ctx.db.patch(pre.contentId, {
      parts: [
        {
          type: 'file',
          url: `attachment:${preAttId}`,
          attachmentId: preAttId,
          filename: 'before.png',
          mediaType: 'image/png',
        },
        {
          type: 'tool-shell',
          toolCallId: 'pre-tool',
          state: 'output-available',
          outputRef: 'tool_blob_pre',
        },
      ],
    })

    // Post-cutoff message with attachment + tool output in the same root segment.
    const post = await f.addTurn(f.rootId, 'assistant', 'After cutoff')
    const postFileId = await f.ctx.db.insert('attachmentFiles', {
      filename: 'after.png',
      storageId: 'blob_post' as Id<'_storage'>,
      mediaType: 'image/png',
      byteLength: 10,
    })
    const postAttId = await f.ctx.db.insert('attachments', {
      sessionId: f.rootId,
      segmentId: rootSeg,
      messageId: post.messageId,
      uploaderId: OWNER,
      fileId: postFileId,
      storageId: 'blob_post' as Id<'_storage'>,
      filename: 'after.png',
      mediaType: 'image/png',
    })
    await f.ctx.db.patch(post.contentId, {
      parts: [
        {
          type: 'file',
          url: `attachment:${postAttId}`,
          attachmentId: postAttId,
          filename: 'after.png',
          mediaType: 'image/png',
        },
        {
          type: 'tool-shell',
          toolCallId: 'post-tool',
          state: 'output-available',
          outputRef: 'tool_blob_post',
        },
      ],
    })

    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: pre.messageId,
    })
    // Share ONLY the branch with GUEST (not the parent).
    await f.ctx.db.insert('userSessions', {
      sessionId: branchId,
      userId: GUEST,
      role: 'member',
      groupKey: 'ungrouped',
    })
    const guestCtx = { ...f.ctx, userId: GUEST, role: 'user' as const }

    // Pre-cutoff attachment, reply attachment, and tool output URL are readable by GUEST.
    const urls = await getUrlMap(guestCtx, { ids: [preAttId, postAttId] })
    expect(urls[preAttId]).toBeDefined()
    expect(urls[postAttId]).toBeUndefined()

    expect(
      await getReplyAttachment(guestCtx, {
        sessionId: branchId,
        messageId: pre.messageId,
      }),
    ).toMatchObject({ attachmentId: preAttId })
    expect(
      await getReplyAttachment(guestCtx, {
        sessionId: branchId,
        messageId: post.messageId,
      }),
    ).toBeNull()

    expect(
      await getToolOutputUrl(guestCtx, {
        sessionId: branchId,
        messageId: pre.messageId,
        toolCallId: 'pre-tool',
      }),
    ).toBe('https://storage.test/tool_blob_pre')
    expect(
      await getToolOutputUrl(guestCtx, {
        sessionId: branchId,
        messageId: post.messageId,
        toolCallId: 'post-tool',
      }),
    ).toBeNull()
  })
})
