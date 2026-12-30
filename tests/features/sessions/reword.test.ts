import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { editMessagePart } from '@cv/convex/model/chat/mutations'
import { estimateTokens } from '@cv/convex/model/context'
import { create, list, remove } from '@cv/convex/model/prompts'
import { reword } from '@cv/convex/model/reword/generate'
import { readReword, readRewordHistory } from '@cv/convex/model/reword/reads'
import type { RewordArgs } from '@cv/convex/validators/reword'
import { messagePosition } from '@cv/core/message-position'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import { COLD_REWORD_CONTEXT, DEFAULT_REWORD_CONTEXT } from '@cv/core/reword'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { startTitleProvider } from '~/tests/helpers/title-provider'

const sessionId = 'session' as Id<'sessions'>
const segmentId = 'seg_1' as Id<'messageSegments'>
const messageId = 'rewrite-target' as Id<'messages'>
const selection = 'Keep the gate closed.'
const targetText = `The wind was rising. ${selection} The key was missing.`
const args: RewordArgs = {
  sessionId,
  messageId,
  version: 1,
  part: { segmentIndex: 0, partIndex: 0 },
  selection,
  prompt: 'Improve clarity.',
  modelId: 'title-model',
  context: { before: 0, after: 0 },
}

function fixture(baseURL?: string) {
  const { ctx, rows } = skillsDatabase({
    by_sessionId_status_contextEligible: ['_creationTime'],
    by_sessionId_type_status: ['_creationTime'],
    by_messageId_version_segment: ['messageId', 'version', 'segmentIndex'],
    by_ownerId_scope_order: ['order'],
    by_agentId_order: ['order'],
    by_sessionId_agentId: ['sessionId', 'agentId'],
    by_sessionId: ['sessionId'],
    by_ownerId: ['ownerId'],
    by_evaluationId_order: ['order'],
    by_definitionRef: ['definitionRef'],
  })
  rows('sessions').push({
    _id: sessionId,
    ownerId: 'owner',
    activeAgentId: 'agent',
    model: { id: args.modelId },
    tailSegmentId: segmentId,
    segments: [{ segmentId }],
  })
  rows('messageSegments').push({ _id: segmentId, originSessionId: sessionId })
  rows('sessionSegments').push({
    _id: 'ss_1',
    sessionId,
    segmentId,
    order: 0,
  })
  rows('agents').push(
    { _id: 'agent', ownerId: 'owner', name: 'Assistant' },
    { _id: 'editor-agent', ownerId: 'owner', name: 'Copy Editor' },
    { _id: 'foreign-agent', ownerId: 'guest', name: 'Foreign' },
  )
  rows('users').push(
    { _id: 'owner', subject: 'owner', role: 'admin' },
    { _id: 'guest', subject: 'guest', role: 'user' },
  )
  rows('userSessions').push({
    _id: 'membership',
    sessionId: 'session',
    userId: 'owner',
    role: 'owner',
  })
  rows('modelProviders').push({
    _id: 'provider',
    ownerId: 'owner',
    key: OPENAI_COMPATIBLE_PROVIDER_KEY,
    enabled: true,
    baseURL,
    models: [{ id: args.modelId, contextWindow: 16_384, outputTokens: 512 }],
  })
  rows('credentials').push({
    _id: 'credential',
    ownerId: 'owner',
    scope: 'provider',
    ref: 'provider',
    apiKey: 'fixture',
  })

  function message(
    id: string,
    time: number,
    text: string,
    extra: Record<string, unknown> = {},
  ) {
    rows('messages').push({
      _id: id,
      _creationTime: time,
      segmentId,
      position: messagePosition({ _id: id, _creationTime: time }),
      role: 'assistant',
      sender: { type: 'agent', id: 'agent' },
      status: 'done',
      selectedVersion: 1,
      contextEligible: true,
      ...extra,
    })
    rows('messageContents').push({
      _id: `part-${id}`,
      segmentId,
      messageId: id,
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text }],
    })
  }
  message('before-reset', 1, 'Excluded by reset')
  message('reset', 2, '', { type: 'contextReset', role: 'system' })
  message('summarized', 3, 'Excluded by summary')
  message('summary', 4, 'Summary text', {
    type: 'summary',
    summaryBoundaryCreationTime: 3,
    summaryBoundaryPosition: messagePosition({
      _id: 'summarized',
      _creationTime: 3,
    }),
  })
  message(
    'recent',
    5,
    'Distant earlier text ' + 'previous '.repeat(2050) + 'Eligible recent text',
  )
  message(messageId, 6, targetText)
  rows('messageContents').push(
    {
      _id: 'second-segment',
      messageId,
      version: 1,
      segmentIndex: 1,
      parts: [{ type: 'text', text: 'A separate segment.' }],
    },
    {
      _id: 'old-version',
      messageId,
      version: 0,
      segmentIndex: 0,
      parts: [{ type: 'text', text: 'Excluded stale version' }],
    },
  )
  message('hidden-later', 7, 'Excluded ineligible text', {
    contextEligible: false,
  })
  message(
    'next',
    8,
    'Nearest later text ' + 'future '.repeat(2050) + 'Distant later text',
  )
  message('later-summary', 9, 'Excluded later summary', { type: 'summary' })
  message('later', 10, 'A later reply')
  message('later-reset', 11, '', { type: 'contextReset', role: 'system' })
  message('after-reset', 12, 'Excluded by later reset')

  const action = {
    auth: { getUserIdentity: async () => ({ subject: 'owner' }) },
    runQuery: async (ref: Parameters<typeof getFunctionName>[0], input: never) => {
      if (getFunctionName(ref) === 'chat:_readReword') return readReword(ctx, input)
      if (getFunctionName(ref) === 'chat:_readRewordHistory') {
        return readRewordHistory(ctx, input)
      }
      throw new Error(`Unexpected query ${getFunctionName(ref)}`)
    },
  } as unknown as ActionCtx
  return { ctx, rows, action }
}

