/// <reference types="bun-types" />
import { internal } from '@cv/convex/_generated/api'
import { acceptYield, cancelYield, expireYield, pauseYield } from '@cv/convex/model/chat/yieldTurn'
import { resolvePart } from '@cv/convex/model/stream/historyContent'
import { _finalizeStopped } from '@cv/convex/model/stream/lifecycle'
import { buildProviderPrefix } from '@cv/convex/model/stream/operations'
import { wakeSleep } from '@cv/convex/model/stream/sleep'
import { stopExecution } from '@cv/convex/model/stream/stop'
import { _suspendStep } from '@cv/convex/model/stream/subagents'
import { requestMentionYield } from '@cv/convex/model/stream/yieldRequest'
import { describe, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { fakeCtx, type Row } from '~/tests/helpers/stream-lifecycle'

const AGENTS = [
  { _id: 'agent_bob', name: 'Bob' },
  { _id: 'agent_alice', name: 'Alice' },
  { _id: 'agent_carol', name: 'Carol' },
]

const MENTION_YIELD_ID = 'mention:content_1'

const pendingMentionPart = (targetAgentId = 'agent_alice', targetName = 'Alice') => ({
  type: 'mention-yield',
  yieldId: MENTION_YIELD_ID,
  targetAgentId,
  targetName,
  state: 'pending',
})

const sleepPart = (wakeAt: number, toolCallId = 'sleep_1') => ({
  type: 'tool-sleep',
  state: 'input-available',
  toolCallId,
  input: { seconds: 1 },
  sleepUntil: wakeAt,
})

type Fixture = {
  phase: 'streaming' | 'awaiting_input' | 'stopping'
  /** Scheduled acceptance time; omit for a paused request. */
  fireAt?: number
  linked?: string[]
  changeSet?: Row
  yieldConfirmMs?: number
  parts?: unknown[]
}

/** A session where Bob's turn holds a mention handoff. */
function fixture({
  phase,
  fireAt,
  linked,
  changeSet,
  yieldConfirmMs,
  parts,
}: Fixture) {
  const parked = phase === 'awaiting_input'
  const stream: Row = {
    _id: 'stream_1',
    _creationTime: 1,
    sessionId: 'session_1',
    agentId: 'agent_bob',
    invokedBy: 'user_1',
    command: { kind: 'invoke' },
    attempt: 0,
    generation: 1,
    leaseExpiresAt: Date.now() + 60_000,
    state: {
      phase,
      processingMessageId: 'message_1',
      processingContentId: 'content_1',
      ...(parked && {
        yield: {
          toolCallId: MENTION_YIELD_ID,
          targetAgentId: 'agent_alice',
          source: 'mention',
          ...(fireAt && { fireAt, jobId: 'job_countdown' }),
        },
      }),
    },
  }
  const session: Row = {
    _id: 'session_1',
    ownerId: 'user_1',
    activeAgentId: 'agent_bob',
    tailSegmentId: 'seg_1',
    segments: [{ segmentId: 'seg_1' }],
    ...(yieldConfirmMs !== undefined && { settings: { yieldConfirmMs } }),
  }
  const content: Row = {
    _id: 'content_1',
    version: 1,
    segmentIndex: 0,
    parts: parts ?? [
      { type: 'text', text: 'Over to @Alice now.' },
      ...(phase !== 'streaming' ? [pendingMentionPart()] : []),
    ],
  }
  const base = fakeCtx({
    docs: [
      stream,
      session,
      {
        _id: 'message_1',
        _creationTime: 2,
        segmentId: 'seg_1',
        position: '000000000000002!message_1!2',
        selectedVersion: 1,
      },
      { _id: 'user_1', role: 'user' },
      ...AGENTS,
      ...(changeSet ? [changeSet] : []),
    ],
    contents: [content],
    settings: { _id: 'settings_1', displayName: 'Ada' },
  })

  const links = (linked ?? AGENTS.map((agent) => agent._id)).map((agentId) => ({
    _id: `link_${agentId}`,
    sessionId: 'session_1',
    agentId,
  }))
  const cancelled: string[] = []
  const ctx = withSessionTables(base, { stream, links, cancelled, changeSet })
  return { ...base, ctx, stream, session, content, cancelled }
}

type SessionTables = {
  stream: Row
  links: Row[]
  cancelled: string[]
  changeSet?: Row
}

/** Adds the membership, link and stream lookups the shared fake leaves empty. */
function withSessionTables(
  base: ReturnType<typeof fakeCtx>,
  { stream, links, cancelled, changeSet }: SessionTables,
) {
  const inner = base.ctx as unknown as {
    db: { query: (table: string) => Record<string, unknown> }
    scheduler: Record<string, unknown>
  }
  const query = inner.db.query
  const tables: Record<string, Record<string, () => Promise<unknown>>> = {
    sessionAgents: {
      collect: async () => links,
      unique: async () => links[0] ?? null,
    },
    userSessions: {
      unique: async () => ({ _id: 'membership_1', role: 'member' }),
    },
    streams: {
      first: async () => (base.deletes.includes(stream._id) ? null : stream),
    },
    changeSets: {
      first: async () => changeSet ?? null,
    },
  }

  inner.db.query = (table: string) => {
    const chain = query(table)
    return tables[table]
      ? { ...chain, withIndex: () => ({ ...chain, ...tables[table] }) }
      : chain
  }
  inner.scheduler.runAt = async (...args: unknown[]) => {
    base.scheduled.push({ args })
    return `job_${base.scheduled.length}`
  }
  inner.scheduler.cancel = async (jobId: string) => {
    cancelled.push(jobId)
  }
  return Object.assign(inner, { userId: 'user_2' }) as never
}

const args = { sessionId: 'session_1' as never, toolCallId: MENTION_YIELD_ID }

const nextTurns = (inserts: ReturnType<typeof fakeCtx>['inserts']) =>
  inserts.filter(({ table }) => table === 'streams').map((row) => row.fields)

describe('mention-driven handoff', () => {
  test('parks on the first mentioned linked agent and schedules acceptance', async () => {
    const { ctx, stream, content, scheduled } = fixture({
      phase: 'streaming',
      parts: [{ type: 'text', text: 'Over to @Alice and maybe @Carol later.' }],
    })

    const parked = await requestMentionYield(ctx, stream as never)

    expect(parked).toBe(true)
    expect(stream.state).toMatchObject({
      phase: 'awaiting_input',
      yield: {
        toolCallId: MENTION_YIELD_ID,
        targetAgentId: 'agent_alice',
        source: 'mention',
      },
    })
    expect(content.mentions).toEqual([
      { kind: 'agent', id: 'agent_alice', name: 'Alice', triggersTurn: true },
      { kind: 'agent', id: 'agent_carol', name: 'Carol' },
    ])
    expect((content.parts as unknown[]).at(-1)).toEqual({
      type: 'mention-yield',
      yieldId: MENTION_YIELD_ID,
      targetAgentId: 'agent_alice',
      targetName: 'Alice',
      state: 'pending',
    })
    expect(scheduled).toHaveLength(1)
  })

  test('hands off immediately without parking when delay is 0', async () => {
    const { ctx, stream, session, content, deletes, inserts, scheduled } = fixture({
      phase: 'streaming',
      yieldConfirmMs: 0,
    })

    const handled = await requestMentionYield(ctx, stream as never)

    expect(handled).toBe(true)
    expect((stream.state as Row).phase).toBe('streaming')
    expect((content.parts as unknown[]).at(-1)).toEqual({
      type: 'mention-yield',
      yieldId: MENTION_YIELD_ID,
      targetAgentId: 'agent_alice',
      targetName: 'Alice',
      state: 'accepted',
      agent: 'Alice',
    })
    expect(session.activeAgentId).toBe('agent_alice')
    expect(deletes).toContain('stream_1')
    expect(nextTurns(inserts)).toEqual([
      expect.objectContaining({ agentId: 'agent_alice', invokedBy: 'user_1' }),
    ])
    expect(
      scheduled.some(({ args }) =>
        getFunctionName(args[1] as never) === 'chat:_expireYield'
      ),
    ).toBe(false)
  })

  test('ignores mentions of self or unlinked agents', async () => {
    const { ctx, stream, scheduled } = fixture({
      phase: 'streaming',
      parts: [{ type: 'text', text: 'Checking with @Bob and @Dave.' }],
    })

    const handled = await requestMentionYield(ctx, stream as never)

    expect(handled).toBe(false)
    expect((stream.state as Row).phase).toBe('streaming')
    expect(scheduled).toHaveLength(0)
  })

  test('the countdown hands the turn to the requested agent', async () => {
    const { ctx, session, content, deletes, inserts, cancelled } = fixture({
      phase: 'awaiting_input',
      fireAt: Date.now(),
    })

    await expireYield(ctx, {
      streamId: 'stream_1' as never,
      toolCallId: MENTION_YIELD_ID,
    })

    expect((content.parts as unknown[]).at(-1)).toMatchObject({
      type: 'mention-yield',
      state: 'accepted',
      agent: 'Alice',
    })
    expect(session.activeAgentId).toBe('agent_alice')
    expect(deletes).toContain('stream_1')
    expect(nextTurns(inserts)).toEqual([
      expect.objectContaining({ agentId: 'agent_alice', invokedBy: 'user_1' }),
    ])
    // The running countdown must not cancel itself and its scheduled work
    expect(cancelled).toEqual([])
  })

  test('a member can stop the countdown and pick another agent', async () => {
    const { ctx, stream, session, content, inserts, cancelled } = fixture({
      phase: 'awaiting_input',
      fireAt: Date.now() + 5000,
    })

    await pauseYield(ctx, args)
    expect(cancelled).toEqual(['job_countdown'])
    expect((stream.state as Row).yield).toEqual({
      toolCallId: MENTION_YIELD_ID,
      targetAgentId: 'agent_alice',
      source: 'mention',
    })

    // A countdown that already fired finds the request paused
    await expireYield(ctx, {
      streamId: 'stream_1' as never,
      toolCallId: MENTION_YIELD_ID,
    })
    expect(session.activeAgentId).toBe('agent_bob')

    await acceptYield(ctx, { ...args, agentId: 'agent_carol' as never })
    expect((content.parts as unknown[]).at(-1)).toMatchObject({
      type: 'mention-yield',
      state: 'accepted',
      agent: 'Carol',
    })
    expect(session.activeAgentId).toBe('agent_carol')
    expect(nextTurns(inserts)).toEqual([
      expect.objectContaining({ agentId: 'agent_carol', invokedBy: 'user_2' }),
    ])
  })

  test('a member can confirm the requested agent before the countdown ends', async () => {
    const { ctx, session, content, inserts, cancelled } = fixture({
      phase: 'awaiting_input',
      fireAt: Date.now() + 5000,
    })

    await acceptYield(ctx, args)
    await expireYield(ctx, {
      streamId: 'stream_1' as never,
      toolCallId: MENTION_YIELD_ID,
    })

    expect(cancelled).toEqual(['job_countdown'])
    expect((content.parts as unknown[]).at(-1)).toMatchObject({
      type: 'mention-yield',
      state: 'accepted',
      agent: 'Alice',
    })
    expect(session.activeAgentId).toBe('agent_alice')
    expect(nextTurns(inserts)).toEqual([
      expect.objectContaining({ agentId: 'agent_alice', invokedBy: 'user_2' }),
    ])
  })

  test('rejects picking an agent that is not linked', async () => {
    const { ctx, session } = fixture({
      phase: 'awaiting_input',
      fireAt: Date.now() + 5000,
      linked: ['agent_bob', 'agent_alice'],
    })

    await expect(
      acceptYield(ctx, { ...args, agentId: 'agent_carol' as never }),
    ).rejects.toThrow('Agent is not available')
    expect(session.activeAgentId).toBe('agent_bob')
  })

  test('cancelling ends the turn without switching agents and clears mention trigger', async () => {
    const changeSet = { _id: 'changes_1', phase: 'capturing', fileCount: 0 }
    const { ctx, stream, session, content, deletes, inserts, cancelled, scheduled } =
      fixture({
        phase: 'streaming',
        changeSet,
      })
    await requestMentionYield(ctx, stream as never)
    const yieldArgs = {
      sessionId: 'session_1' as never,
      toolCallId: MENTION_YIELD_ID,
    }
    await cancelYield(ctx, yieldArgs)

    expect((content.parts as unknown[]).at(-1)).toMatchObject({
      type: 'mention-yield',
      state: 'declined',
      reason: 'Ada cancelled this request.',
    })
    expect(content.mentions).toEqual([
      { kind: 'agent', id: 'agent_alice', name: 'Alice' },
    ])
    expect(cancelled).toEqual(['job_1'])
    expect(session.activeAgentId).toBe('agent_bob')
    expect(deletes).toContain('stream_1')
    expect(nextTurns(inserts)).toEqual([])
    expect(changeSet).toMatchObject({ finished: true })
    expect(scheduled).toContainEqual({
      args: [
        0,
        internal.actions.workspaces._finishChanges,
        { changeSetId: changeSet._id },
      ],
    })

    await expect(cancelYield(ctx, yieldArgs)).rejects.toThrow(
      'No yield request is pending',
    )
  })

  test('declines and finishes the turn when the requested agent left before the countdown ended', async () => {
    const { ctx, session, content, deletes } = fixture({
      phase: 'awaiting_input',
      fireAt: Date.now(),
      linked: ['agent_bob'],
    })

    await expireYield(ctx, {
      streamId: 'stream_1' as never,
      toolCallId: MENTION_YIELD_ID,
    })

    expect((content.parts as unknown[]).at(-1)).toMatchObject({
      type: 'mention-yield',
      state: 'declined',
      reason: 'The requested agent is no longer available.',
    })
    expect(session.activeAgentId).toBe('agent_bob')
    expect(deletes).toContain('stream_1')
  })

  test('stopping the turn settles the pending handoff as declined', async () => {
    const { ctx, patches } = fixture({ phase: 'stopping' })

    await _finalizeStopped(ctx, { streamId: 'stream_1' as never })

    const sealed = patches.find(
      ({ id, patch }) => id === 'content_1' && Array.isArray(patch.parts),
    )
    expect((sealed?.patch.parts as unknown[]).at(-1)).toMatchObject({
      type: 'mention-yield',
      state: 'declined',
    })
  })

  test('omits mention-yield parts from provider history', async () => {
    const resolved = await resolvePart(
      {} as never,
      {
        type: 'mention-yield',
        yieldId: MENTION_YIELD_ID,
        targetAgentId: 'agent_alice',
        targetName: 'Alice',
        state: 'accepted',
        agent: 'Alice',
      },
      'assistant',
      {} as never,
    )
    expect(resolved).toBeUndefined()
  })

  test('stopping a timed wait cancels the wake-up and rejects stale jobs', async () => {
    const { ctx, stream, content, cancelled, scheduled } = fixture({
      phase: 'streaming',
    })
    const execution = { streamId: 'stream_1' as never, generation: 1 }
    content.parts = [sleepPart(Date.now() + 60_000)]
    expect(await _suspendStep(ctx, execution)).toBe('suspended')
    expect(stream.state).toMatchObject({ phase: 'awaiting_sleep' })

    await stopExecution(ctx, stream as never)
    expect(cancelled).toEqual(['job_1'])
    expect(stream.sleepWake).toBeUndefined()
    await wakeSleep(ctx, execution)
    expect(stream.state).toMatchObject({ phase: 'stopping' })
    expect(getFunctionName(scheduled.at(-1)!.args[1] as never))
      .toBe('streams:_finalizeStopped')
  })

  test('adds the multi-agent @mention guidance note only when multiple agents are linked', async () => {
    const build = (agentCount: number, parent?: { sessionId: string }) =>
      buildProviderPrefix(
        {} as never,
        {
          agentCount,
          agent: { _id: 'agent_bob', tools: [] },
          session: { _id: 'session_1', ...(parent && { parent }) },
          stream: {
            _id: 'stream_1',
            sessionId: 'session_1',
            generation: 1,
            command: { kind: 'invoke' },
            state: { processingMessageId: 'message_1' },
          },
          settings: null,
        } as never,
        [
          {
            id: 'p1',
            name: 'System',
            role: 'system',
            content: 'Be helpful.',
            enabled: true,
            visible: true,
          },
        ],
        {
          manifest: { version: 1, names: [] },
          toolNames: [],
          replay: { wireDefinitions: [] },
          historyRows: [],
        },
      )

    const solo = await build(1)
    expect(solo.systemPrompt).toBe('Be helpful.')

    const multi = await build(2)
    expect(multi.systemPrompt).toContain('Be helpful.')
    expect(multi.systemPrompt).toContain('@Name')

    const subagent = await build(2, { sessionId: 'parent_1' })
    expect(subagent.systemPrompt).toBe('Be helpful.')
  })
})
