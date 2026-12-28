import { matchesSessionSearch, type SessionSearchClause } from '@cv/core/session-search/filters'

import type { Doc, Id } from '../../_generated/dataModel'
import type { AuthQueryCtx } from '../../functions'
import type { ListSessionsArgs } from '../../validators/sessions'
import { readFolderTrail } from './folderTree'
import { titleWords } from './searchKeys'
import type { SessionListItem } from './types'

export type FolderTrailReader = (
  id: Id<'sessionFolders'>,
) => Promise<Doc<'sessionFolders'>[] | null>

/** Lists groups and Recents in activity order. */
export function sessionListQuery(
  ctx: AuthQueryCtx,
  args: ListSessionsArgs,
) {
  const rows = ctx.db.query('userSessions')
  if (args.groupKey === 'recents') {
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

/** Checks folder clauses before hydrating participants for a candidate row. */
export function folderSearchMatcher(
  ctx: AuthQueryCtx,
  clauses: SessionSearchClause[],
  readTrail?: FolderTrailReader,
) {
  const folderClauses = clauses.filter((clause) => clause.key === 'folder')
  if (!folderClauses.length) return null
  const namesByFolder = new Map<string, Promise<string[]>>()

  function folderNames(id?: Id<'sessionFolders'>) {
    if (!id) return Promise.resolve<string[]>([])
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

  return async (folderId?: Id<'sessionFolders'>) =>
    matchesSessionSearch(folderClauses, {
      folderNames: await folderNames(folderId),
      participants: [],
    })
}

/** Checks participant clauses against a hydrated session list item. */
export function participantSearchMatcher(clauses: SessionSearchClause[]) {
  const participantClauses = clauses.filter((clause) => clause.key !== 'folder')
  if (!participantClauses.length) return null
  return (item: SessionListItem) =>
    matchesSessionSearch(participantClauses, {
      folderNames: [],
      participants: item.participants,
    })
}
