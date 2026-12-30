import { _save, getBySessionAgent } from '@cv/convex/model/session/cache'
import { getSessionWithWorkspace, workspaceKey } from '@cv/convex/model/session/folderContext'
import { pin, pinFolder, reorder } from '@cv/convex/model/session/folders'
import { cancel } from '@cv/convex/model/session/folderTransitionLocks'
import { begin, commit } from '@cv/convex/model/session/folderTransitions'
import { duplicate } from '@cv/convex/model/session/sessionDuplicate'
import { toListItem } from '@cv/convex/model/session/sessionQueries'
import { redeem } from '@cv/convex/model/session/shares'
import { getApprovals } from '@cv/convex/model/session/state'
import { describe, expect, spyOn, test } from 'bun:test'
import { args, cancelArgs, commitArgs, setup } from '~/tests/helpers/session-folder-fixture'

describe('session folders', () => {
  test('pins append deterministically even when several mutations share a timestamp', async () => {
    const { ctx, row } = setup()
    const clock = spyOn(Date, 'now').mockReturnValue(1234)
    try {
      await pinFolder(ctx, { folderId: 'b' as never, pinned: true })
      await pinFolder(ctx, { folderId: 'a' as never, pinned: true })
      expect(row('a').pinnedAt).toBeGreaterThan(Number(row('b').pinnedAt))
      await pinFolder(ctx, { folderId: 'b' as never, pinned: false })
      await pinFolder(ctx, { folderId: 'b' as never, pinned: true })
      expect(row('b').pinnedAt).toBeGreaterThan(Number(row('a').pinnedAt))
    } finally {
      clock.mockRestore()
    }
  })
  test('folder pins preserve workspace, hierarchy, order, and session pins', async () => {
    const { ctx, row } = setup()
    row('b').parentId = 'a'
    await pin(ctx, { sessionId: 's' as never, pinned: true })
    const before = structuredClone(row('b'))
    const membership = structuredClone(row('own'))
    await pinFolder(ctx, { folderId: 'b' as never, pinned: true })
    expect(row('b')).toEqual({
      ...before,
      pinned: true,
      pinnedAt: expect.any(Number),
    })
    const pinnedAt = row('b').pinnedAt
    await pinFolder(ctx, { folderId: 'b' as never, pinned: true })
    expect(row('b').pinnedAt).toBe(pinnedAt)
    expect(row('own')).toEqual(membership)
    expect(
      (await getSessionWithWorkspace(ctx, 's' as never))?.workspace?.path,
    ).toBe('/a')
    await pinFolder(ctx, { folderId: 'b' as never, pinned: false })
    expect(row('b')).toEqual({
      ...before,
      pinned: undefined,
      pinnedAt: undefined,
    })
  })

  test('folder pinning rejects foreign folders and locks on ancestors', async () => {
    const { ctx, row } = setup()
    await expect(
      pinFolder(ctx, { folderId: 'c' as never, pinned: true }),
    ).rejects.toThrow('Folder not found')
    row('b').parentId = 'a'
    row('a').contextLock = `${Date.now() + 60000}:locked`
    await expect(
      pinFolder(ctx, { folderId: 'b' as never, pinned: true }),
    ).rejects.toThrow('Folder sources are being updated')
    expect(row('b').pinned).toBeUndefined()
  })

  test('pins are personal and shared members cannot change folder authority', async () => {
    const { ctx, row } = setup()
    await pin({ ...(ctx as object), userId: 'member' } as never, {
      sessionId: 's' as never,
      pinned: true,
    })
    expect(row('mem').groupKey).toBe('pinned')
    expect(row('own').groupKey).toBe('a')
    expect(
      (await getSessionWithWorkspace(ctx, 's' as never))?.workspace?.path,
    ).toBe('/a')
    await expect(
      begin(
        ctx,
        args({
          kind: 'move-session',
          subject: 'member',
          sessionId: 's',
          folderId: 'b',
        }),
      ),
    ).rejects.toThrow()
    await pin({ ...(ctx as object), userId: 'member' } as never, {
      sessionId: 's' as never,
      pinned: false,
    })
    expect(row('mem').groupKey).toBe('ungrouped')
  })

  test('joined sessions move independently during streaming and retain their folder across pins', async () => {
    const { ctx, row, tables } = setup()
    tables.streams = [
      { _id: 'busy', sessionId: 's', state: { phase: 'streaming' } },
    ]
    const state = await begin(
      ctx,
      args({
        kind: 'move-session',
        subject: 'member',
        sessionId: 's',
        folderId: 'c',
      }),
    )
    expect(state.kind).toBe('completed')
    expect(state.kind).toBe('completed')
    expect(row('mem').groupKey).toBe('c')
    expect(row('mem').folderId).toBe('c')
    expect(row('own').groupKey).toBe('a')
    expect(row('s').contextLock).toBeUndefined()
    expect(
      (await getSessionWithWorkspace(ctx, 's' as never))?.workspace?.path,
    ).toBe('/a')
    expect(row('cache')).toBeDefined()
    const memberCtx = { ...(ctx as object), userId: 'member' } as never
    const item = await toListItem(
      memberCtx,
      row('s') as never,
      undefined,
      undefined,
      'c' as never,
    )
    expect(item).toMatchObject({
      owned: false,
      folderId: 'c',
      folderName: 'Personal',
    })
    await pin(memberCtx, { sessionId: 's' as never, pinned: true })
    await pin(memberCtx, { sessionId: 's' as never, pinned: false })
    expect(row('mem').groupKey).toBe('c')
    // The owner's move cannot overwrite the member's personal organization.
    tables.streams = []
    const input = args({ kind: 'move-session', sessionId: 's', folderId: 'b' })
    const prepared = await begin(ctx, input)
    await commit(ctx, commitArgs(input, prepared))
    expect(row('mem').groupKey).toBe('c')
  })

  test('shared placement rejects sourced, foreign, and locked folders', async () => {
    const { ctx, row } = setup()
    row('c').sources = [{ id: 'root', path: '/c', label: 'c' }]
    await expect(
      begin(
        ctx,
        args({
          kind: 'move-session',
          subject: 'member',
          sessionId: 's',
          folderId: 'c',
        }),
      ),
    ).rejects.toThrow('without sources')
    row('c').sources = []
    row('c').contextLock = `${Date.now() + 60000}:locked`
    await expect(
      begin(
        ctx,
        args({
          kind: 'move-session',
          subject: 'member',
          sessionId: 's',
          folderId: 'c',
        }),
      ),
    ).rejects.toThrow('sources are being updated')
    expect(row('mem').folderId).toBeUndefined()
  })

  test('folders containing joined sessions cannot gain sources, including pinned sessions', async () => {
    const { ctx, row } = setup()
    await begin(
      ctx,
      args({
        kind: 'move-session',
        subject: 'member',
        sessionId: 's',
        folderId: 'c',
      }),
    )
    row('member').role = 'admin'
    await pin({ ...(ctx as object), userId: 'member' } as never, {
      sessionId: 's' as never,
      pinned: true,
    })
    await expect(
      begin(
        ctx,
        args({
          kind: 'update-sources',
          subject: 'member',
          folderId: 'c',
          sources: [{ id: 'root', path: '/c', label: 'c' }],
        }),
      ),
    ).rejects.toThrow('Move shared sessions out')
    expect(row('c').contextLock).toBeUndefined()
  })

  test('deleting a personal shared folder preserves chats, owner workspace, and pins', async () => {
    const { ctx, row } = setup()
    await begin(
      ctx,
      args({
        kind: 'move-session',
        subject: 'member',
        sessionId: 's',
        folderId: 'c',
      }),
    )
    await pin({ ...(ctx as object), userId: 'member' } as never, {
      sessionId: 's' as never,
      pinned: true,
    })
    const input = args({
      kind: 'delete-folder',
      subject: 'member',
      folderId: 'c',
    })
    await begin(ctx, input)
    expect(row('c')).toBeUndefined()
    expect(row('mem').folderId).toBeUndefined()
    expect(row('mem').groupKey).toBe('pinned')
    expect(row('s').folderId).toBe('a')
    expect(row('msg')).toBeDefined()
    await pin({ ...(ctx as object), userId: 'member' } as never, {
      sessionId: 's' as never,
      pinned: false,
    })
    expect(row('mem').groupKey).toBe('ungrouped')
  })

  test('redeeming an invite defaults to Ungrouped without resetting an existing placement', async () => {
    const { ctx, tables, row } = setup()
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('invite'),
    )
    const tokenHash = Array.from(new Uint8Array(digest),
      (byte) => byte.toString(16).padStart(2, '0')).join('')
    tables.sessionShares = [{ _id: 'share', sessionId: 's', tokenHash }]
    tables.userSessions = tables.userSessions!.filter(
      (member) => member._id !== 'mem',
    )
    const memberCtx = { ...(ctx as object), userId: 'member' } as never
    await redeem(memberCtx, { token: 'invite' })
    const joined = tables.userSessions!.find(
      (member) => member.userId === 'member',
    )!
    expect(joined.groupKey).toBe('ungrouped')
    expect(joined.folderId).toBeUndefined()
    await begin(
      ctx,
      args({
        kind: 'move-session',
        subject: 'member',
        sessionId: 's',
        folderId: 'c',
      }),
    )
    await redeem(memberCtx, { token: 'invite' })
    expect(row(String(joined._id)).folderId).toBe('c')
  })

  test('moving revokes path grants while preserving prompts, chats, pins, and shell rules', async () => {
    const { ctx, row } = setup()
    await pin(ctx, { sessionId: 's' as never, pinned: true })
    const input = args({ kind: 'move-session', sessionId: 's', folderId: 'b' })
    const state = await begin(ctx, input)
    expect(state.kind === 'prepared' ? state.needsSidecar : undefined).toBe(
      true,
    )
    expect(
      (await getSessionWithWorkspace(ctx, 'child' as never))?.contextLock,
    ).toBeTruthy()
    await commit(ctx, commitArgs(input, state))
    expect(row('s').folderId).toBe('b')
    expect(row('own').groupKey).toBe('pinned')
    expect(row('mem').groupKey).toBe('ungrouped')
    expect(row('msg').content).toBe('Preserve me')
    expect(row('state').toolApprovals).toEqual({
      shell: ['git status'],
      paths: undefined,
    })
    expect(row('cache')).toBeDefined()
    expect(
      (await getSessionWithWorkspace(ctx, 'child' as never))?.workspace,
    ).toBeUndefined()
  })

  test('deleting a folder moves sessions to Ungrouped without deleting messages or pins', async () => {
    const { ctx, row } = setup()
    await pin(ctx, { sessionId: 's' as never, pinned: true })
    const input = args({ kind: 'delete-folder', folderId: 'a' })
    const prepared = await begin(ctx, input)
    await commit(ctx, commitArgs(input, prepared))
    expect(row('a')).toBeUndefined()
    expect(row('s').folderId).toBeUndefined()
    expect(row('own').groupKey).toBe('pinned')
    expect(row('msg')).toBeDefined()
    await pin(ctx, { sessionId: 's' as never, pinned: false })
    expect(row('own').groupKey).toBe('ungrouped')
  })

  test.each(['streams', 'messages'])(
    'rejects source transitions with active child %s',
    async (table) => {
      const { ctx, tables } = setup()
      ;(tables[table] ??= []).push({
        _id: 'busy',
        sessionId: 'child',
        ...(table === 'messages' && { segmentId: 'seg_child' }),
        status: 'processing',
      })
      await expect(
        begin(ctx, args({ kind: 'delete-folder', folderId: 'a' })),
      ).rejects.toThrow('Wait for sessions')
    },
  )

  test('rejects a destination whose sources changed after move preparation', async () => {
    const { ctx, row } = setup()
    const input = args({ kind: 'move-session', sessionId: 's', folderId: 'b' })
    const state = await begin(ctx, input)
    expect(state.kind === 'prepared' ? state.needsSidecar : undefined).toBe(
      true,
    )
    row('b').revision = Number(row('b').revision) + 1
    row('b').sources = [{ id: 'new', path: '/new', label: 'new' }]
    await expect(commit(ctx, commitArgs(input, state))).rejects.toThrow(
      'Destination sources changed',
    )
    expect(row('s').folderId).toBe('a')
    await cancel(ctx, cancelArgs(input))
    expect(row('s').contextLock).toBeUndefined()
  })

  test('source revisions revoke approvals without discarding frozen tools', async () => {
    const { ctx, row } = setup()
    expect((await getApprovals(ctx, 'child' as never)).paths).toEqual([
      '/extra',
    ])
    row('a').revision = Number(row('a').revision) + 1
    expect((await getApprovals(ctx, 'child' as never)).paths).toBeUndefined()
    expect(
      await getBySessionAgent(ctx, 's' as never, 'agent' as never),
    ).not.toBeNull()
    await _save(ctx, {
      sessionId: 's' as never,
      agentId: 'agent' as never,
    })
    expect(row('cache').tools).toBeDefined()
    expect(row('cache').workspaceRevision).toBe(
      workspaceKey(
        (await getSessionWithWorkspace(ctx, 's' as never))?.workspace,
      ),
    )
  })

  test('duplication cannot enter a locked folder', async () => {
    const { ctx, row } = setup()
    row('a').contextLock = `${Date.now() + 60000}:locked`
    await expect(duplicate(ctx, { sessionId: 's' as never })).rejects.toThrow(
      'sources are being updated',
    )
  })

  test('manual reorder rejects duplicate or foreign folder IDs', async () => {
    const { ctx, row } = setup()
    await expect(
      reorder(ctx, { folderIds: ['a', 'a', 'b'] as never }),
    ).rejects.toThrow()
    await expect(
      reorder(ctx, { folderIds: ['a', 'foreign'] as never }),
    ).rejects.toThrow()
    await reorder(ctx, { folderIds: ['b', 'a'] as never })
    expect(row('b').position).toBe(0)
  })
})

