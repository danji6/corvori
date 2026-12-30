/// <reference types="bun-types" />
import { flattenWindowPages } from '@/lib/chat/message-window-pages'
import { stableMessageKey } from '@/lib/chat/rows'
import type { Id } from '@cv/convex/_generated/dataModel'
import { get as getAppearance } from '@cv/convex/model/appearances'
import { changeDiff, changeSummary, cleanupChanges } from '@cv/convex/model/changes/sets'
import { insertCommandChip } from '@cv/convex/model/chat/commandChips'
import { deleteMessage, deleteMessagesFrom, editMessage, editMessagePart } from '@cv/convex/model/chat/mutations'
import { messagesWindow } from '@cv/convex/model/chat/queries'
import { getReplyAttachment, quoteMessage } from '@cv/convex/model/chat/replies'
import { insertMessage } from '@cv/convex/model/messageContents'
import { getProfile } from '@cv/convex/model/session/authorProfiles'
import { withFolderWorkspace } from '@cv/convex/model/session/folderContext'
import { pin } from '@cv/convex/model/session/folders'
import { placeSession, sessionFamilies } from '@cv/convex/model/session/folderTransitionSessions'
import { branchSessions } from '@cv/convex/model/session/folderTree'
import { gcSegmentBatch } from '@cv/convex/model/session/segmentGc'
import { listMessagesInRange } from '@cv/convex/model/session/segmentReader'
import { createInitialSegment, getSessionSegments } from '@cv/convex/model/session/segments'
import { branch, createSideChat } from '@cv/convex/model/session/sessionDuplicate'
import { remove } from '@cv/convex/model/session/sessionTeardown'
import { promoteSideChat } from '@cv/convex/model/session/sideChats'
import { savedExecResult } from '@cv/convex/model/workspaceExec/resultRecords'
import { messagePosition } from '@cv/core/message-position'
import * as ToolNames from '@cv/core/tool-names'
import { describe, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const OWNER = 'owner' as Id<'users'>
const GUEST = 'guest' as Id<'users'>
const AGENT = 'agent_1' as Id<'agents'>
const OTHER_AGENT = 'agent_2' as Id<'agents'>

async function createFixture() {
  const f = skillsDatabase({
    by_messageId_version_segment: ['messageId', 'version', 'segmentIndex'],
    by_segmentId_number: ['segmentId', 'number'],
    by_changeSetId_key: ['changeSetId', 'file.key'],
    by_sourcePosition: ['sourcePosition'],
  })
  const { ctx, db, rows } = f
  let clock = 100
  const origInsert = db.insert
  db.insert = (table, fields) => origInsert(table, { _creationTime: clock++, ...fields })

  const deletedBlobs: string[] = []
  const deletedSet = new Set<string>()
  Object.assign(ctx, {
    userId: OWNER,
    role: 'admin',
    storage: {
      delete: async (id: string) => {
        if (deletedSet.has(id)) throw new Error(`Missing blob ${id}`)
        deletedSet.add(id)
        deletedBlobs.push(id)
      },
      getUrl: async (id: string) => `https://storage.test/${id}`,
    },
  })
  Object.assign(ctx.scheduler, { cancel: async () => {} })

  rows('users').push(
    { _id: OWNER, subject: 'owner', role: 'admin' },
    { _id: GUEST, subject: 'guest', role: 'user' },
  )
  rows('agents').push(
    { _id: AGENT, ownerId: OWNER, name: 'Code', theme: 'midnight' },
    { _id: OTHER_AGENT, ownerId: OWNER, name: 'Reviewer', theme: 'sunset' },
  )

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
    return insertMessage(
      ctx,
      { sessionId, sender, role, status: 'done', ...extra },
      [{ type: 'text', text }],
    )
  }

  async function drainScheduledGc() {
    for (const job of f.scheduled) {
      if (getFunctionName(job.reference as never) === 'sessions:_gcSegmentBatch') {
        await gcSegmentBatch(ctx,
          (job.args as { segmentId: Id<'messageSegments'> }).segmentId)
      }
    }
  }

  return { ...f, rootId, deletedBlobs, addTurn, drainScheduledGc }
}

