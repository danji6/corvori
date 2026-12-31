import '@/lib/chat/commands'
import { nextTabAfterBrowserClose, nextTabAfterSideChatClose, resolveRightSidebarTab } from '@/components/chat/right-sidebar-tabs'
import { sideChatTabId } from '@/components/chat/side-chats/side-chat-context'
import { commandRegistry } from '@/lib/chat/commands/registry'
import type { Id } from '@cv/convex/_generated/dataModel'
import { isSideChatMessagePart, SIDE_CHAT_MESSAGE_PART_TYPE, toSideChatMessageBlock } from '@cv/convex/lib/sideChatMessage'
import { branch, createSideChat, duplicate, listSideChats, promoteSideChat, remove } from '@cv/convex/model/session/sessions'
import { _getTitleContext } from '@cv/convex/model/session/title'
import { dispatchTasks } from '@cv/convex/model/stream/subagentTasks'
import { capabilitySource } from '@cv/convex/model/tool/capabilitySource'
import { resolveToolManifest } from '@cv/convex/model/tool/manifest'
import * as ToolNames from '@cv/core/tool-names'
import { describe, expect, test } from 'bun:test'
import { makeCtx, MEMBER, OWNER, seedMembership, seedMessage, seedSession, visibleMessages } from '~/tests/helpers/session-duplicate'

function seedUserAndAgent(tables: Record<string, Array<Record<string, unknown>>>) {
  tables.users.push({
    _id: OWNER,
    subject: 'subject_1',
    role: 'admin',
    name: 'Alice',
  })
  tables.agents.push({
    _id: 'agents_1',
    ownerId: OWNER,
    name: 'Helper',
    tools: [],
  })
  tables.sessionMembers.push({
    _id: 'sm_owner',
    sessionId: 'session_1',
    userId: OWNER,
    role: 'owner',
  })
  tables.sessionAgents.push({
    _id: 'sa_1',
    sessionId: 'session_1',
    agentId: 'agents_1',
    addedBy: OWNER,
  })
}

