import type { Id } from '@cv/convex/_generated/dataModel'
import { branch, copySession, duplicate } from '@cv/convex/model/session/sessions'
import { messagePosition } from '@cv/core/message-position'
import { describe, expect, test } from 'bun:test'
import { makeCtx, MEMBER, OWNER, seedMembership, seedMessage, seedSession } from '~/tests/helpers/session-duplicate'

describe('sessions.duplicate', () => {
  test('copies transcript, links, plan and environment into a fresh owned session', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, {
      activeAgentId: 'agents_1',
      model: { id: 'model-a', label: 'Model A' },
      reasoningEffort: 'high',
      mode: 'plan',
      lastMessagePreview: 'bye',
      firstMessagePreview: 'hi',
      folderId: 'folder_1',
      settings: { slowModeMs: 500, disabled: true },
    })
    tables.sessionFolders.push({
      _id: 'folder_1',
      ownerId: OWNER,
      name: 'Repo',
      revision: 1,
      sources: [{ id: 'root', path: '/repo', label: 'repo' }],
    })
    tables.sessionAgents.push({
      _id: 'link_1',
      sessionId: 'session_1',
      agentId: 'agents_1',
      addedBy: OWNER,
    })
    tables.plans.push({
      _id: 'plan_1',
      sessionId: 'session_1',
      content: '# Plan',
      status: 'approved',
      dirty: true,
      updatedAt: 1,
    })
    tables.sessionState.push({
      _id: 'state_1',
      sessionId: 'session_1',
      environment: { varKey: 'value' },
      updatedAt: 1,
    })

    const textId = seedMessage(
      tables,
      {
        sessionId: 'session_1',
        appearanceId: 'look_1',
        senderName: 'At send time',
      },
      [{ type: 'text', text: 'hello' }],
    )
    // An older retry generation that must not be copied
    tables.messages[0].selectedVersion = 2
    tables.messages[0].versionCount = 2
    tables.messages[0].metadata = { duration: 12 }
    tables.messageContents.push({
      _id: 'msg_old_version_row',
      messageId: textId,
      sessionId: 'session_1',
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text: 'stale generation' }],
    })
    tables.messageContents.find((row) => row._id === `${textId}_c0`)!.version = 2

    const { sessionId } = await duplicate(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })

    const copy = tables.sessions.find((row) => row._id === sessionId)!
    expect(copy.title).toBe('Source (copy)')
    expect(copy.ownerId).toBe(OWNER)
    expect(copy.activeAgentId).toBe('agents_1')
    expect(copy.model).toEqual({ id: 'model-a', label: 'Model A' })
    expect(copy.reasoningEffort).toBe('high')
    expect(copy.mode).toBe('plan')
    expect(copy.lastMessagePreview).toBe('bye')
    expect(copy.firstMessagePreview).toBe('hi')
    // Copies inherit their source folder without a sidecar rebind.
    expect(copy.folderId).toBe('folder_1')
    expect(copy.workspace).toBeUndefined()
    expect(copy.parent).toBeUndefined()
    // A copy starts enabled even when its source was disabled
    expect(copy.settings).toEqual({ slowModeMs: 500 })

    const membership = tables.userSessions.find(
      (row) => row.sessionId === sessionId && row.userId === OWNER,
    )!
    expect(membership.role).toBe('owner')
    expect(membership.groupKey).toBe('folder_1')
    expect(membership.pinned).toBeUndefined()
    expect(membership.title).toBe('Source (copy)')
    expect(
      tables.sessionAgents.some((row) => row.sessionId === sessionId),
    ).toBe(true)

    const plan = tables.plans.find((row) => row.sessionId === sessionId)!
    expect(plan.content).toBe('# Plan')
    expect(plan.status).toBe('approved')
    expect(plan.dirty).toBe(true)

    const state = tables.sessionState.find(
      (row) => row.sessionId === sessionId,
    )!
    expect(state.environment).toEqual({ varKey: 'value' })

    const copies = tables.messages.filter((row) => row.sessionId === sessionId)
    expect(copies).toHaveLength(1)
    const [copied] = copies
    expect(copied.status).toBe('done')
    expect(copied.sender).toEqual(tables.messages[0].sender)
    expect(copied.senderName).toBe('At send time')
    expect(copied).not.toHaveProperty('appearanceId')
    expect(copied.metadata).toEqual({ duration: 12 })
    // The selected generation becomes the copy's version 1
    expect(copied.versionCount).toBe(1)
    expect(copied.selectedVersion).toBe(1)
    const content = tables.messageContents.find(
      (row) => row.messageId === copied._id,
    )!
    expect(content.parts).toEqual([{ type: 'text', text: 'hello' }])
    expect(content.version).toBe(1)
    expect(content.segmentIndex).toBe(0)
    expect(tables.messages.find((row) => row._id === textId)).toBeTruthy()
  })

  test('copies context resets while skipping command chips and processing leftovers', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables)
    seedMessage(tables, { sessionId: 'session_1' }, [
      { type: 'text', text: 'a' },
    ])
    seedMessage(
      tables,
      { sessionId: 'session_1', type: 'command', extra: { status: 'ran' } },
      [],
    )
    seedMessage(
      tables,
      {
        sessionId: 'session_1',
        type: 'contextReset',
        role: 'system',
        hidden: true,
      },
      [],
    )
    seedMessage(tables, { sessionId: 'session_1', status: 'processing' }, [
      { type: 'text', text: 'half-written' },
    ])

    const { sessionId } = await duplicate(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })

    const contents = tables.messageContents.filter(
      (row) => row.sessionId === sessionId,
    )
    expect(contents).toHaveLength(2)
    expect(contents[0].parts).toEqual([{ type: 'text', text: 'a' }])
    expect(contents[1].parts).toEqual([])
    expect(
      tables.messages.find((row) => row._id === contents[1].messageId),
    ).toMatchObject({
      type: 'contextReset',
      hidden: true,
      contextEligible: false,
    })
  })

  test('copies referenced media, remaps part ids and re-parents the copy', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables)
    const messageId = seedMessage(tables, { sessionId: 'session_1' }, [
      { type: 'file', url: 'x', attachmentId: 'att_used' },
      { type: 'text', text: 'see attachment' },
    ])
    tables.attachments.push({
      _id: 'att_used',
      fileId: 'file_used',
      storageId: 'blob_1',
      uploaderId: OWNER,
      sessionId: 'session_1',
      messageId,
      filename: 'image.png',
      mediaType: 'image/png',
    })
    tables.attachments.push({
      _id: 'att_staged',
      fileId: 'file_staged',
      storageId: 'blob_2',
      uploaderId: OWNER,
      sessionId: 'session_1',
      filename: 'staged.png',
      mediaType: 'image/png',
    })

    const { sessionId } = await duplicate(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })

    // Only the referenced attachment is copied; staged uploads are left alone
    const copies = tables.attachments.filter(
      (row) => row.sessionId === sessionId,
    )
    expect(copies).toHaveLength(1)
    const [attachmentCopy] = copies
    expect(attachmentCopy.storageId).toBe('blob_1')

    const [content] = tables.messageContents.filter(
      (row) => row.sessionId === sessionId,
    )
    const [filePart] = content.parts as Array<Record<string, unknown>>
    expect(filePart.attachmentId).toBe(attachmentCopy._id)

    const copiedMessage = tables.messages.find(
      (row) => row.sessionId === sessionId,
    )!
    expect(attachmentCopy.messageId).toBe(copiedMessage._id)
  })

  test('refuses non-owners', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables)
    seedMembership(tables, MEMBER)

    const memberCtx = { ...ctx, userId: MEMBER }
    expect(
      duplicate(memberCtx as never, {
        sessionId: 'session_1' as Id<'sessions'>,
      }),
    ).rejects.toThrow()
  })

  test('refuses sub-agent child sessions', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, { parent: { sessionId: 'session_parent' } })

    expect(
      duplicate(ctx as never, {
        sessionId: 'session_1' as Id<'sessions'>,
      }),
    ).rejects.toThrow()
  })

  test('re-parents all attachments when a message references multiple files', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables)
    const messageId = seedMessage(tables, { sessionId: 'session_1' }, [
      { type: 'file', url: 'x', attachmentId: 'att_1' },
      { type: 'file', url: 'y', attachmentId: 'att_2' },
    ])
    tables.attachments.push(
      {
        _id: 'att_1',
        fileId: 'file_1',
        storageId: 'blob_1',
        uploaderId: OWNER,
        sessionId: 'session_1',
        messageId,
        filename: 'a.png',
        mediaType: 'image/png',
      },
      {
        _id: 'att_2',
        fileId: 'file_2',
        storageId: 'blob_2',
        uploaderId: OWNER,
        sessionId: 'session_1',
        messageId,
        filename: 'b.png',
        mediaType: 'image/png',
      },
    )

    const { sessionId } = await duplicate(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })

    const copiedMessage = tables.messages.find(
      (row) => row.sessionId === sessionId,
    )!
    const copies = tables.attachments.filter(
      (row) => row.sessionId === sessionId,
    )
    expect(copies).toHaveLength(2)
    expect(copies.map((row) => row.messageId)).toEqual([
      copiedMessage._id,
      copiedMessage._id,
    ])
  })
})

