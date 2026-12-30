import type { Id } from '@cv/convex/_generated/dataModel'
import { messagePosition } from '@cv/core/message-position'

export type Row = Record<string, unknown> & { _id: string }

export type Ctx = {
  userId: Id<'users'>
  db: Record<string, unknown>
  storage: { delete: (id: string) => Promise<void> }
}

function readField(row: Row, field: string): unknown {
  if (!field.includes('.')) return row[field]
  let current: unknown = row
  for (const segment of field.split('.')) {
    if (typeof current !== 'object' || current === null) return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

/** Multi-table stub with insert/patch/delete, index reads and filter support. */
export function makeCtx() {
  const tables: Record<string, Row[]> = {
    users: [],
    sessions: [],
    messageSegments: [],
    sessionSegments: [],
    sessionFolders: [],
    sessionSearchEntries: [],
    sessionSearchNames: [],
    sessionMembers: [],
    userSessions: [],
    sessionAgents: [],
    sessionAuthors: [],
    sessionProfiles: [],
    displayProfiles: [],
    plans: [],
    planPresentations: [],
    todos: [],
    sessionState: [],
    sessionCache: [],
    messages: [],
    messageQuoteLinks: [],
    messageContents: [],
    streamDeltas: [],
    attachments: [],
    attachmentFiles: [],
    attachmentSends: [],
    attachmentCursors: [],
    attachmentCursorReceipts: [],
    sessionShares: [],
    mcpBrokerNames: [],
    mcpRuntimes: [],
    mcpOperations: [],
    typing: [],
    shellJobs: [],
    shellOutputDeliveries: [],
    scheduledEvents: [],
    notifications: [],
    changeSets: [],
    changeFiles: [],
    sessionFileOperations: [],
    sessionTaskDirectories: [],
    reminders: [],
    prompts: [],
    streams: [],
    agents: [],
    settings: [],
    modelProviders: [],
    credentials: [],
  }
  const deletedBlobs: string[] = []
  const scheduled: Array<{ delayMs: number; fn: unknown; args: unknown }> = []
  let nextId = 1
  let clock = 1_000_000

  const all = () => Object.values(tables).flat()

  const ctx = {
    userId: 'users_1',
    role: 'admin',
    subject: 'subject_1',
    scheduler: {
      runAfter: async (delayMs: number, fn: unknown, args: unknown) => {
        scheduled.push({ delayMs, fn, args })
        return `scheduled_${scheduled.length}`
      },
    },
    storage: {
      delete: async (id: string) => void deletedBlobs.push(id),
    },
    db: {
      normalizeId: (table: string, id: string) =>
        tables[table]?.some((row) => row._id === id) ? id : null,
      get: async (id: string) => all().find((row) => row._id === id) ?? null,
      insert: async (table: string, doc: Row) => {
        const _id = `${table}_${nextId++}`
        const bucket = (tables[table] ??= [])
        bucket.push({ ...doc, _id, _creationTime: ++clock })
        return _id
      },
      patch: async (id: string, patch: Row) => {
        const row = all().find((entry) => entry._id === id)
        if (!row) throw new Error(`patch target missing: ${id}`)
        Object.assign(row, patch)
      },
      delete: async (id: string) => {
        const table = Object.entries(tables).find(([, rows]) =>
          rows.some((row) => row._id === id)
        )
        if (!table) return
        tables[table[0]] = table[1].filter((row) => row._id !== id)
      },
      query: (table: string) => {
        const tableRows = () => (tables[table] ??= [])
        const fullTable = {
          collect: async () => [...tableRows()],
          filter: null,
        }
        return Object.assign(fullTable, {
          withIndex: (index: string, build?: (q: unknown) => unknown) => {
            const predicates: Array<(row: Row) => boolean> = []
            const indexQuery = {
              eq: (field: string, value: unknown) => {
                predicates.push((row) => {
                  const candidate = readField(row, field)
                  return value === undefined
                    ? candidate === undefined
                    : candidate === value
                })
                return indexQuery
              },
              gte: (field: string, value: unknown) => {
                predicates.push((row) => {
                  const candidate = readField(row, field)
                  if (candidate === undefined || value === undefined) return false
                  return (candidate as string | number) >= (value as string | number)
                })
                return indexQuery
              },
              gt: (field: string, value: unknown) => {
                predicates.push((row) => {
                  const candidate = readField(row, field)
                  if (candidate === undefined || value === undefined) return false
                  return (candidate as string | number) > (value as string | number)
                })
                return indexQuery
              },
              lt: (field: string, value: unknown) => {
                predicates.push((row) => {
                  const candidate = readField(row, field)
                  if (candidate === undefined || value === undefined) return false
                  return (candidate as string | number) < (value as string | number)
                })
                return indexQuery
              },
              lte: (field: string, value: unknown) => {
                predicates.push((row) => {
                  const candidate = readField(row, field)
                  if (candidate === undefined || value === undefined) return false
                  return (candidate as string | number) <= (value as string | number)
                })
                return indexQuery
              },
            }
            build?.(indexQuery)
            const indexed = tableRows().filter((row) =>
              predicates.every((match) => match(row))
            )

            const applyFilter = (fn: (q: unknown) => boolean) =>
              indexed.filter((row) =>
                fn({
                  field: (f: string) => readField(row, f),
                  eq: (a: unknown, b: unknown) => a === b,
                  neq: (a: unknown, b: unknown) => a !== b,
                  and: (...args: boolean[]) => args.every(Boolean),
                  or: (...args: boolean[]) => args.some(Boolean),
                })
              )
            const sortRows = (rows: Row[], direction: string) => {
              if (index === 'by_sessionId_order') {
                return [...rows].sort((a, b) => {
                  const cmp = ((a.order as number) ?? 0) - ((b.order as number) ?? 0)
                  return direction === 'desc' ? -cmp : cmp
                })
              }
              if (index.endsWith('_position')) {
                return [...rows].sort((a, b) => {
                  const left = String(a.position ?? '')
                  const right = String(b.position ?? '')
                  const cmp = left < right ? -1 : left > right ? 1 : 0
                  return direction === 'desc' ? -cmp : cmp
                })
              }
              if (index === 'by_messageId_version_segment') {
                return [...rows].sort((a, b) => {
                  const cmp = ((a.segmentIndex as number) ?? 0)
                    - ((b.segmentIndex as number) ?? 0)
                  return direction === 'desc' ? -cmp : cmp
                })
              }
              return [...rows].sort((a, b) => {
                const cmp = ((a._creationTime as number) ?? 0)
                  - ((b._creationTime as number) ?? 0)
                return direction === 'desc' ? -cmp : cmp
              })
            }

            let rows = indexed
            let direction = 'asc'
            const builder = {
              filter: (fn: (q: unknown) => boolean) => {
                rows = applyFilter(fn)
                return builder
              },
              order: (dir: string) => {
                direction = dir
                return builder
              },
              collect: async () => sortRows(rows, direction),
              take: async (count: number) => sortRows(rows, direction).slice(0, count),
              unique: async () => rows[0] ?? null,
              first: async () => sortRows(rows, direction)[0] ?? null,
              async *[Symbol.asyncIterator]() {
                for (const row of sortRows(rows, direction)) yield row
              },
            }
            return builder
          },
        })
      },
    },
  } as never as Ctx

  return { ctx, tables, deletedBlobs, scheduled }
}

export const OWNER = 'users_1'

export const MEMBER = 'users_2'

export function seedSession(
  tables: Record<string, Row[]>,
  overrides: Record<string, unknown> = {},
): Row {
  const segmentId = 'messageSegments_seed_1'
  const session = {
    ownerId: OWNER,
    title: 'Source',
    tailSegmentId: segmentId,
    segments: [{ segmentId }],
    ...overrides,
    _id: 'session_1',
    _creationTime: 1,
  }
  tables.sessions.push(session)
  tables.messageSegments.push({
    _id: segmentId,
    _creationTime: 1,
    originSessionId: session._id,
  })
  tables.sessionSegments.push({
    _id: 'sessionSegments_seed_1',
    _creationTime: 1,
    sessionId: session._id,
    segmentId,
    order: 0,
  })
  tables.userSessions.push({
    _id: 'us_source_owner',
    sessionId: session._id,
    userId: OWNER,
    role: 'owner',
  })
  return session
}

export function seedMembership(tables: Record<string, Row[]>, userId: string) {
  tables.userSessions.push({
    _id: `us_${userId}`,
    sessionId: 'session_1',
    userId,
    role: 'member',
  })
}

export let messageSeed = 0

export function seedMessage(
  tables: Record<string, Row[]>,
  overrides: Record<string, unknown> & { sessionId?: string; segmentId?: string },
  parts: unknown[],
) {
  const messageId = `msg_${++messageSeed}`
  const creationTime = typeof overrides._creationTime === 'number'
    ? overrides._creationTime
    : messageSeed
  const position = typeof overrides.position === 'string'
    ? overrides.position
    : messagePosition({ _id: messageId, _creationTime: creationTime })
  const session = overrides.sessionId
    ? tables.sessions.find((row) => row._id === overrides.sessionId)
    : undefined
  const segmentId = (
    overrides.segmentId
      ?? session?.tailSegmentId
      ?? `messageSegments_${overrides.sessionId ?? 'seed_1'}`
  ) as string
  const { sessionId: _ignoredSessionId, ...rest } = overrides
  tables.messages.push({
    sender: { type: 'user', id: OWNER },
    role: 'user',
    status: 'done',
    selectedVersion: 1,
    versionCount: 1,
    contextEligible: parts.length > 0,
    _creationTime: creationTime,
    position,
    ...rest,
    segmentId,
    _id: messageId,
  })
  tables.messageContents.push({
    _id: `${messageId}_c0`,
    messageId,
    segmentId,
    version: 1,
    segmentIndex: 0,
    parts,
  })
  return messageId
}

/** Returns messages visible to `sessionId` across its ordered segment slices. */
export function visibleMessages(
  tables: Record<string, Row[]>,
  sessionId: string,
): Row[] {
  const links = (tables.sessionSegments ?? [])
    .filter((link) => link.sessionId === sessionId)
    .sort((a, b) => Number(a.order) - Number(b.order))

  const result: Row[] = []
  for (const link of links) {
    const after = link.afterPosition as string | undefined
    const upTo = link.upToPosition as string | undefined
    const upToExclusive = Boolean(link.upToExclusive)
    const sliceRows = tables.messages
      .filter((row) => {
        if (row.segmentId !== link.segmentId) return false
        const pos = String(row.position ?? '')
        if (after !== undefined && pos <= after) return false
        if (upTo !== undefined) {
          if (upToExclusive ? pos >= upTo : pos > upTo) return false
        }
        return true
      })
      .sort((a, b) => String(a.position).localeCompare(String(b.position)))
    result.push(...sliceRows)
  }
  return result
}