test('reword always includes the full message, supports 1k stop, and ends with a user message', async () => {
  const { server, requests } = startTitleProvider()
  try {
    const { action } = fixture(server.url.href)
    const result = await reword(action, args)
    expect(result).toBe('Un fine settimana romano')

    const lastMsg = (index: number) => requests[index].messages.at(-1)!
    const sent = (index: number) => lastMsg(index).content

    // Trailing message is always role: user (never trailing system prompt).
    expect(lastMsg(0).role).toBe('user')
    expect(sent(0)).toContain(args.selection)
    expect(sent(0)).toContain(targetText)
    expect(sent(0)).toContain('A separate segment.')
    expect(sent(0)).not.toContain('Eligible recent text')
    expect(sent(0)).not.toContain('Nearest later text')

    // 1k snap point bounds both directions cleanly.
    await reword(action, { ...args, context: COLD_REWORD_CONTEXT })
    const earlier1k = sent(1)
      .split('Earlier messages for reference:\n')[1]
      .split('\n\nFull message for reference:\n')[0]
    const later1k = sent(1).split('Later messages for reference:\n')[1]
    expect(earlier1k).toContain('Eligible recent text')
    expect(earlier1k).not.toContain('Distant earlier text')
    expect(later1k).toContain('Nearest later text')
    expect(later1k).not.toContain('Distant later text')
    expect(await estimateTokens(earlier1k)).toBeLessThanOrEqual(1024)
    expect(await estimateTokens(later1k)).toBeLessThanOrEqual(1024)

    // Older clients still send a single value for earlier messages.
    await reword(action, { ...args, context: 2048 })
    const recent = sent(2)
      .split('Earlier messages for reference:\n')[1]
      .split('\n\nFull message for reference:\n')[0]
    expect(recent).toContain('Eligible recent text')
    expect(recent).not.toContain('Summary text')
    expect(recent).not.toContain('Distant earlier text')
    expect(await estimateTokens(recent)).toBeLessThanOrEqual(2048)

    await reword(action, {
      ...args,
      context: { before: 0, after: 2048 },
    })
    const later = sent(3).split('Later messages for reference:\n')[1]
    expect(later).toContain('Nearest later text')
    expect(later).not.toContain('Distant later text')
    expect(await estimateTokens(later)).toBeLessThanOrEqual(2048)
    expect(sent(3)).not.toContain('Eligible recent text')
    expect(sent(3)).not.toContain('Excluded')

    const both = {
      ...args,
      context: { before: 'full', after: 'full' },
    } as const
    await reword(action, both)
    const combined = sent(4)
    const sections = [
      'Summary text',
      'Eligible recent text',
      targetText,
      'Nearest later text',
      'A later reply',
    ]
    const positions = sections.map((text) => combined.indexOf(text))
    expect(positions[0]).toBeGreaterThanOrEqual(0)
    expect(
      positions.every((position, index) => !index || position > positions[index - 1]),
    ).toBe(true)
    expect(combined).not.toContain('Excluded')

    const smallWindow = fixture(server.url.href)
    smallWindow.rows('modelProviders')[0].models = [{
      id: args.modelId,
      contextWindow: 4096,
      outputTokens: 512,
    }]
    expect(await reword(smallWindow.action, both)).toBe(result)
    const limited = sent(5)
    expect(limited).toContain(targetText)
    expect(limited).toContain('Eligible recent text')
    expect(limited).toContain('Nearest later text')
    expect(limited).not.toContain('Distant earlier text')
    expect(limited).not.toContain('Distant later text')
    const input = requests[5].messages.map(({ content }) => content).join('\n')
    expect(await estimateTokens(input)).toBeLessThanOrEqual(4096 - 512)
  } finally {
    server.stop(true)
  }
})