describe('P0 data integrity & GC audit regressions', () => {
  test('C1: savedExecResult resolves on segment-based messageContents, branches, and CoW clones', async () => {
    const f = await createFixture()
    const segId = (await f.ctx.db.get(f.rootId))!.tailSegmentId!
    const blobId = 'blob_exec_1' as Id<'_storage'>
    const { messageId, contentId } = await insertMessage(
      f.ctx,
      {
        sessionId: f.rootId,
        sender: { type: 'agent', id: AGENT },
        role: 'assistant',
        status: 'done',
      },
      [
        {
          type: ToolNames.EXEC_TOOL_PART_TYPE,
          toolCallId: 'tc_1',
          cellId: 'cell_1',
          state: 'output-available',
          execResultNumber: 1,
          outputRef: blobId,
        },
        { type: 'text', text: 'Done' },
      ],
    )
    await f.ctx.db.insert('execResults', {
      sessionId: f.rootId,
      segmentId: segId,
      number: 1,
      messageId,
      contentId,
      version: 1,
      toolCallId: 'tc_1',
      cellId: 'cell_1',
      storageId: blobId,
      bytes: 512,
    })
    await f.ctx.db.patch(f.rootId, { lastExecResultNumber: 1 })

    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: messageId,
    })
    expect((await f.ctx.db.get(branchId))?.lastExecResultNumber).toBe(1)

    // Verify reading from branch before CoW.
    const branchStreamId = (await f.ctx.db.insert('streams', {
      sessionId: branchId,
      agentId: AGENT,
      invokedBy: OWNER,
      generation: 1,
      attempt: 0,
      command: { kind: 'invoke' },
      leaseExpiresAt: Date.now() + 60_000,
      state: { phase: 'streaming', processingMessageId: messageId },
    })) as Id<'streams'>
    expect(
      await savedExecResult(f.ctx, { streamId: branchStreamId, generation: 1, id: 'r1' }),
    ).toEqual({ storageId: blobId, bytes: 512 })
    await f.ctx.db.delete(branchStreamId)

    // CoW-edit the text part in branch; savedExecResult still resolves via cloned execResults.
    const editRes = await editMessagePart(f.ctx, {
      sessionId: branchId,
      messageId,
      segmentIndex: 0,
      partIndex: 1,
      text: 'Done (edited)',
    })
    expect(editRes.deleted).toBe(false)
    expect(editRes.messageId).not.toBe(messageId)
    const afterStreamId = (await f.ctx.db.insert('streams', {
      sessionId: branchId,
      agentId: AGENT,
      invokedBy: OWNER,
      generation: 1,
      attempt: 0,
      command: { kind: 'invoke' },
      leaseExpiresAt: Date.now() + 60_000,
      state: { phase: 'streaming', processingMessageId: editRes.messageId },
    })) as Id<'streams'>
    expect(
      await savedExecResult(f.ctx, { streamId: afterStreamId, generation: 1, id: 'r1' }),
    ).toEqual({ storageId: blobId, bytes: 512 })
  })

  test('C2: CoW refcounts shared tool-output and link-preview blobs and reschedules pending previews', async () => {
    const f = await createFixture()
    const toolBlob = 'blob_tool_shared' as Id<'_storage'>
    const previewBlob = 'blob_preview_shared' as Id<'_storage'>
    const { messageId, contentId } = await insertMessage(
      f.ctx,
      {
        sessionId: f.rootId,
        sender: { type: 'agent', id: AGENT },
        role: 'assistant',
        status: 'done',
      },
      [
        {
          type: ToolNames.EXEC_TOOL_PART_TYPE,
          toolCallId: 'tc_1',
          cellId: 'cell_1',
          state: 'output-available',
          execResultNumber: 1,
          outputRef: toolBlob,
        },
        { type: 'text', text: 'Check https://example.com and https://pending.test' },
      ],
    )
    await f.ctx.db.patch(contentId, {
      linkPreviewGeneration: 1,
      linkPreviews: [
        {
          url: 'https://example.com',
          state: 'ready',
          kind: 'website',
          title: 'Example',
          imageStorageId: previewBlob,
        },
        {
          url: 'https://pending.test',
          state: 'pending',
          generation: 1,
        },
      ],
    })

    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: messageId,
    })

    // CoW edit on branch shares both blobs and reschedules the pending preview.
    const res = await editMessagePart(f.ctx, {
      sessionId: branchId,
      messageId,
      segmentIndex: 0,
      partIndex: 1,
      text: 'Updated https://example.com and https://pending.test',
    })
    expect(
      f.scheduled.some(
        (job) =>
          getFunctionName(job.reference as never)
          === 'actions/messages:_loadLinkPreviews',
      ),
    ).toBe(true)

    // Deleting branch + running GC must NOT delete the blobs still owned by root.
    await deleteMessage(f.ctx, { sessionId: branchId, messageId: res.messageId })
    await remove(f.ctx, { sessionId: branchId })
    await f.drainScheduledGc()
    expect(f.deletedBlobs).toEqual([])

    // Deleting root (last owner) + running GC deletes each blob cleanly without throwing.
    await remove(f.ctx, { sessionId: f.rootId })
    await f.drainScheduledGc()
    expect(f.deletedBlobs.sort()).toEqual([previewBlob, toolBlob].sort())
  })

  test('C3: messagePosition keeps anchored notes on a CoW-cloned anchor inside overrideSlice bounds', () => {
    const originalAnchor = { _id: 'm_orig', _creationTime: 1000 }
    const origPos = messagePosition(originalAnchor)
    // CoW clone gets a brand new _id and much later _creationTime, preserving position.
    const cowAnchor = { _id: 'm_clone', _creationTime: 999999, position: origPos }
    const notePos = messagePosition(
      { _id: 'note_new', _creationTime: 1000005 },
      { anchor: cowAnchor, kind: 'contextNote' },
    )
    const spanStart = origPos.slice(0, -1)
    expect(notePos > spanStart).toBe(true)
    expect(notePos < origPos).toBe(true)
  })

  test('C4: deleteMessagesFrom after auto-unfreezing removes intermediate CoW override slices', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'M1')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'M2')
    const m3 = await f.addTurn(f.rootId, 'user', 'M3')

    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m3.messageId,
    })
    // CoW edit M2 on root -> slices become [S0(<P2!), S_override(P2), S0(>P2)].
    await editMessage(f.ctx, {
      sessionId: f.rootId,
      messageId: m2.messageId,
      content: 'M2 edited on root',
    })
    // Delete branch -> S0 auto-unfreezes while S_override still sits in the middle.
    await remove(f.ctx, { sessionId: branchId })

    await deleteMessagesFrom(f.ctx, {
      sessionId: f.rootId,
      messageId: m1.messageId,
    })
    const remaining = await listMessagesInRange(
      f.ctx,
      await getSessionSegments(f.ctx, f.rootId),
      { order: 'asc' },
    )
    expect(remaining).toHaveLength(0)
  })
})