describe('side chats backend lifecycle', () => {
  test('creates a hidden side chat while parent is busy, skipping processing tail', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, { activeAgentId: 'agents_1', title: 'Main chat' })
    seedUserAndAgent(tables)

    const settledId = seedMessage(
      tables,
      { sessionId: 'session_1', role: 'user' },
      [{ type: 'text', text: 'Parent opening question' }],
    )
    seedMessage(
      tables,
      {
        sessionId: 'session_1',
        role: 'assistant',
        status: 'processing',
        sender: { type: 'agent', id: 'agents_1' },
      },
      [{ type: 'text', text: 'Still streaming…' }],
    )
    tables.streams.push({
      _id: 'stream_active',
      sessionId: 'session_1',
      agentId: 'agents_1',
      invokedBy: OWNER,
      state: { phase: 'streaming' },
    })

    const result = await createSideChat(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })

    expect(result.parentSessionId).toBe('session_1' as Id<'sessions'>)
    expect(tables.sessionFileOperations).toHaveLength(0)

    const sideChat = tables.sessions.find((s) => s._id === result.sessionId)!
    expect(sideChat.title).toBeUndefined()
    expect(sideChat.branchedFrom).toEqual({
      sessionId: 'session_1',
      messageId: settledId,
    })
    expect((sideChat.sideChat as { parentSessionId: string }).parentSessionId).toBe(
      'session_1',
    )
    expect((sideChat.sideChat as { branchPosition?: string }).branchPosition).toBeTypeOf(
      'string',
    )

    const membership = tables.userSessions.find(
      (m) => m.sessionId === result.sessionId && m.userId === OWNER,
    )!
    expect(membership.hidden).toBe(true)

    const copiedMessages = visibleMessages(tables, result.sessionId)
    expect(copiedMessages).toHaveLength(2)
    const boundaryNote = copiedMessages[1]!
    expect(boundaryNote.type).toBe('sideChat')
    expect(boundaryNote.role).toBe('system')
    expect(boundaryNote.hidden).toBe(true)
    expect(boundaryNote.extra).toEqual({ phase: 'started' })
    expect((sideChat.sideChat as { branchPosition?: string }).branchPosition).toBe(
      String(boundaryNote.position),
    )
    const noteContent = tables.messageContents.find((c) =>
      c.messageId === boundaryNote._id
    )!
    const noteText = (noteContent.parts as Array<{ text?: string }>)[0]?.text ?? ''
    expect(noteText).toContain('<system-note>')
    expect(noteText).toContain('side chat')
    expect(noteText).toContain('send_message')
  })

  test('createSideChat with /btw prompt sends message, reserves turn, and titles from side-chat prompt', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, { activeAgentId: 'agents_1', title: 'Main chat' })
    seedUserAndAgent(tables)

    seedMessage(
      tables,
      { sessionId: 'session_1', role: 'user' },
      [{ type: 'text', text: 'Original parent conversation topic' }],
    )

    const { sessionId } = await createSideChat(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
      prompt: 'How does auth refresh work?',
    })

    const sideMessages = visibleMessages(tables, sessionId)
    expect(sideMessages).toHaveLength(3)
    expect(sideMessages[1]!.type).toBe('sideChat')
    expect(sideMessages[2]!.role).toBe('user')
    expect(String(sideMessages[1]!.position) < String(sideMessages[2]!.position)).toBe(
      true,
    )

    const sideStreams = tables.streams.filter((s) => s.sessionId === sessionId)
    expect(sideStreams).toHaveLength(1)

    // Title context must read after sideChat.branchPosition, not the parent's first message.
    const titleCtx = await _getTitleContext(ctx as never, { sessionId })
    expect(titleCtx?.fallback).toBe('How does auth refresh work?')
  })

  test('normal branch and duplicate omit side-chat note while preserving frozen sessionCache and cacheId route', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, { activeAgentId: 'agents_1', title: 'Main chat' })
    seedUserAndAgent(tables)

    const m1 = seedMessage(
      tables,
      { sessionId: 'session_1', role: 'user' },
      [{ type: 'text', text: 'First turn' }],
    )
    seedMessage(
      tables,
      {
        sessionId: 'session_1',
        role: 'assistant',
        sender: { type: 'agent', id: 'agents_1' },
      },
      [{ type: 'text', text: 'Reply' }],
    )

    tables.promptEvaluations = [{
      _id: 'pe_1',
      sessionId: 'session_1',
      agentId: 'agents_1',
      invokedBy: OWNER,
      ownerId: OWNER,
      target: { kind: 'snapshot', cacheId: 'sc_1' },
      state: 'complete',
      startedAt: 100,
      finishedAt: 120,
    }]
    tables.promptEvaluationItems = [{
      _id: 'pei_1',
      evaluationId: 'pe_1',
      position: 0,
      item: {
        type: 'prompt',
        id: 'p1',
        name: 'Sys',
        role: 'system',
        content: 'Frozen prompt',
      },
    }]
    tables.sessionCache.push({
      _id: 'sc_1',
      sessionId: 'session_1',
      agentId: 'agents_1',
      promptEvaluationId: 'pe_1',
      tools: { contextId: 'ctx_frozen_1', names: ['shell'], definitions: [] },
      effectiveTools: { names: ['shell'], definitions: [] },
      capabilitySource: 'cap_src_1',
      capturedAt: 120,
    })
    tables.sessionState.push({
      _id: 'state_1',
      sessionId: 'session_1',
      stepCount: 2,
      cacheId: {
        agentId: 'agents_1',
        prefixDigest: 'digest_parent',
        switchedAgents: false,
      },
      updatedAt: 120,
    })

    const { sessionId: branchedId } = await branch(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
      upToMessageId: m1 as Id<'messages'>,
    })
    const { sessionId: dupId } = await duplicate(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    const { sessionId: sideId } = await createSideChat(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })

    // Normal branch and duplicate must NOT insert a side-chat system note.
    expect(
      visibleMessages(tables, branchedId).some((m) => m.type === 'sideChat'),
    ).toBe(false)
    expect(
      visibleMessages(tables, dupId).some((m) => m.type === 'sideChat'),
    ).toBe(false)
    expect(
      visibleMessages(tables, sideId).some((m) => m.type === 'sideChat'),
    ).toBe(true)

    // All three inherit the frozen sessionCache (same contextId, cloned promptEvaluation) and warm route.
    for (const targetId of [branchedId, dupId, sideId]) {
      const cache = tables.sessionCache.find((c) => c.sessionId === targetId)!
      expect(cache).toBeDefined()
      expect((cache.tools as { contextId?: string }).contextId).toBe('ctx_frozen_1')
      expect(cache.promptEvaluationId).toBeDefined()
      expect(cache.promptEvaluationId).not.toBe('pe_1')
      const clonedEval = tables.promptEvaluations.find(
        (e) => e._id === cache.promptEvaluationId,
      )!
      expect(clonedEval.sessionId).toBe(targetId)
      expect(clonedEval.state).toBe('complete')
      expect(
        tables.promptEvaluationItems.filter((i) => i.evaluationId === clonedEval._id),
      ).toHaveLength(1)

      const state = tables.sessionState.find((s) => s.sessionId === targetId)!
      expect((state.cacheId as { route?: string }).route).toBe('session_1')
    }

    // If a compaction summary happened after the branch cutoff, do not copy the post-compaction cache.
    seedMessage(
      tables,
      { sessionId: 'session_1', role: 'system', type: 'summary' },
      [{ type: 'text', text: 'Compacted summary' }],
    )
    const { sessionId: preCompactBranchId } = await branch(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
      upToMessageId: m1 as Id<'messages'>,
    })
    expect(
      tables.sessionCache.some((c) => c.sessionId === preCompactBranchId),
    ).toBe(false)
  })

  test('listSideChats, promoteSideChat, and parent cascade deletion', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, { activeAgentId: 'agents_1' })
    seedUserAndAgent(tables)
    seedMembership(tables, MEMBER)
    seedMessage(tables, { sessionId: 'session_1' }, [{ type: 'text', text: 'hi' }])

    const first = await createSideChat(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    const second = await createSideChat(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    // Branching a side chat from another side chat attaches to the same root parent.
    const nested = await createSideChat(ctx as never, {
      sessionId: first.sessionId,
    })
    expect(nested.parentSessionId).toBe('session_1' as Id<'sessions'>)

    // Non-owner cannot list side chats.
    const memberCtx = { ...ctx, userId: MEMBER }
    expect(
      await listSideChats(memberCtx as never, {
        sessionId: 'session_1' as Id<'sessions'>,
      }),
    )
      .toEqual([])

    const listed = await listSideChats(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    expect(listed.map((s) => s._id)).toHaveLength(3)
    expect(listed.every((s) => typeof s.branchPosition === 'string')).toBe(true)

    // Promote `first` → un-hides it, removes `sideChat`, appends promotion note, preserves `branchedFrom`.
    await promoteSideChat(ctx as never, { sessionId: first.sessionId })
    const promoted = tables.sessions.find((s) => s._id === first.sessionId)!
    expect(promoted.sideChat).toBeUndefined()
    expect(promoted.branchedFrom).toBeDefined()
    const promotedNotes = visibleMessages(tables, first.sessionId).filter(
      (m) => m.type === 'sideChat',
    )
    expect(promotedNotes.map((m) => m.extra)).toEqual([
      { phase: 'started' },
      { phase: 'promoted' },
    ])
    const promotedMembership = tables.userSessions.find(
      (m) => m.sessionId === first.sessionId && m.userId === OWNER,
    )!
    expect(promotedMembership.hidden).toBeUndefined()

    const afterPromote = await listSideChats(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    expect(afterPromote.map((s) => s._id)).not.toContain(first.sessionId)
    expect(afterPromote).toHaveLength(2)

    // Deleting the parent cascade-deletes unpromoted side chats but preserves promoted ones.
    await remove(ctx as never, { sessionId: 'session_1' as Id<'sessions'> })
    expect(tables.sessions.some((s) => s._id === second.sessionId)).toBe(false)
    expect(tables.sessions.some((s) => s._id === nested.sessionId)).toBe(false)
    expect(tables.sessions.some((s) => s._id === first.sessionId)).toBe(true)
  })
})

