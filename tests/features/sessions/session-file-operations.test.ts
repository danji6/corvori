import type { Id } from '@cv/convex/_generated/dataModel'
import { listMessagesInRange } from '@cv/convex/model/session/segmentReader'
import { getSessionSegments } from '@cv/convex/model/session/segments'
import { beginDuplicate, claim, finish, sweep } from '@cv/convex/model/session/sessionFiles'
import { messagePosition } from '@cv/core/message-position'
import { copyTree } from '@cv/sidecar/agent-files/storage'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

const rootId = 'root' as Id<'sessions'>
const rootSegId = 'seg_root' as Id<'messageSegments'>

function fixture() {
  const f = skillsDatabase()
  f.rows('users').push({ _id: 'owner', subject: 'owner', role: 'admin' })
  f.rows('sessions').push({
    _id: rootId,
    ownerId: 'owner',
    title: 'Original',
    tailSegmentId: rootSegId,
    segments: [{ segmentId: rootSegId }],
  })
  f.rows('messageSegments').push({ _id: rootSegId, originSessionId: rootId })
  f.rows('sessionSegments').push({
    _id: 'ss_root',
    sessionId: rootId,
    segmentId: rootSegId,
    order: 0,
  })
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
      segmentId: rootSegId,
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
      segmentId: rootSegId,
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
      segmentId: rootSegId,
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text: 'kept' }],
    },
    {
      _id: 'mc_2',
      messageId: secondId,
      segmentId: rootSegId,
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
  const branchSlices = await getSessionSegments(f.ctx, sessionId)
  const visible = await listMessagesInRange(f.ctx, branchSlices, {
    order: 'asc',
  })
  expect(visible.map((row) => row._id)).toEqual([firstId])
  expect(f.rows('messages')).toHaveLength(2)

  expect((await claim(f.ctx, operationId!, true))?.attempt).toBe(1)
  expect(await finish(f.ctx, operationId!, 1, true)).toBe(true)
  expect((await f.db.get(sessionId))?.sessionFilesPending).toBeUndefined()
  expect((await f.db.get(rootId))?.contextLock).toBeUndefined()
})

test('copyTree copies nested files with permissions via reflink/fallback and rejects collisions or symlinks', async () => {
  const root = await createTempDirectory('copy-tree-')
  try {
    const src = path.join(root, 'src')
    const dst = path.join(root, 'dst')
    await mkdir(path.join(src, 'nested'), { recursive: true })
    await writeFile(path.join(src, 'a.txt'), 'hello zero-copy')
    const scriptPath = path.join(src, 'nested', 'run.sh')
    await writeFile(scriptPath, '#!/bin/sh\necho ok\n')
    await chmod(scriptPath, 0o755)

    await copyTree(src, dst)

    expect(await readFile(path.join(dst, 'a.txt'), 'utf8')).toBe('hello zero-copy')
    expect(await readFile(path.join(dst, 'nested', 'run.sh'), 'utf8')).toBe(
      '#!/bin/sh\necho ok\n',
    )
    expect((await stat(path.join(dst, 'nested', 'run.sh'))).mode & 0o777).toBe(0o755)

    // Copying onto an existing file fails without overwriting (COPYFILE_EXCL / wx).
    await expect(copyTree(src, dst)).rejects.toThrow()

    // Destination inside source is rejected.
    await expect(copyTree(src, path.join(src, 'inside'))).rejects.toThrow(
      'must not be inside',
    )

    // Symlinks are rejected.
    const withLink = path.join(root, 'with-link')
    await mkdir(withLink)
    await symlink(path.join(src, 'a.txt'), path.join(withLink, 'link.txt'))
    await expect(copyTree(withLink, path.join(root, 'dst-link'))).rejects.toThrow(
      'Symlink is not supported',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