describe('sessions.branch', () => {
  test('copies only messages up to the cutoff and excludes later messages, attachments and notes', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, {
      title: 'Main chat',
      firstMessagePreview: 'first',
      lastMessagePreview: 'third',
    })
    tables.plans.push({
      _id: 'plan_1',
      sessionId: 'session_1',
      content: '# Plan',
      status: 'draft',
      updatedAt: 1,
    })
    tables.sessionState.push({
      _id: 'state_1',
      sessionId: 'session_1',
      environment: { envKey: 'kept' },
      updatedAt: 1,
    })

    const m1 = seedMessage(tables, { sessionId: 'session_1' }, [
      { type: 'text', text: 'first' },
      { type: 'file', url: 'x', attachmentId: 'att_early' },
    ])
    const m2 = seedMessage(
      tables,
      {
        sessionId: 'session_1',
        role: 'assistant',
        sender: { type: 'agent', id: 'agents_1' },
        selectedVersion: 2,
        versionCount: 2,
      },
      [{ type: 'text', text: 'second (v2)' }],
    )
    tables.messageContents.find((row) => row._id === `${m2}_c0`)!.version = 2
    const m2Doc = tables.messages.find((row) => row._id === m2)!
    const anchorM2 = {
      _id: m2,
      _creationTime: m2Doc._creationTime as number,
    }
    // Context note anchored to m2's selected version (must be kept)
    seedMessage(
      tables,
      {
        sessionId: 'session_1',
        role: 'system',
        type: 'mode',
        hidden: true,
        position: messagePosition(
          { _id: 'note_keep', _creationTime: 99 },
          { anchor: anchorM2, kind: 'contextNote' },
        ),
        extra: { anchorMessageId: m2, anchorVersion: 2 },
      },
      [{ type: 'text', text: 'mode v2' }],
    )
    // Context note anchored to m2's stale version (must be excluded)
    seedMessage(
      tables,
      {
        sessionId: 'session_1',
        role: 'system',
        type: 'mode',
        hidden: true,
        position: messagePosition(
          { _id: 'note_stale', _creationTime: 98 },
          { anchor: anchorM2, kind: 'contextNote' },
        ),
        extra: { anchorMessageId: m2, anchorVersion: 1 },
      },
      [{ type: 'text', text: 'mode v1' }],
    )

    const m3 = seedMessage(tables, { sessionId: 'session_1' }, [
      { type: 'text', text: 'third' },
      { type: 'file', url: 'y', attachmentId: 'att_late' },
    ])
    const m3Doc = tables.messages.find((row) => row._id === m3)!
    seedMessage(
      tables,
      {
        sessionId: 'session_1',
        role: 'system',
        type: 'workspace',
        hidden: true,
        position: messagePosition(
          { _id: 'note_late', _creationTime: 100 },
          {
            anchor: { _id: m3, _creationTime: m3Doc._creationTime as number },
            kind: 'contextNote',
          },
        ),
        extra: { anchorMessageId: m3 },
      },
      [{ type: 'text', text: 'later workspace note' }],
    )

    tables.attachments.push(
      {
        _id: 'att_early',
        fileId: 'file_early',
        storageId: 'blob_early',
        uploaderId: OWNER,
        sessionId: 'session_1',
        messageId: m1,
        filename: 'early.png',
        mediaType: 'image/png',
      },
      {
        _id: 'att_late',
        fileId: 'file_late',
        storageId: 'blob_late',
        uploaderId: OWNER,
        sessionId: 'session_1',
        messageId: m3,
        filename: 'late.png',
        mediaType: 'image/png',
      },
    )

    const { sessionId } = await branch(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
      upToMessageId: m2 as Id<'messages'>,
    })

    const branched = tables.sessions.find((row) => row._id === sessionId)!
    expect(branched.title).toBe('Main chat (branch)')
    expect(branched.branchedFrom).toEqual({
      sessionId: 'session_1',
      messageId: m2,
    })
    expect(branched.firstMessagePreview).toBe('first')
    expect(branched.lastMessagePreview).toBe('second (v2)')
    expect(tables.plans.find((row) => row.sessionId === sessionId)?.content)
      .toBe('# Plan')
    expect(
      tables.sessionState.find((row) => row.sessionId === sessionId)?.environment,
    ).toEqual({ envKey: 'kept' })

    const copiedContents = tables.messageContents.filter(
      (row) => row.sessionId === sessionId,
    )
    const texts = copiedContents.flatMap((row) =>
      (row.parts as Array<{ type: string; text?: string }>)
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
    )
    expect(texts).toEqual(['first', 'mode v2', 'second (v2)'])

    const copiedAttachments = tables.attachments.filter(
      (row) => row.sessionId === sessionId,
    )
    expect(copiedAttachments).toHaveLength(1)
    expect(copiedAttachments[0].filename).toBe('early.png')
  })

  test('copySession allows hidden mid-turn branching when allowBusy is set without file locking', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, { title: 'Live chat' })
    const settledId = seedMessage(tables, { sessionId: 'session_1' }, [
      { type: 'text', text: 'settled turn' },
    ])
    seedMessage(
      tables,
      { sessionId: 'session_1', status: 'processing', role: 'assistant' },
      [{ type: 'text', text: 'in progress...' }],
    )
    tables.streams.push({
      _id: 'stream_1',
      sessionId: 'session_1',
      leaseExpiresAt: Date.now() + 60_000,
    })

    // Default branch rejects while busy
    await expect(
      branch(ctx as never, {
        sessionId: 'session_1' as Id<'sessions'>,
        upToMessageId: settledId as Id<'messages'>,
      }),
    ).rejects.toThrow('Session is busy')

    // Lightweight side-chat copy succeeds mid-turn without mutating the source
    const { sessionId } = await copySession(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
      upToMessageId: settledId as Id<'messages'>,
      title: 'Side chat',
      hidden: true,
      allowBusy: true,
      recordBranchOrigin: true,
    })

    const sideChat = tables.sessions.find((row) => row._id === sessionId)!
    expect(sideChat.title).toBe('Side chat')
    expect(sideChat.branchedFrom).toEqual({
      sessionId: 'session_1',
      messageId: settledId,
    })
    const membership = tables.userSessions.find(
      (row) => row.sessionId === sessionId && row.userId === OWNER,
    )!
    expect(membership.hidden).toBe(true)
    const copiedMessages = tables.messages.filter(
      (row) => row.sessionId === sessionId,
    )
    expect(copiedMessages).toHaveLength(1)
  })

  test('rejects invalid, hidden, command, foreign, or processing cutoff messages', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables)
    const hiddenId = seedMessage(
      tables,
      { sessionId: 'session_1', hidden: true, role: 'system', type: 'mode' },
      [{ type: 'text', text: 'note' }],
    )
    const commandId = seedMessage(
      tables,
      { sessionId: 'session_1', type: 'command', extra: { status: 'ran' } },
      [],
    )
    const processingId = seedMessage(
      tables,
      { sessionId: 'session_1', status: 'processing', role: 'assistant' },
      [{ type: 'text', text: 'streaming' }],
    )
    const foreignId = seedMessage(
      tables,
      { sessionId: 'other_session' },
      [{ type: 'text', text: 'elsewhere' }],
    )

    for (const upToMessageId of [hiddenId, commandId, processingId, foreignId]) {
      await expect(
        branch(ctx as never, {
          sessionId: 'session_1' as Id<'sessions'>,
          upToMessageId: upToMessageId as Id<'messages'>,
        }),
      ).rejects.toThrow()
    }
  })
})