test('discovery toggles preserve cache and path approvals while updating inherited sources', async () => {
  const { ctx, row } = setup()
  const cache = structuredClone(row('cache'))
  const approvals = structuredClone(row('state'))
  const input = args({
    kind: 'update-sources',
    folderId: 'a',
    sources: [{ id: 'root', path: '/a', label: 'a', discoverSkills: false }],
  })
  expect((await begin(ctx, input)).kind).toBe('completed')
  expect(row('cache')).toEqual(cache)
  expect(row('state')).toEqual(approvals)
  expect(
    (await getSessionWithWorkspace(ctx, 'child' as never))?.workspace
      ?.sources?.[0]?.discoverSkills,
  ).toBe(false)
  expect(
    workspaceKey((await getSessionWithWorkspace(ctx, 's' as never))?.workspace),
  ).toBe('["a",1,["/a"]]')
  const next = args({
    kind: 'update-sources',
    folderId: 'a',
    sources: [
      {
        id: 'root',
        path: '/different',
        label: 'different',
        discoverSkills: false,
      },
    ],
  })
  const prepared = await begin(ctx, next)
  expect(prepared.kind).toBe('prepared')
  await commit(ctx, commitArgs(next, prepared))
  expect(row('cache')).toBeDefined()
  expect(row('state').toolApprovals).toEqual({
    paths: undefined,
    shell: ['git status'],
  })
})
