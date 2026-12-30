import type { Id } from '@cv/convex/_generated/dataModel'
import { bindReference, findReference, saveTerminal, transcriptReference } from '@cv/convex/model/shell/references'
import { expect, test } from 'bun:test'
import { lifecycleDatabase } from '~/tests/helpers/lifecycle-db'

test('only chat members can resolve a child shell command and its saved terminal', async () => {
  const sessionId = 'chat' as Id<'sessions'>
  const messageId = 'command' as Id<'messages'>
  const jobId = 'shell-old-job'
  const command = {
    messageId,
    segmentId: 'seg_child',
    version: 2,
    segmentIndex: 2,
    parts: [
      {
        type: 'tool-shell',
        toolCallId: 'start',
        input: { cmd: 'pwd' },
        output: { jobId, status: 'background', term: '' },
      },
    ],
  }
  const { ctx } = lifecycleDatabase({
    sessions: [
      {
        _id: sessionId,
        tailSegmentId: 'seg_chat',
        segments: [{ segmentId: 'seg_chat' }],
      },
      {
        _id: 'child',
        parent: { sessionId },
        tailSegmentId: 'seg_child',
        segments: [{ segmentId: 'seg_child' }],
      },
    ],
    messageSegments: [
      { _id: 'seg_chat', originSessionId: sessionId },
      { _id: 'seg_child', originSessionId: 'child' },
    ],
    sessionSegments: [
      { _id: 'ss_chat', sessionId, segmentId: 'seg_chat', order: 0 },
      { _id: 'ss_child', sessionId: 'child', segmentId: 'seg_child', order: 0 },
    ],
    messages: [{
      _id: messageId,
      segmentId: 'seg_child',
      position: '1',
      selectedVersion: 2,
    }],
    messageContents: [
      { _id: 'command-old', ...command, version: 1, segmentIndex: 0 },
      { _id: 'command-current', ...command },
    ],
    userSessions: [{ _id: 'member', userId: 'viewer', sessionId }],
  })
  await bindReference(ctx, {
    sessionId,
    jobId,
    messageId,
    toolCallId: 'start',
    command: 'pwd',
  })
  await saveTerminal(ctx, sessionId, {
    jobId,
    status: 'done',
    exitCode: 0,
    text: 'saved output',
    term: 'saved output',
    termOffset: 5,
  })

  const args = { sessionId, jobId }
  expect(
    await transcriptReference(
      { ...(ctx as object), userId: 'viewer' } as never,
      args,
    ),
  ).toMatchObject({
    messageId: 'command',
    segmentIndex: 2,
    sessionId: 'child',
    toolCallId: 'start',
    number: 1,
    terminal: { jobId, status: 'done', term: 'saved output', termOffset: 5 },
  })
  expect(
    await transcriptReference(
      { ...(ctx as object), userId: 'outsider' } as never,
      args,
    ),
  ).toBeNull()
})

test('findReference respects excised shared-segment slices without leaking deleted jobs', async () => {
  const originId = 'origin' as Id<'sessions'>
  const branchId = 'branch' as Id<'sessions'>
  const messageId = 'msg_1' as Id<'messages'>
  const { ctx } = lifecycleDatabase({
    sessions: [
      {
        _id: originId,
        tailSegmentId: 'seg_tail',
        segments: [
          { segmentId: 'seg_shared', upToPosition: '0' },
          { segmentId: 'seg_tail' },
        ],
      },
      {
        _id: branchId,
        tailSegmentId: 'seg_branch',
        segments: [
          { segmentId: 'seg_shared', upToPosition: '2' },
          { segmentId: 'seg_branch' },
        ],
      },
    ],
    messageSegments: [
      { _id: 'seg_shared', originSessionId: originId },
      { _id: 'seg_tail', originSessionId: originId },
      { _id: 'seg_branch', originSessionId: branchId },
    ],
    sessionSegments: [
      {
        _id: 'ss_o1',
        sessionId: originId,
        segmentId: 'seg_shared',
        order: 0,
        upToPosition: '0',
      },
      { _id: 'ss_o2', sessionId: originId, segmentId: 'seg_tail', order: 1 },
      {
        _id: 'ss_b1',
        sessionId: branchId,
        segmentId: 'seg_shared',
        order: 0,
        upToPosition: '2',
      },
      { _id: 'ss_b2', sessionId: branchId, segmentId: 'seg_branch', order: 1 },
    ],
    messages: [
      {
        _id: messageId,
        segmentId: 'seg_shared',
        position: '1',
        selectedVersion: 1,
      },
    ],
    shellReferences: [
      {
        _id: 'ref_1',
        sessionId: originId,
        segmentId: 'seg_shared',
        messageId,
        toolCallId: 'call_1',
        command: 'echo hi',
        jobId: 'job-1',
        number: 1,
        version: 1,
      },
    ],
  })

  expect(await findReference(ctx, { sessionId: originId, jobId: 'job-1' })).toBeNull()
  expect(await findReference(ctx, { sessionId: originId, jobId: '1' })).toBeNull()
  expect(await findReference(ctx, { sessionId: branchId, jobId: 'job-1' })).toMatchObject(
    {
      _id: 'ref_1',
      number: 1,
    },
  )
})
