import type { SessionSearch, SessionSearchClause } from '@cv/core/session-search/filters'
import type { PaginationOptions, PaginationResult } from 'convex/server'

import type { Doc, Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthQueryCtx } from '../../functions'
import type { ListSessionsArgs } from '../../validators/sessions'
import { isSearchCursor, MAX_WORD_LENGTH, nameQuery, titleWords } from './searchKeys'

type Lookup = { field: 'key' | 'p1' | 'p2' | 'p3'; value: string }
type Entry = Doc<'sessionSearchEntries'>
type RankedRows = { ordered: Entry[]; exhausted: boolean; cutoff: string }

const MAX_KEYS = 8
const MAX_CANDIDATES = 20

function exact(value: string): Lookup {
  return { field: 'key', value }
}

function titleLookup(text: string): Lookup | null {
  const words = titleWords(text)
  const last = words.pop()
  if (!last) return null

  const prefix = Array.from(last).slice(0, 3)
  const whole = words.reduce((a, b) => a.length >= b.length ? a : b, '')
  if (
    whole
    && whole.length <= MAX_WORD_LENGTH
    && Array.from(whole).length >= prefix.length
  ) return exact('word:' + whole)

  const field = prefix.length === 1 ? 'p1' : prefix.length === 2 ? 'p2' : 'p3'

  return { field, value: prefix.join('') }
}

/** Include every descendant or abandon this clause as a source of candidates. */
async function expandFolders(ctx: AuthQueryCtx, keys: Set<string>) {
  let frontier = [...keys]

  while (frontier.length) {
    const batches = await Promise.all(
      frontier.map(key => {
        const parentId = key.slice('folder:'.length) as Id<'sessionFolders'>
        return ctx.db.query('sessionFolders')
          .withIndex('by_ownerId_parentId_position',
            q => q.eq('ownerId', ctx.userId).eq('parentId', parentId))
          .take(MAX_KEYS + 1)
      }),
    )

    const next: string[] = []
    for (const children of batches) {
      for (const child of children) {
        const key = 'folder:' + child._id
        if (!keys.has(key)) {
          keys.add(key)
          next.push(key)
        }
      }
      if (keys.size > MAX_KEYS) return false
    }
    frontier = next
  }

  return true
}

function searchNames(
  ctx: AuthQueryCtx,
  key: SessionSearchClause['key'],
  query: string,
) {
  return ctx.db.query('sessionSearchNames')
    .withSearchIndex('by_fragment', q => {
      const base = q.search('fragments', query).eq('userId', ctx.userId)
      return key === 'participant'
        ? base.eq('scope', 'participant')
        : base.eq('kind', key)
    }).take(MAX_KEYS + 1)
}

function oversizeNames(ctx: AuthQueryCtx, key: SessionSearchClause['key']) {
  if (key === 'folder') return Promise.resolve([])
  return ctx.db.query('sessionSearchNames')
    .withIndex('by_oversize', q => {
      const base = q.eq('userId', ctx.userId).eq('oversize', true)
      return key === 'participant' ? base : base.eq('kind', key)
    }).take(MAX_KEYS + 1)
}

async function nameLookups(ctx: AuthQueryCtx, clause: SessionSearchClause) {
  const { key, values } = clause
  if (values.length > MAX_KEYS) return null

  const queries = [...new Set(values.map(nameQuery))]
  const [matched, oversized] = await Promise.all([
    Promise.all(queries.map(query => searchNames(ctx, key, query))),
    oversizeNames(ctx, key),
  ])

  const keys = new Set<string>()
  for (const names of [...matched, oversized]) {
    if (names.length > MAX_KEYS) return null
    for (const name of names) keys.add(name.key)
    if (keys.size > MAX_KEYS) return null
  }
  if (key === 'folder' && !await expandFolders(ctx, keys)) return null

  return Array.from(keys, exact)
}

function readStream(
  ctx: AuthQueryCtx,
  { field, value }: Lookup,
  opts: PaginationOptions,
  limit: number,
  userHidden?: boolean,
) {
  return ctx.db.query('sessionSearchEntries')
    .withIndex(`by_${field}`, q => {
      const scope = q.eq('userId', ctx.userId).eq('userHidden', userHidden)
      const match = scope.eq(field, value)
      const lower = opts.endCursor ? match.gte('position', opts.endCursor) : match
      return opts.cursor ? lower.lt('position', opts.cursor) : lower
    }).order('desc').take(limit + 1)
}

