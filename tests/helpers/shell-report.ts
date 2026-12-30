import type { ShellToolOutput } from '@cv/core/types/tools'

export type Row = Record<string, unknown> & { _id: string }

export const owner = 'user_1'

export const agent = { _id: 'agent_coder', ownerId: owner, name: 'Coder' }

/**
 * Stateful db fake for the watch flows: `shellJobs` rows are matched on their
 * (sessionId, jobId) pair, everything else is looked up by id.
 */
export function fakeCtx({
  docs = [],
  shellJobs = [],
  shellReferences = [],
  sessionAgents = [],
  streamsBySession = {},
  messages = [],
}: {
  docs?: Row[]
  shellJobs?: Row[]
  shellReferences?: Row[]
  sessionAgents?: Row[]
  streamsBySession?: Record<string, Row[]>
  messages?: Row[]
} = {}) {
  const inserts: Array<{ table: string; fields: Record<string, unknown> }> = []
  const patches: Array<{ id: string; patch: Record<string, unknown> }> = []
  const deleted: string[] = []
  const scheduled: Array<{ args: unknown[] }> = []
  const cancelled: unknown[] = []
  const byId = new Map<string, Row>(
    [...docs, ...shellJobs, ...shellReferences, ...messages].map((row) => [
      row._id,
      row,
    ]),
  )
  const jobs = [...shellJobs]

  // Enough of a filter builder to evaluate the guards turn logic applies
  const filterFor = (row: Row) => ({
    field: (path: string) =>
      path
        .split('.')
        .reduce<unknown>(
          (acc, key) => acc && typeof acc === 'object' ? (acc as Row)[key] : undefined,
          row,
        ),
    eq: (a: unknown, b: unknown) => a === b,
    neq: (a: unknown, b: unknown) => a !== b,
    and: (...conditions: boolean[]) => conditions.every(Boolean),
  })

  const makeQuery = (table: string) => {
    const captured: Array<[string, unknown]> = []
    const bounds: Array<
      { op: 'gt' | 'gte' | 'lt' | 'lte'; field: string; value: unknown }
    > = []
    const predicates: Array<(q: ReturnType<typeof filterFor>) => boolean> = []
    const q = {
      eq: (field: string, value: unknown) => {
        captured.push([field, value])
        return q
      },
      gt: (field: string, value: unknown) => {
        bounds.push({ op: 'gt', field, value })
        return q
      },
      lt: (field: string, value: unknown) => {
        bounds.push({ op: 'lt', field, value })
        return q
      },
      gte: (field: string, value: unknown) => {
        bounds.push({ op: 'gte', field, value })
        return q
      },
      lte: (field: string, value: unknown) => {
        bounds.push({ op: 'lte', field, value })
        return q
      },
    }
    const value = (field: string) => captured.find(([name]) => name === field)?.[1]

    const matchesBounds = (row: Row) =>
      bounds.every(({ op, field, value: expected }) => {
        const actual = row[field]
        if (actual === undefined || expected === undefined) return true
        if (op === 'gt') return (actual as string) > (expected as string)
        if (op === 'gte') return (actual as string) >= (expected as string)
        if (op === 'lt') return (actual as string) < (expected as string)
        return (actual as string) <= (expected as string)
      })

    const chain = {
      withIndex: (_name: string, fn?: (query: typeof q) => unknown) => {
        fn?.(q)
        return chain
      },
      filter: (next: (q: ReturnType<typeof filterFor>) => boolean) => {
        predicates.push(next)
        return chain
      },
      order: () => chain,
      take: async (n: number) => (await chain.collect()).slice(0, n),
      first: async () => (await chain.collect())[0] ?? null,
      unique: async () => (await chain.collect())[0] ?? null,
      collect: async (): Promise<Row[]> => {
        let matched: Row[] = []
        if (table === 'shellJobs') {
          const jobId = value('jobId')
          matched = jobs.filter(
            (row) =>
              row.sessionId === value('sessionId')
              && (jobId === undefined || row.jobId === jobId),
          )
        } else if (table === 'shellReferences') {
          matched = shellReferences.filter((row) =>
            captured.every(([field, expected]) => row[field] === expected)
          )
        } else if (table === 'sessionAgents') {
          matched = sessionAgents
        } else if (table === 'streams') {
          matched = streamsBySession[String(value('sessionId'))] ?? []
        } else if (table === 'sessionSegments') {
          const sessionId = value('sessionId')
          const doc = sessionId ? byId.get(String(sessionId)) : undefined
          if (doc && Array.isArray(doc.segments)) {
            matched = doc.segments.map((slice, order) => ({
              _id: `ss_${doc._id}_${order}`,
              sessionId: doc._id,
              order,
              ...(slice as Record<string, unknown>),
            }))
          } else if (sessionId === 'session_1') {
            matched = [
              { _id: 'ss_1', sessionId: 'session_1', segmentId: 'seg_1', order: 0 },
            ]
          }
        } else if (table === 'messages') {
          const segId = value('segmentId')
          const sessId = value('sessionId')
          matched = messages.filter((row) =>
            segId !== undefined
              ? (row.segmentId ?? 'seg_1') === segId
              : row.sessionId === sessId
          )
          const senderType = value('sender.type')
          if (senderType !== undefined) {
            matched = matched.filter(
              (row) => (row.sender as Row | undefined)?.type === senderType,
            )
          }
          matched = matched.filter(matchesBounds)
          matched.sort((a, b) =>
            a.position && b.position
              ? String(a.position) < String(b.position)
                ? -1
                : String(a.position) > String(b.position)
                ? 1
                : 0
              : Number(a._creationTime) - Number(b._creationTime)
          )
        } else if (table === 'sessions') {
          matched = docs.filter(
            (row) =>
              (row.parent as Row | undefined)?.sessionId
              === value('parent.sessionId'),
          )
        }
        return matched.filter((row) =>
          predicates.every((predicate) => predicate(filterFor(row)))
        )
      },
    }
    return chain
  }

  const ctx = {
    db: {
      get: async (id: string) => byId.get(id) ?? null,
      patch: async (id: string, patch: Record<string, unknown>) => {
        patches.push({ id, patch })
        const doc = byId.get(id)
        if (doc) Object.assign(doc, patch)
      },
      insert: async (table: string, fields: Record<string, unknown>) => {
        inserts.push({ table, fields })
        const id = `inserted_${table}_${inserts.length}`
        const row = { _id: id, ...fields }
        byId.set(id, row)
        if (table === 'shellJobs') jobs.push(row)
        return id
      },
      delete: async (id: string) => {
        deleted.push(id)
        byId.delete(id)
        const index = jobs.findIndex((row) => row._id === id)
        if (index >= 0) jobs.splice(index, 1)
      },
      query: (table: string) => makeQuery(table),
    },
    scheduler: {
      runAfter: async (...args: unknown[]) => {
        scheduled.push({ args })
        return `job_${scheduled.length}`
      },
      cancel: async (jobId: unknown) => {
        cancelled.push(jobId)
      },
    },
  } as never

  return { ctx, inserts, patches, deleted, scheduled, cancelled, jobs }
}