describe('P1 & P2 branching isolation, side-chat authority, and CoW stability', () => {
  test('H1: busy side-chat creation stops before an active processing turn even with a queued user message after it', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'Settled question')
    const m2 = await f.addTurn(f.rootId, 'assistant', 'Streaming...', {
      status: 'processing',
    })
    await f.addTurn(f.rootId, 'user', 'Queued follow-up while busy')

    const { sessionId: sideId } = await createSideChat(f.ctx, { sessionId: f.rootId })
    const sideMsgs = await listMessagesInRange(
      f.ctx,
      await getSessionSegments(f.ctx, sideId),
      { order: 'asc' },
    )
    const ids = sideMsgs.map((m) => m._id)
    expect(ids).toContain(m1.messageId)
    expect(ids).not.toContain(m2.messageId)

    const rootSegId = (await f.ctx.db.get(f.rootId))!.tailSegmentId!
    const rootSeg = await f.ctx.db.get(rootSegId)
    const m2Doc = (await f.ctx.db.get(m2.messageId))!
    expect(rootSeg?.frozenThroughPosition).toBeDefined()
    expect(rootSeg!.frozenThroughPosition! < m2Doc.position).toBe(true)
  })

  test('H2: authorProfiles and appearances enforce branch slice cutoffs', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'Pre-branch')
    // Post-cutoff message from OTHER_AGENT in root.
    await insertMessage(
      f.ctx,
      {
        sessionId: f.rootId,
        sender: { type: 'agent', id: OTHER_AGENT },
        role: 'assistant',
        status: 'done',
      },
      [{ type: 'text', text: 'Post-branch secret agent' }],
    )

    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m1.messageId,
    })
    await f.ctx.db.insert('userSessions', {
      sessionId: branchId,
      userId: GUEST,
      role: 'member',
      groupKey: 'ungrouped',
    })
    const guestCtx = { ...f.ctx, userId: GUEST, role: 'user' as const }

    expect(
      await getProfile(guestCtx, {
        sessionId: branchId,
        sender: { type: 'agent', id: OTHER_AGENT },
      }),
    ).toBeNull()
    expect(
      await getAppearance(guestCtx, { sessionId: branchId, agentId: OTHER_AGENT }),
    ).toBeNull()
  })

  test('H4: changeSets restrict cross-branch restore, authorize branch reads, survive parent delete, and clone on CoW', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'assistant', 'Edited a file', {
      hasChanges: true,
    })
    const diffBlob = 'blob_diff_1' as Id<'_storage'>
    const csId = (await f.ctx.db.insert('changeSets', {
      sessionId: f.rootId,
      agentId: AGENT,
      streamId: 'stream_done' as Id<'streams'>,
      groupId: 'grp_1',
      root: true,
      messageId: m1.messageId,
      version: 1,
      workspace: { kind: 'local', id: 'ws_1' } as never,
      phase: 'ready',
      state: 'applied',
      revision: 1,
      fileCount: 1,
      additions: 3,
      deletions: 1,
      issues: [],
      conflicts: [],
      writersSettled: true,
    })) as Id<'changeSets'>
    await f.ctx.db.insert('changeFiles', {
      sessionId: f.rootId,
      changeSetId: csId,
      file: {
        key: 'a.ts',
        path: 'a.ts',
        kind: 'modified',
        additions: 3,
        deletions: 1,
        binary: false,
        truncated: false,
      },
      diffStorageId: diffBlob,
    })

    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m1.messageId,
    })
    await f.ctx.db.insert('userSessions', {
      sessionId: branchId,
      userId: GUEST,
      role: 'member',
      groupKey: 'ungrouped',
    })

    // Inherited branch checkpoint cannot restore parent workspace, even for admin.
    const branchSummary = await changeSummary(f.ctx, {
      sessionId: branchId,
      messageId: m1.messageId,
      version: 1,
    })
    expect(branchSummary?.canRestore).toBe(false)

    // Shared branch member can read diff via branch sessionId.
    const guestCtx = { ...f.ctx, userId: GUEST, role: 'user' as const }
    expect(
      await changeDiff(guestCtx, {
        changeSetId: csId,
        fileKey: 'a.ts',
        sessionId: branchId,
      }),
    ).toBe(`https://storage.test/${diffBlob}`)

    // Deleting parent and running cleanupChanges preserves diffs while branch still references S0.
    await remove(f.ctx, { sessionId: f.rootId })
    await cleanupChanges(f.ctx, { sessionId: f.rootId })
    expect(await f.ctx.db.get(csId)).not.toBeNull()
    expect(f.deletedBlobs).toEqual([])

    // CoW-editing on branch clones changeSet onto the new messageId.
    const editRes = await editMessagePart(f.ctx, {
      sessionId: branchId,
      messageId: m1.messageId,
      segmentIndex: 0,
      partIndex: 0,
      text: 'Edited on branch',
    })
    const clonedSummary = await changeSummary(f.ctx, {
      sessionId: branchId,
      messageId: editRes.messageId,
      version: 1,
    })
    expect(clonedSummary).not.toBeNull()
    expect(clonedSummary?.canRestore).toBe(false)
  })

  test('H5 & M1: frozen delete preserves slot-0 context notes and drops empty prefix slices; CoW summary edit keeps slot-1 chip', async () => {
    const f = await createFixture()
    const summary = await f.addTurn(f.rootId, 'assistant', 'Compacted summary', {
      type: 'summary',
    })
    const summaryDoc = (await f.ctx.db.get(summary.messageId))!
    const note = await insertMessage(
      f.ctx,
      {
        sessionId: f.rootId,
        sender: { type: 'agent', id: AGENT },
        role: 'system',
        status: 'done',
        type: 'workspace',
        hidden: true,
        extra: { fingerprint: 'ws-1', anchorMessageId: summary.messageId },
      },
      [{ type: 'text', text: 'Workspace context' }],
      { anchor: summaryDoc, kind: 'contextNote' },
    )
    const chipId = await insertCommandChip(
      f.ctx,
      f.rootId,
      OWNER,
      { name: 'autoCompact', source: 'contextWindow' },
      'ran',
      summaryDoc,
    )

    const { sessionId: branchA } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: summary.messageId,
    })
    const { sessionId: branchB } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: summary.messageId,
    })

    // H5 Part 1: Deleting frozen message on branchA preserves its slot-0 workspace note.
    await deleteMessage(f.ctx, { sessionId: branchA, messageId: summary.messageId })
    const branchAMsgs = await listMessagesInRange(
      f.ctx,
      await getSessionSegments(f.ctx, branchA),
      { order: 'asc' },
    )
    expect(branchAMsgs.map((m) => m._id)).toEqual([note.messageId])

    // H5 Part 2: Editing frozen summary on branchB clones its slot-1 compaction chip too.
    await editMessage(f.ctx, {
      sessionId: branchB,
      messageId: summary.messageId,
      content: 'Edited summary',
    })
    const branchBMsgs = await listMessagesInRange(
      f.ctx,
      await getSessionSegments(f.ctx, branchB),
      { order: 'asc' },
    )
    expect(branchBMsgs.some((m) => m.type === 'command')).toBe(true)
    expect(branchBMsgs.find((m) => m.type === 'command')?._id).not.toBe(chipId)

    // M1: Deleting the sole first message (with no preceding messages) drops empty prefix slice.
    const mOnly = await f.addTurn(f.rootId, 'user', 'Only')
    const { sessionId: bC } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: mOnly.messageId,
    })
    await deleteMessage(f.ctx, { sessionId: bC, messageId: summary.messageId })
    await deleteMessage(f.ctx, { sessionId: bC, messageId: note.messageId })
    await deleteMessage(f.ctx, { sessionId: bC, messageId: mOnly.messageId })
    const bCSlices = await getSessionSegments(f.ctx, bC)
    // Only the writable tail slice should remain; S0 is not pinned by an empty prefix.
    expect(bCSlices).toHaveLength(1)
  })

  test('H10 & M4: side chats dynamically follow parent folder moves, join sessionFamilies, and block pin', async () => {
    const f = await createFixture()
    const folder1 = (await f.ctx.db.insert('sessionFolders', {
      ownerId: OWNER,
      name: 'Folder 1',
      position: 0,
      revision: 0,
      sources: [{ id: 'ws1', label: 'WS 1', path: '/tmp/ws1' }],
    })) as Id<'sessionFolders'>
    const folder2 = (await f.ctx.db.insert('sessionFolders', {
      ownerId: OWNER,
      name: 'Folder 2',
      position: 1,
      revision: 0,
      sources: [{ id: 'ws2', label: 'WS 2', path: '/tmp/ws2' }],
    })) as Id<'sessionFolders'>

    await placeSession(f.ctx, (await f.ctx.db.get(f.rootId))!, folder1)
    await f.addTurn(f.rootId, 'user', 'Hello')
    const { sessionId: sideId } = await createSideChat(f.ctx, { sessionId: f.rootId })

    // Active side chat is excluded from branchSessions roots, included in sessionFamilies.
    const folder1Doc = (await f.ctx.db.get(folder1))!
    expect((await branchSessions(f.ctx, [folder1Doc])).map((s) => s._id)).toEqual([
      f.rootId,
    ])
    const family = await sessionFamilies(f.ctx, [(await f.ctx.db.get(f.rootId))!])
    expect(family.map((s) => s._id)).toContain(sideId)

    // Pinning an active side chat is rejected.
    await expect(pin(f.ctx, { sessionId: sideId, pinned: true })).rejects.toThrow(
      'Side chats cannot be pinned',
    )

    // Moving parent to folder2 dynamically updates side chat's resolved folderId & workspace.
    await placeSession(f.ctx, (await f.ctx.db.get(f.rootId))!, folder2)
    const resolvedSide = await withFolderWorkspace(f.ctx, (await f.ctx.db.get(sideId))!)
    expect(resolvedSide.folderId).toBe(folder2)

    // Promoting materializes the parent's current folderId onto the promoted session.
    await promoteSideChat(f.ctx, { sessionId: sideId })
    expect((await f.ctx.db.get(sideId))?.folderId).toBe(folder2)
    expect((await f.ctx.db.get(sideId))?.sideChat).toBeUndefined()
  })

  test('H12 & M3: seek, quotes, and client row keys stay stable across CoW _id swaps', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'user', 'Original quoted text')
    const m1Doc = (await f.ctx.db.get(m1.messageId))!
    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m1.messageId,
    })

    // CoW-edit m1 on branch -> new _id at the exact same immutable position.
    const editRes = await editMessagePart(f.ctx, {
      sessionId: branchId,
      messageId: m1.messageId,
      segmentIndex: 0,
      partIndex: 0,
      text: 'CoW updated text',
    })
    expect(editRes.messageId).not.toBe(m1.messageId)

    // Seeking by the old messageId resolves via position to the CoW clone.
    const win = await messagesWindow(f.ctx, {
      sessionId: branchId,
      anchor: { messageId: m1.messageId },
      direction: 'newer',
      limit: 10,
    })
    expect(win.page.map((m) => m._id)).toEqual([editRes.messageId])

    // Quoting by the old messageId seamlessly resolves to the live CoW clone.
    const quote = await quoteMessage(f.ctx, branchId, m1.messageId)
    expect(quote.target?.id).toBe(editRes.messageId)
    expect(quote.target?.position).toBe(m1Doc.position)

    // getReplyAttachment follows CoW swap cleanly (no 404).
    expect(
      await getReplyAttachment(f.ctx, { sessionId: branchId, messageId: m1.messageId }),
    ).toBeNull()

    // Client stableMessageKey & flattenWindowPages stay stable across CoW _id swaps.
    expect(stableMessageKey(m1.messageId, { position: m1Doc.position })).toBe(
      stableMessageKey(editRes.messageId, { position: m1Doc.position }),
    )
    const flattened = flattenWindowPages([
      {
        page: [{
          _id: m1.messageId,
          position: m1Doc.position,
          selectedVersion: 1,
          segments: [],
          sizeBytes: 0,
          hasOlderSegments: false,
          hasNewerSegments: false,
        }],
        hasOlder: false,
        hasNewer: false,
        atTail: false,
      } as never,
      {
        page: [{
          _id: editRes.messageId,
          position: m1Doc.position,
          selectedVersion: 1,
          segments: [],
          sizeBytes: 0,
          hasOlderSegments: false,
          hasNewerSegments: false,
        }],
        hasOlder: false,
        hasNewer: false,
        atTail: true,
      } as never,
    ])
    expect(flattened.map((m) => m._id)).toEqual([editRes.messageId])
  })
})