test('reword preserves the frozen session prefix when before is full and sessionCache is warm', async () => {
  const { server, requests } = startTitleProvider()
  try {
    const { action, rows } = fixture(server.url.href)
    // Trim the giant earlier filler message so the warm prefix fits cleanly.
    const recentRow = rows('messageContents').find(({ _id }) => _id === 'part-recent')!
    recentRow.parts = [{ type: 'text', text: 'Earlier turn text' }]

    rows('promptEvaluations').push({
      _id: 'eval-1',
      state: 'complete',
    })
    rows('promptEvaluationItems').push(
      {
        _id: 'eval-item-1',
        evaluationId: 'eval-1',
        order: 0,
        item: {
          id: 'sys',
          name: 'System',
          role: 'system',
          content: 'Frozen session system prompt.',
          enabled: true,
          visible: false,
        },
      },
      {
        _id: 'eval-item-2',
        evaluationId: 'eval-1',
        order: 1,
        item: { type: 'message-history' },
      },
    )
    rows('sessionCache').push({
      _id: 'cache-1',
      sessionId: 'session',
      agentId: 'agent',
      filesystemAccess: true,
      promptEvaluationId: 'eval-1',
      tools: {
        contextId: 'ctx-1',
        names: [],
        definitions: [],
      },
    })

    const result = await reword(action, {
      ...args,
      context: DEFAULT_REWORD_CONTEXT,
    })
    expect(result).toBe('Un fine settimana romano')

    const sentMessages = requests[0].messages
    // Leading system prompt stays byte-identical to the frozen session prompt.
    expect(sentMessages[0]).toEqual({
      role: 'system',
      content: 'Frozen session system prompt.',
    })
    // Native history messages precede the appended reword operation instructions.
    const assistantTexts = sentMessages
      .filter((message) => message.role === 'assistant')
      .map((message) => message.content)
      .join('\n')
    expect(assistantTexts).toContain('Earlier turn text')
    expect(assistantTexts).toContain(targetText)
    // Appended operation messages use the default system prompt + user sentinel before the user payload.
    expect(sentMessages.at(-3)?.role).toBe('system')
    expect(sentMessages.at(-3)?.content).toContain('rewrite only the selected text')
    expect(sentMessages.at(-2)?.role).toBe('user')
    expect(sentMessages.at(-2)?.content).toContain('Rewrite the selected text')
    expect(sentMessages.at(-1)?.role).toBe('user')
    expect(sentMessages.at(-1)?.content).toContain(selection)
  } finally {
    server.stop(true)
  }
})

test('reword supports picking an alternate owned agent, draftText, and denies unauthorized agents', async () => {
  const { server, requests } = startTitleProvider()
  try {
    const { action, ctx, rows } = fixture(server.url.href)
    rows('prompts').push({
      _id: 'editor-prompt',
      ownerId: 'owner',
      agentId: 'editor-agent',
      scope: 'own',
      order: 0,
      item: {
        id: 'p1',
        name: 'Editor',
        role: 'system',
        content: 'You are a terse copy editor.',
        enabled: true,
        visible: false,
      },
    })

    await reword(action, {
      ...args,
      agentId: 'editor-agent' as Id<'agents'>,
      draftText: 'Live edited draft. Keep the gate closed. Unsaved ending.',
      context: { before: 0, after: 0 },
    })

    const sentMessages = requests[0].messages
    expect(sentMessages[0]).toEqual({
      role: 'system',
      content: 'You are a terse copy editor.',
    })
    expect(sentMessages.at(-1)?.content).toContain('Live edited draft.')
    expect(sentMessages.at(-1)?.content).not.toContain('The key was missing.')

    await expect(
      readReword(ctx, {
        ...args,
        agentId: 'foreign-agent' as Id<'agents'>,
        context: DEFAULT_REWORD_CONTEXT,
        subject: 'owner',
      }),
    ).rejects.toMatchObject({ data: { code: 403 } })
  } finally {
    server.stop(true)
  }
})