describe('side chat send_message to main chat', () => {
  test('enables send_message in side-chat manifest without sub-agent roster', () => {
    const manifest = resolveToolManifest({
      agent: { tools: [], shell: undefined },
      invoker: { role: 'user' },
      session: {
        workspace: undefined,
        parent: undefined,
        sideChat: { parentSessionId: 'session_1' as Id<'sessions'> },
        mode: 'normal',
      },
      resources: { settings: null, mcpServers: [] },
      spawnableAgents: [],
    })

    expect(manifest.names).toContain(ToolNames.SEND_MESSAGE_TOOL_NAME)
    expect(manifest.canMessageMain).toBe(true)
  })

  test('capabilitySource changes when sideChat status toggles', async () => {
    const base = {
      agent: { tools: ['shell'], disabledSkillIds: [] },
      invoker: { role: 'admin' },
      memoryReady: false,
      session: { parent: undefined, sideChat: undefined, mode: 'normal' },
      settings: null,
      spawnableAgents: [],
      toolkitContext: [],
      mcpServers: [],
      toolkitSkillRevision: undefined,
    }
    const mainSource = await capabilitySource(base as never)
    const sideSource = await capabilitySource({
      ...base,
      session: {
        ...base.session,
        sideChat: { parentSessionId: 'session_1' as Id<'sessions'> },
      },
    } as never)
    expect(sideSource).not.toBe(mainSource)
  })

  test('delivers sidechat-message part to main chat and wakes its idle agent', async () => {
    const { ctx, tables } = makeCtx()
    seedSession(tables, { activeAgentId: 'agents_1', title: 'Main chat' })
    seedUserAndAgent(tables)
    seedMessage(tables, { sessionId: 'session_1' }, [{ type: 'text', text: 'hello' }])

    const { sessionId: sideId } = await createSideChat(ctx as never, {
      sessionId: 'session_1' as Id<'sessions'>,
    })
    const sideSession = tables.sessions.find((s) => s._id === sideId)!
    sideSession.title = 'Auth check'

    const pendingPart = {
      type: ToolNames.SEND_MESSAGE_TOOL_PART_TYPE,
      toolCallId: 'call_1',
      state: 'input-available',
      input: { message: 'Found the race condition in refreshToken().' },
    }
    const stream = {
      _id: 'stream_side' as Id<'streams'>,
      sessionId: sideId,
      agentId: 'agents_1' as Id<'agents'>,
      invokedBy: OWNER as Id<'users'>,
    }

    const settled = await dispatchTasks(
      ctx as never,
      stream as never,
      sideSession as never,
      [pendingPart],
      [pendingPart],
    )

    expect((settled[0] as { state: string; output: string }).state).toBe(
      'output-available',
    )
    expect((settled[0] as { output: string }).output).toContain(
      'Message sent to the main chat',
    )

    const mainMessages = visibleMessages(tables, 'session_1')
    expect(mainMessages).toHaveLength(2)
    const delivered = mainMessages[1]!
    const content = tables.messageContents.find((c) => c.messageId === delivered._id)!
    const part = (content.parts as unknown[])[0]
    expect(isSideChatMessagePart(part)).toBe(true)
    if (isSideChatMessagePart(part)) {
      expect(part.type).toBe(SIDE_CHAT_MESSAGE_PART_TYPE)
      expect(part.sessionId).toBe(sideId)
      expect(part.title).toBe('Auth check')
      expect(toSideChatMessageBlock(part)).toContain(
        '[Message from side chat "Auth check" (Helper)]',
      )
    }

    // Idle main chat should have a reserved invoke turn.
    const mainStreams = tables.streams.filter((s) => s.sessionId === 'session_1')
    expect(mainStreams).toHaveLength(1)
  })
})

