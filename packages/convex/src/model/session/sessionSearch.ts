import { matchesSessionSearch, type SessionSearchClause } from '@cv/core/session-search/filters'

import type { Doc, Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import type { ListSessionsArgs } from '../../validators/sessions'
import { readFolderTrail } from './folderTree'
import type { SessionListItem } from './types'

export type FolderTrailReader = (
  id: Id<'sessionFolders'>,
) => Promise<Doc<'sessionFolders'>[] | null>

/** Pages searches and Recents by activity before applying search filters. */
export function sessionListQuery(
  ctx: AuthQueryCtx,
  args: ListSessionsArgs,
) {
  const rows = ctx.db.query('userSessions')
  if (args.groupKey === 'recents' || args.search?.trim()) {
    if (args.showHidden) {
      return rows
        .withIndex('by_userId_hidden_lastMessageAt',
          (q) => q.eq('userId', ctx.userId).eq('hidden', undefined))
        .order('desc')
    }
    return rows
      .withIndex('by_userId_hidden_userHidden_lastMessageAt', (q) =>
        q
          .eq('userId', ctx.userId)
          .eq('hidden', undefined)
          .eq('userHidden', undefined))
      .order('desc')
  }
  const groupKey = args.groupKey ?? 'ungrouped'
  if (args.showHidden) {
    return rows
      .withIndex('by_user_group_activity', (q) =>
        q
          .eq('userId', ctx.userId)
          .eq('hidden', undefined)
          .eq('groupKey', groupKey))
      .order('desc')
  }
  return rows
    .withIndex('by_user_group_userHidden_activity', (q) =>
      q
        .eq('userId', ctx.userId)
        .eq('hidden', undefined)
        .eq('groupKey', groupKey)
        .eq('userHidden', undefined))
    .order('desc')
}

function titleWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

/** Match complete words and allow a prefix on the final word as users type. */
export function sessionTitleMatcher(text: string) {
  const terms = titleWords(text)
  const prefix = terms.pop()

  return (row: Doc<'userSessions'>) => {
    if (!text) return true
    if (!prefix || !row.title) return false
    const words = titleWords(row.title)
    return words.some((word) => word.startsWith(prefix))
      && terms.every((term) => words.includes(term))
  }
}

/** Resolves personal folder ancestry once per query, without storing search data. */
export async function sessionSearchMatcher(
  ctx: AuthQueryCtx,
  clauses: SessionSearchClause[],
  readTrail?: FolderTrailReader,
) {
  const needsFolders = clauses.some((clause) => clause.key === 'folder')
  const namesByFolder = new Map<string, Promise<string[]>>()

  async function folderNames(id?: Id<'sessionFolders'>) {
    if (!needsFolders || !id) return []
    let names = namesByFolder.get(id)
    if (!names) {
      const trailPromise = readTrail
        ? readTrail(id)
        : readFolderTrail(ctx, id, ctx.userId)
      names = trailPromise.then((trail) => (trail ?? []).map((folder) => folder.name))
      namesByFolder.set(id, names)
    }
    return names
  }

  return async (item: SessionListItem) =>
    matchesSessionSearch(clauses, {
      folderNames: await folderNames(
        item.folderId as Id<'sessionFolders'> | undefined,
      ),
      participants: item.participants,
    })
}