async function readKeys(
  ctx: AuthQueryCtx,
  keys: Lookup[],
  args: ListSessionsArgs,
  limit: number,
) {
  const streams = keys.map(key => readStream(ctx, key, args.paginationOpts, limit))
  if (args.showHidden) {
    for (const key of keys) {
      streams.push(readStream(ctx, key, args.paginationOpts, limit, true))
    }
  }
  return (await Promise.all(streams)).flat()
}

function rankRows(rows: Entry[], limit: number): RankedRows {
  const unique = new Map<string, Entry>()
  for (const row of rows) {
    if (!unique.has(row.sessionId)) unique.set(row.sessionId, row)
  }
  const ordered = [...unique.values()].sort((a, b) => a.position < b.position ? 1 : -1)
  return {
    ordered,
    exhausted: ordered.length <= limit,
    cutoff: ordered[limit - 1]?.position ?? '',
  }
}

function isBetterCandidateSet(current: RankedRows, alternative: RankedRows) {
  if (alternative.exhausted !== current.exhausted) return alternative.exhausted
  if (alternative.exhausted) {
    return alternative.ordered.length < current.ordered.length
  }
  // Both filled the candidate budget: an older cutoff covers a wider time range.
  return alternative.cutoff < current.cutoff
}

/** Try additional required clauses when the first fills the candidate budget. */
async function selectRows(
  ctx: AuthQueryCtx,
  search: SessionSearch,
  args: ListSessionsArgs,
  limit: number,
) {
  const title = titleLookup(search.text)
  let best = title
    ? rankRows(await readKeys(ctx, [title], args, limit), limit)
    : null
  for (const clause of search.clauses.slice(0, 2)) {
    if (best?.exhausted) break
    const keys = await nameLookups(ctx, clause)
    if (!keys) continue
    const alternative = rankRows(await readKeys(ctx, keys, args, limit), limit)
    if (!best || isBetterCandidateSet(best, alternative)) best = alternative
  }
  return best ? best.ordered : readKeys(ctx, [exact('all')], args, limit)
}

async function candidates(
  ctx: AuthQueryCtx,
  search: SessionSearch,
  args: ListSessionsArgs,
) {
  const limit = Math.max(1, Math.min(args.paginationOpts.numItems, MAX_CANDIDATES))
  const [rows, overflow] = await Promise.all([
    selectRows(ctx, search, args, limit),
    readKeys(ctx, [exact('overflow')], args, limit),
  ])
  const unique = new Map([...rows, ...overflow].map(row => [row.sessionId, row]))
  const ordered = [...unique.values()].sort((a, b) => a.position < b.position ? 1 : -1)
  return { rows: ordered.slice(0, limit), more: ordered.length > limit }
}

async function visibleMembers(ctx: AuthQueryCtx, rows: Entry[], showHidden?: boolean) {
  const members = await Promise.all(rows.map(row => ctx.db.get(row.membershipId)))
  return members.filter((member, i): member is Doc<'userSessions'> =>
    member?.userId === ctx.userId && member.sessionId === rows[i]!.sessionId
    && !member.hidden && (showHidden || !member.userHidden)
  )
}

/** Resume after the last examined candidate, including on an empty result page. */
export async function searchCandidates(
  ctx: AuthQueryCtx,
  search: SessionSearch,
  args: ListSessionsArgs,
): Promise<PaginationResult<Doc<'userSessions'>>> {
  const opts = args.paginationOpts
  if (
    (opts.cursor && !isSearchCursor(opts.cursor))
    || (opts.endCursor && !isSearchCursor(opts.endCursor))
  ) error('InvalidCursor: invalid search cursor', 400)

  if (search.text && !titleWords(search.text).length) {
    return { page: [], isDone: true, continueCursor: '' }
  }

  const { rows, more } = await candidates(ctx, search, args)
  const cursor = rows.at(-1)?.position ?? ''

  // A previously loaded, bounded range may have grown after a live update.
  if (opts.endCursor && more) {
    return {
      page: [],
      isDone: false,
      continueCursor: opts.endCursor,
      splitCursor: cursor,
      pageStatus: 'SplitRequired',
    }
  }

  return {
    page: await visibleMembers(ctx, rows, args.showHidden),
    isDone: !more && !opts.endCursor,
    continueCursor: opts.endCursor ?? cursor,
  }
}
