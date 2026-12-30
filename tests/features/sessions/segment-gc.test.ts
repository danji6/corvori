/// <reference types="bun-types" />
import type { Id } from '@cv/convex/_generated/dataModel'
import { editMessage } from '@cv/convex/model/chat/mutations'
import { insertMessage, listSelectedSegments } from '@cv/convex/model/messageContents'
import { GC_BATCH_SIZE, gcSegmentBatch } from '@cv/convex/model/session/segmentGc'
import { listMessagesInRange } from '@cv/convex/model/session/segmentReader'
import { createInitialSegment, getSessionSegments } from '@cv/convex/model/session/segments'
import { branch, createSideChat } from '@cv/convex/model/session/sessionDuplicate'
import { remove } from '@cv/convex/model/session/sessionTeardown'
import { describe, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const OWNER = 'owner' as Id<'users'>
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
    storage: { delete: async () => {} },
  })
  Object.assign(ctx.scheduler, { cancel: async () => {} })

  rows('users').push({ _id: OWNER, subject: 'owner', role: 'admin' })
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

  async function addTurn(sessionId: Id<'sessions'>, text: string) {
    return insertMessage(
      ctx,
      {
        sessionId,
        sender: { type: 'user', id: OWNER },
        role: 'user',
        status: 'done',
      },
      [{ type: 'text', text }],
    )
  }

  return { ...f, rootId, addTurn }
}

describe('segment refcounting, automatic unfreezing, and batched GC', () => {
  test('deleting parent preserves branch shared prefix; deleting last owner GCs segment', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'Shared hello')
    const rootSegId = (await f.ctx.db.get(f.rootId))!.tailSegmentId!
    const { sessionId: branchId } = await branch(f.ctx, {
      sessionId: f.rootId,
      upToMessageId: m1.messageId,
    })
    await f.addTurn(branchId, 'Branch only')

    // Deleting parent retains the shared segment and message for the branch.
    await remove(f.ctx, { sessionId: f.rootId })
    expect(await f.ctx.db.get(rootSegId)).not.toBeNull()
    expect(await f.ctx.db.get(m1.messageId)).not.toBeNull()

    const visible = await listMessagesInRange(
      f.ctx,
      await getSessionSegments(f.ctx, branchId),
      { order: 'asc' },
    )
    expect(visible.map((m) => m._id)).toContain(m1.messageId)

    // Deleting the branch (last owner) schedules GC for both segments.
    await remove(f.ctx, { sessionId: branchId })
    const gcCalls = f.scheduled.filter(
      (call) => getFunctionName(call.reference as never) === 'sessions:_gcSegmentBatch',
    )
    expect(gcCalls.length).toBeGreaterThanOrEqual(2)
    for (const call of gcCalls) {
      await gcSegmentBatch(f.ctx,
        (call.args as { segmentId: Id<'messageSegments'> }).segmentId)
    }
    expect(f.rows('messageSegments')).toHaveLength(0)
    expect(f.rows('sessionSegments')).toHaveLength(0)
    expect(f.rows('messages')).toHaveLength(0)
    expect(f.rows('messageContents')).toHaveLength(0)
  })

  test('deleting the sole side chat clears frozenThroughPosition on parent tail so parent edits in place', async () => {
    const f = await createFixture()
    const m1 = await f.addTurn(f.rootId, 'Original message')
    const rootSegId = (await f.ctx.db.get(f.rootId))!.tailSegmentId!

    const { sessionId: sideId } = await createSideChat(f.ctx, { sessionId: f.rootId })
    expect((await f.ctx.db.get(rootSegId))?.frozenThroughPosition).toBeDefined()

    await remove(f.ctx, { sessionId: sideId })
    expect((await f.ctx.db.get(rootSegId))?.frozenThroughPosition).toBeUndefined()

    // Editing m1 on root now mutates in place (no CoW segment created).
    const segmentsBefore = f.rows('messageSegments').length
    await editMessage(f.ctx, {
      sessionId: f.rootId,
      messageId: m1.messageId,
      content: 'Edited in place after unfreeze',
    })
    expect(f.rows('messageSegments')).toHaveLength(segmentsBefore)
    const segs = await listSelectedSegments(
      f.ctx,
      (await f.ctx.db.get(m1.messageId))!,
    )
    expect(segs[0]?.parts).toEqual([
      { type: 'text', text: 'Edited in place after unfreeze' },
    ])
  })

  test('deleting a segment with more than GC_BATCH_SIZE messages schedules _gcSegmentBatch until drained', async () => {
    const f = await createFixture()
    const rootSegId = (await f.ctx.db.get(f.rootId))!.tailSegmentId!
    const total = GC_BATCH_SIZE + 25
    for (let i = 0; i < total; i++) {
      await f.addTurn(f.rootId, `Bulk message ${i}`)
    }
    expect(f.rows('messages')).toHaveLength(total)

    await remove(f.ctx, { sessionId: f.rootId })

    // Release schedules GC asynchronously rather than blocking the delete mutation.
    const initialJob = f.scheduled.find(
      ({ reference }) =>
        getFunctionName(reference as never) === 'sessions:_gcSegmentBatch',
    )
    expect(initialJob?.args).toEqual({ segmentId: rootSegId })
    expect(f.rows('messages')).toHaveLength(total)

    // First batch deletes GC_BATCH_SIZE rows and schedules a continuation batch.
    await gcSegmentBatch(f.ctx, rootSegId)
    expect(f.rows('messages')).toHaveLength(25)
    expect(await f.ctx.db.get(rootSegId)).not.toBeNull()
    const gcJobs = f.scheduled.filter(
      ({ reference }) =>
        getFunctionName(reference as never) === 'sessions:_gcSegmentBatch',
    )
    expect(gcJobs).toHaveLength(2)

    // Running the scheduled continuation drains the remainder and deletes the segment doc.
    await gcSegmentBatch(f.ctx, rootSegId)
    expect(f.rows('messages')).toHaveLength(0)
    expect(f.rows('messageContents')).toHaveLength(0)
    expect(await f.ctx.db.get(rootSegId)).toBeNull()
  })
})