export const session = {
  _id: 'session_1',
  ownerId: owner,
  activeAgentId: 'agent_coder',
  workspace: { workspaceId: 'ws_1', label: 'ws' },
  tailSegmentId: 'seg_1',
  segments: [{ segmentId: 'seg_1' }],
}

export const agentLink = {
  _id: 'link_1',
  sessionId: 'session_1',
  agentId: 'agent_coder',
}

export const registerArgs = {
  sessionId: 'session_1',
  agentId: 'agent_coder',
  invokedBy: owner,
  jobId: 'shell-1',
  command: 'bun run build',
  toolCallId: 'tc_1',
} as never

export function watchRow(overrides: Record<string, unknown> = {}): Row {
  return {
    _id: 'watch_1',
    generation: 0,
    sessionId: 'session_1',
    agentId: 'agent_coder',
    invokedBy: owner,
    jobId: 'shell-1',
    command: 'bun run build',
    toolCallId: 'tc_1',
    startedAt: Date.now(),
    heartbeatAt: Date.now(),
    term: '',
    termOffset: 0,
    watcherId: 'watcher_1',
    ...overrides,
  }
}

export function output(
  overrides: Partial<ShellToolOutput> = {},
): ShellToolOutput {
  return {
    jobId: 'shell-1',
    status: 'done',
    exitCode: 0,
    text: 'built in 12.4s',
    term: '',
    termOffset: 0,
    ...overrides,
  }
}