test('reword uses owner rewordOperation prompts, agent overrides, and respects all-disabled overrides', async () => {
  const { server, requests } = startTitleProvider()
  try {
    const { action, rows } = fixture(server.url.href)
    rows('prompts').push(
      {
        _id: 'owner-rw-1',
        ownerId: 'owner',
        scope: 'rewordOperation',
        order: 0,
        key: 'rw-1',
        item: {
          id: 'rw-1',
          name: 'Owner prompt',
          role: 'system',
          content: 'Owner reword rule.',
          enabled: true,
          visible: false,
        },
      },
      {
        _id: 'owner-rw-off',
        ownerId: 'owner',
        scope: 'rewordOperation',
        order: 1,
        key: 'rw-off',
        item: {
          id: 'rw-off',
          name: 'Disabled',
          role: 'user',
          content: 'Should not appear.',
          enabled: false,
          visible: false,
        },
      },
      {
        _id: 'owner-rw-2',
        ownerId: 'owner',
        scope: 'rewordOperation',
        order: 2,
        key: 'rw-2',
        item: {
          id: 'rw-2',
          name: 'Owner sentinel',
          role: 'user',
          content: 'Owner sentinel.',
          enabled: true,
          visible: false,
        },
      },
    )

    await reword(action, args)
    expect(requests[0].messages.slice(0, -1)).toEqual([
      { role: 'system', content: 'Owner reword rule.' },
      { role: 'user', content: 'Owner sentinel.' },
    ])
    expect(requests[0].messages.at(-1)?.role).toBe('user')

    // Agent override wins over owner prompts.
    rows('prompts').push({
      _id: 'agent-rw-1',
      ownerId: 'owner',
      agentId: 'agent',
      scope: 'rewordOperation',
      order: 0,
      key: 'agent-rw',
      item: {
        id: 'agent-rw',
        name: 'Agent prompt',
        role: 'system',
        content: 'Agent override rule.',
        enabled: true,
        visible: false,
      },
    })
    await reword(action, args)
    expect(requests[1].messages.slice(0, -1)).toEqual([
      { role: 'system', content: 'Agent override rule.' },
    ])

    // All-disabled agent override suppresses defaults and owner prompts.
    rows('prompts').find(({ _id }) => _id === 'agent-rw-1')!.item = {
      id: 'agent-rw',
      name: 'Agent prompt',
      role: 'system',
      content: 'Agent override rule.',
      enabled: false,
      visible: false,
    }
    await reword(action, args)
    expect(requests[2].messages).toHaveLength(1)
    expect(requests[2].messages[0]?.role).toBe('user')
  } finally {
    server.stop(true)
  }
})

test('reword denies nonmembers and replacement rejects stale source text', async () => {
  const { ctx, rows } = fixture()
  await expect(
    readReword(ctx, { ...args, context: DEFAULT_REWORD_CONTEXT, subject: 'guest' }),
  ).rejects.toMatchObject({
    data: { code: 404 },
  })
  const owner = { ...ctx, userId: 'owner' as Id<'users'> }
  await expect(
    editMessagePart(owner, {
      sessionId,
      messageId,
      ...args.part,
      text: 'Open the gate.',
      rewriteSource: { version: 1, text: 'An earlier edit' },
    }),
  ).rejects.toMatchObject({ data: { code: 409 } })
  await expect(
    editMessagePart(owner, {
      sessionId,
      messageId,
      ...args.part,
      text: '#eval\nreturn 1\n#end',
      rewriteSource: { version: 1, text: targetText },
    }),
  ).rejects.toMatchObject({ data: { code: 400 } })
  const row = rows('messageContents').find((entry) => entry.messageId === messageId)
  expect(row?.parts).toEqual([{ type: 'text', text: targetText }])
})

test('reword rejects a full message that cannot fit the model input', async () => {
  const { action, rows } = fixture('http://127.0.0.1:1')
  rows('modelProviders')[0].models = [{ id: args.modelId, contextWindow: 512 }]
  const row = rows('messageContents').find(({ _id }) => _id === `part-${messageId}`)!
  row.parts = [{ type: 'text', text: targetText + ' another word'.repeat(512) }]
  await expect(
    reword(action, {
      ...args,
      context: { before: 0, after: 0 },
    }),
  ).rejects.toMatchObject({
    data: {
      code: 413,
      message: expect.stringContaining(
        'The message exceeds the model context window',
      ),
    },
  })
})

test('saving a Reword prompt makes it visible only to its owner in that scope', async () => {
  const { ctx } = fixture()
  const owner = { ...ctx, userId: 'owner' as Id<'users'> }
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  const promptId = await create(owner, {
    scope: 'reword',
    item: {
      id: 'draft',
      role: 'system',
      name: ' Clarity ',
      content: ' Improve clarity. ',
      enabled: true,
      visible: true,
    },
  })
  expect(await list(owner, { scope: 'reword' })).toMatchObject([
    {
      item: {
        name: 'Clarity',
        content: 'Improve clarity.',
        role: 'user',
        visible: false,
      },
    },
  ])
  expect(await list(owner, { scope: 'library' })).toEqual([])
  expect(await list(guest, { scope: 'reword' })).toEqual([])
  await expect(remove(guest, { promptId })).rejects.toMatchObject({
    data: { code: 404 },
  })
})