describe('side chat command and right-sidebar tab state', () => {
  test('/btw command is registered with alias and session requirement', () => {
    const cmd = commandRegistry.get('btw', {
      hasActiveSession: true,
      hasActiveAgent: false,
    })
    expect(cmd?.name).toBe('btw')
    expect(cmd?.takesArgument).toBe(true)
    expect(commandRegistry.get('side', {
      hasActiveSession: true,
      hasActiveAgent: false,
    })?.name).toBe('btw')
    expect(commandRegistry.get('btw', {
      hasActiveSession: false,
      hasActiveAgent: true,
    })).toBeUndefined()
  })

  test('resolves unified tabs across Session, Side Chats, Browser tabs, and New Tab', () => {
    const browserTabs = [
      { id: 'b1', url: 'https://example.com', title: 'Example' },
      { id: 'b2', url: 'https://docs.example.com', title: 'Docs' },
    ]
    const sideChatIds = ['sc1', 'sc2']

    const fileIds = ['file:1']
    expect(resolveRightSidebarTab({
      connected: false,
      serverSelected: undefined,
      browserTabs: [],
      sideChatIds: [],
      fileIds,
      intent: { target: 'file:1' },
      canOpenNewTab: true,
    })).toBe('file:1')
    expect(nextTabAfterSideChatClose(['sc1'], [], 'sc1', true, fileIds)).toBe('file:1')
    expect(nextTabAfterBrowserClose([browserTabs[0]!], [], 'b1', true, fileIds)).toBe(
      'file:1',
    )

    // Explicit side chat selection stays active even when browser is connected.
    expect(
      resolveRightSidebarTab({
        connected: true,
        serverSelected: undefined,
        browserTabs,
        sideChatIds,
        intent: { base: undefined, target: sideChatTabId('sc1') },
        canOpenNewTab: true,
      }),
    ).toBe(sideChatTabId('sc1'))

    // Server-driven browser open overrides a prior side-chat intent.
    expect(
      resolveRightSidebarTab({
        connected: true,
        serverSelected: 'b2',
        browserTabs,
        sideChatIds,
        intent: { base: undefined, target: sideChatTabId('sc1') },
        canOpenNewTab: true,
      }),
    ).toBe('b2')

    // Closing a side chat picks left neighbor, then browser tab, then new tab.
    expect(nextTabAfterSideChatClose(sideChatIds, browserTabs, 'sc2', true))
      .toBe(sideChatTabId('sc1'))
    expect(nextTabAfterSideChatClose(['sc1'], browserTabs, 'sc1', true))
      .toBe('b1')
    expect(nextTabAfterSideChatClose(['sc1'], [], 'sc1', true))
      .toBe('new')

    // Closing last browser tab falls back to open side chat if present.
    expect(nextTabAfterBrowserClose([browserTabs[0]!], sideChatIds, 'b1', true))
      .toBe(sideChatTabId('sc2'))
  })
})
