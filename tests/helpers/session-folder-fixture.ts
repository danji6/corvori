import type { begin } from '@cv/convex/model/session/folderTransitions'
import type { FolderCommand, FolderTransitionArgs } from '@cv/convex/validators/folders'

export type Row = Record<string, unknown>

/** Indexed in-memory rows exercise transitions and derived authority together. */
export function setup() {
  const tables: Record<string, Row[]> = {
    users: [
      { _id: 'owner', subject: 'owner', role: 'admin' },
      { _id: 'member', subject: 'member', role: 'user' },
    ],
    sessionFolders: [
      {
        _id: 'c',
        ownerId: 'member',
        name: 'Personal',
        position: 0,
        revision: 0,
        sources: [],
      },
      {
        _id: 'a',
        ownerId: 'owner',
        name: 'A',
        position: 0,
        revision: 1,
        sources: [{ id: 'root', path: '/a', label: 'a' }],
      },
      {
        _id: 'b',
        ownerId: 'owner',
        name: 'B',
        position: 1,
        revision: 0,
        sources: [],
      },
    ],
    sessions: [
      {
        _id: 's',
        ownerId: 'owner',
        folderId: 'a',
        tailSegmentId: 'seg_s',
        segments: [{ segmentId: 'seg_s' }],
      },
      {
        _id: 'child',
        ownerId: 'owner',
        parent: { sessionId: 's' },
        tailSegmentId: 'seg_child',
        segments: [{ segmentId: 'seg_child' }],
      },
    ],
    messageSegments: [
      { _id: 'seg_s', originSessionId: 's' },
      { _id: 'seg_child', originSessionId: 'child' },
    ],
    sessionSegments: [
      { _id: 'ss_s', sessionId: 's', segmentId: 'seg_s', order: 0 },
      { _id: 'ss_child', sessionId: 'child', segmentId: 'seg_child', order: 0 },
    ],
    userSessions: [
      {
        _id: 'own',
        sessionId: 's',
        userId: 'owner',
        role: 'owner',
        groupKey: 'a',
      },
      {
        _id: 'mem',
        sessionId: 's',
        userId: 'member',
        role: 'member',
        groupKey: 'ungrouped',
      },
    ],
    sessionState: [
      {
        _id: 'state',
        sessionId: 's',
        toolApprovals: { paths: ['/extra'], shell: ['git status'] },
        pathApprovalRevision: '["a",1,["/a"]]',
      },
    ],
    sessionCache: [
      {
        _id: 'cache',
        sessionId: 's',
        agentId: 'agent',
        items: [],
        tools: { contextId: 'context', names: ['shell'] },
        workspaceRevision: '["a",1,["/a"]]',
      },
    ],
    messages: [
      {
        _id: 'msg',
        segmentId: 'seg_s',
        position: '000000000000001!msg!2',
        status: 'done',
        content: 'Preserve me',
      },
    ],
  }
  const row = (id: string) =>
    Object.values(tables)
      .flat()
      .find((item) => item._id === id)!
  const value = (item: Row, field: string) =>
    field
      .split('.')
      .reduce<unknown>((v, k) => (v as Row | undefined)?.[k], item)
  const db = {
    get: async (id: string) => structuredClone(row(id) ?? null),
    patch: async (id: string, patch: Row) => {
      Object.assign(row(id), patch)
    },
    delete: async (id: string) => {
      for (const key in tables) {
        tables[key] = tables[key]!.filter((item) => item._id !== id)
      }
    },
    insert: async (table: string, fields: Row) => {
      const id = `${table}-${tables[table]?.length ?? 0}`
      ;(tables[table] ??= []).push({ ...fields, _id: id })
      return id
    },
    query: (table: string) => {
      let sortField = 'position'
      let sortDirection = 1
      const equal: Array<[string, unknown]> = []
      const q = {
        eq: (field: string, expected: unknown) => {
          equal.push([field, expected])
          return q
        },
        field: (field: string) => field,
      }
      const result = {
        withIndex: (_name: string, fn?: (query: typeof q) => unknown) => {
          sortField = _name === 'by_owner_pinned_order' ? 'pinnedAt' : 'position'
          fn?.(q)
          return result
        },
        filter: (fn: (query: typeof q) => unknown) => {
          fn(q)
          return result
        },
        order: (direction: string) => {
          sortDirection = direction === 'desc' ? -1 : 1
          return result
        },
        collect: async () =>
          (tables[table] ?? [])
            .filter((item) =>
              equal.every(
                ([field, expected]) => value(item, field) === expected,
              )
            )
            .sort(
              (a, b) =>
                sortDirection
                * (Number(a[sortField] ?? 0) - Number(b[sortField] ?? 0)),
            ),
        take: async (count: number) => (await result.collect()).slice(0, count),
        unique: async () => (await result.collect())[0] ?? null,
        first: async () => (await result.collect())[0] ?? null,
      }
      return result
    },
  }
  return {
    tables,
    row,
    ctx: { db, userId: 'owner', subject: 'owner', role: 'admin' } as never,
  }
}
export const args = (input: Row & { kind: FolderCommand['kind'] }) => {
  const { subject = 'owner', ...command } = input
  return {
    subject,
    token: `${Date.now() + 60000}:test`,
    command,
  } as FolderTransitionArgs
}

export function commitArgs(
  input: FolderTransitionArgs,
  prepared: Awaited<ReturnType<typeof begin>>,
) {
  if (prepared.kind !== 'prepared') {
    throw new Error('Expected a prepared transition')
  }
  return { subject: input.subject, token: input.token, plan: prepared.plan }
}

export function cancelArgs(input: FolderTransitionArgs) {
  const command = input.command
  const target = command.kind === 'move-session'
    ? { kind: 'session' as const, id: command.sessionId }
    : { kind: 'folder' as const, id: command.folderId }
  return { subject: input.subject, token: input.token, target }
}
