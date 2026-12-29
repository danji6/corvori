import type { Id } from '@cv/convex/_generated/dataModel'
import { beginDuplicate, claim, finish, sweep } from '@cv/convex/model/session/sessionFiles'
import { messagePosition } from '@cv/core/message-position'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const rootId = 'root' as Id<'sessions'>

function fixture() {
  const f = skillsDatabase()
  f.rows('users').push({ _id: 'owner', subject: 'owner', role: 'admin' })
  f.rows('sessions').push({ _id: rootId, ownerId: 'owner', title: 'Original' })
  f.rows('userSessions').push({
    _id: 'membership',
    sessionId: rootId,
    userId: 'owner',
    role: 'owner',
  })
  return f
}

test('an interrupted duplicate remains hidden until its file copy has succeeded', async () => {
  const f = fixture()
  f.rows('sessionTaskDirectories').push({
    _id: 'task',
    rootId,
    name: 'sunny-whale',
  })
  const token = `${Date.now() + 60_000}:duplicate`
  const prepared = await beginDuplicate(f.ctx, {
    sessionId: rootId,
    subject: 'owner',
    token,
  })
  const { operationId, sessionId } = prepared!
  expect(operationId).toBeDefined()
  expect((await f.db.get(sessionId))?.sessionFilesPending).toBe(true)
  expect((await f.db.get(rootId))?.contextLock).toBe(token)
  expect((await claim(f.ctx, operationId!, true))?.attempt).toBe(1)

  await f.db.patch(operationId!, { nextAttemptAt: 0 })
  await sweep(f.ctx)
  expect(
    f.scheduled.map(({ reference }) => getFunctionName(reference as never)),
  ).toContain('actions/sessions:_runSessionFileOperation')
  expect((await claim(f.ctx, operationId!, false))?.attempt).toBe(2)
  expect(await finish(f.ctx, operationId!, 1, true)).toBe(false)
  expect((await f.db.get(sessionId))?.sessionFilesPending).toBe(true)
  expect(await finish(f.ctx, operationId!, 2, true)).toBe(true)
  expect((await f.db.get(sessionId))?.sessionFilesPending).toBeUndefined()
  expect((await f.db.get(rootId))?.contextLock).toBeUndefined()
  expect(
    f.rows('sessionTaskDirectories').map((row) => [row.rootId, row.name]),
  ).toEqual([
    [rootId, 'sunny-whale'],
    [sessionId, 'sunny-whale'],
  ])
})

test('busy child work blocks duplication and failed deletion remains retryable', async () => {
  const f = fixture()
  f.rows('sessions').push({
    _id: 'child',
    ownerId: 'owner',
    parent: { sessionId: rootId },
  })
  f.rows('streams').push({ _id: 'child-stream', sessionId: 'child' })
  await expect(
    beginDuplicate(f.ctx, {
      sessionId: rootId,
      subject: 'owner',
      token: `${Date.now() + 60_000}:duplicate`,
    }),
  ).rejects.toThrow('Wait for sessions')
  expect(f.rows('sessionFileOperations')).toHaveLength(0)

  const id = (await f.db.insert('sessionFileOperations', {
    kind: 'delete',
    sessionId: rootId,
    nextAttemptAt: 0,
  })) as Id<'sessionFileOperations'>
  expect((await claim(f.ctx, id, false))?.attempt).toBe(1)
  expect(await finish(f.ctx, id, 1, false)).toBe(false)
  expect(await f.db.get(id)).toBeTruthy()
  await f.db.patch(id, { nextAttemptAt: 0 })
  expect((await claim(f.ctx, id, false))?.attempt).toBe(2)
  expect(await finish(f.ctx, id, 2, true)).toBe(true)
  expect(await f.db.get(id)).toBeNull()
})

test('branching via beginDuplicate copies up to the cutoff and reveals the branch after files settle', async () => {
  const f = fixture()
  const firstId = 'msg_1' as Id<'messages'>
  const secondId = 'msg_2' as Id<'messages'>
  f.rows('messages').push(
    {
      _id: firstId,
      sessionId: rootId,
      sender: { type: 'user', id: 'owner' },
      role: 'user',
      status: 'done',
      selectedVersion: 1,
      versionCount: 1,
      _creationTime: 1,
      position: messagePosition({ _id: firstId, _creationTime: 1 }),
    },
    {
      _id: secondId,
      sessionId: rootId,
      sender: { type: 'user', id: 'owner' },
      role: 'user',
      status: 'done',
      selectedVersion: 1,
      versionCount: 1,
      _creationTime: 2,
      position: messagePosition({ _id: secondId, _creationTime: 2 }),
    },
  )
  f.rows('messageContents').push(
    {
      _id: 'mc_1',
      messageId: firstId,
      sessionId: rootId,
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text: 'kept' }],
    },
    {
      _id: 'mc_2',
      messageId: secondId,
      sessionId: rootId,
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text: 'excluded' }],
    },
  )

  const token = `${Date.now() + 60_000}:branch`
  const prepared = await beginDuplicate(f.ctx, {
    sessionId: rootId,
    upToMessageId: firstId,
    mode: 'branch',
    subject: 'owner',
    token,
  })
  const { operationId, sessionId } = prepared!
  expect((await f.db.get(sessionId))?.title).toBe('Original (branch)')
  expect((await f.db.get(sessionId))?.branchedFrom).toEqual({
    sessionId: rootId,
    messageId: firstId,
  })
  expect(
    f.rows('messages').filter((row) => row.sessionId === sessionId),
  ).toHaveLength(1)

  expect((await claim(f.ctx, operationId!, true))?.attempt).toBe(1)
  expect(await finish(f.ctx, operationId!, 1, true)).toBe(true)
  expect((await f.db.get(sessionId))?.sessionFilesPending).toBeUndefined()
  expect((await f.db.get(rootId))?.contextLock).toBeUndefined()
})
