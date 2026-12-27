import { type FileBrowserEntry, type FileBrowserListing, type FileEntryKind, matchesExtension, normalizeExtensions, type PathCompletionResult, splitPathForCompletion } from '@cv/core/fs/browser'
import type { Dirent } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import { collapseHome, expandHome } from './paths'

const MAX_LISTING_ENTRIES = 1_000
const DEFAULT_COMPLETION_LIMIT = 50

export const listDirectoriesSchema = z.object({
  path: z.string().optional(),
  showHidden: z.boolean().optional(),
  includeFiles: z.boolean().optional(),
  extensions: z.array(z.string()).optional(),
})

export const completePathSchema = z.object({
  query: z.string(),
  showHidden: z.boolean().optional(),
  includeFiles: z.boolean().optional(),
  extensions: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(100).optional(),
})

export type DirectoryListing = FileBrowserListing

/** Classify a directory entry, following symlinks to determine their target kind. */
async function classifyEntry(
  root: string,
  entry: Dirent,
): Promise<FileEntryKind | null> {
  if (entry.isDirectory()) return 'directory'
  if (entry.isFile()) return 'file'
  if (!entry.isSymbolicLink()) return null
  try {
    const target = await stat(path.join(root, entry.name))
    if (target.isDirectory()) return 'directory'
    if (target.isFile()) return 'file'
    return null
  } catch {
    return null
  }
}

/** Read and classify entries in `root`, filtering by visibility, kind, and extensions. */
async function readClassifiedEntries(
  root: string,
  options: {
    showHidden: boolean
    includeFiles: boolean
    extensions: readonly string[]
  },
): Promise<FileBrowserEntry[]> {
  const dirents = await readdir(root, { withFileTypes: true })
  const visible = dirents.filter(
    (entry) => options.showHidden || !entry.name.startsWith('.'),
  )
  const classified = await Promise.all(
    visible.map(async (entry) => ({
      name: entry.name,
      kind: await classifyEntry(root, entry),
    })),
  )

  const entries: FileBrowserEntry[] = []
  for (const item of classified) {
    if (!item.kind) continue
    if (item.kind === 'file') {
      if (!options.includeFiles) continue
      if (!matchesExtension(item.name, options.extensions)) continue
    }
    entries.push({
      name: item.name,
      path: collapseHome(path.join(root, item.name)),
      kind: item.kind,
    })
  }
  return entries
}

/** Sort directories before files, then alphabetically by name. */
function compareEntries(a: FileBrowserEntry, b: FileBrowserEntry): number {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
  return a.name.localeCompare(b.name)
}

/** List directories (and optionally files) inside the requested path. */
export async function listDirectories(
  input: z.infer<typeof listDirectoriesSchema>,
): Promise<FileBrowserListing> {
  const current = await realpath(
    path.resolve(expandHome(input.path ?? process.cwd())),
  )
  const currentStat = await stat(current)
  const isFile = !currentStat.isDirectory()
  const root = isFile ? path.dirname(current) : current
  const parent = path.dirname(root)
  const extensions = normalizeExtensions(input.extensions)

  const allEntries = await readClassifiedEntries(root, {
    showHidden: Boolean(input.showHidden),
    includeFiles: Boolean(input.includeFiles),
    extensions,
  })
  allEntries.sort(compareEntries)

  const truncated = allEntries.length > MAX_LISTING_ENTRIES
  return {
    path: collapseHome(root),
    parent: parent === root ? undefined : collapseHome(parent),
    entries: truncated ? allEntries.slice(0, MAX_LISTING_ENTRIES) : allEntries,
    selectedPath: isFile ? collapseHome(current) : undefined,
    truncated: truncated || undefined,
  }
}

/** Return bounded filesystem path completions for a typed address bar query. */
export async function completePath(
  input: z.infer<typeof completePathSchema>,
): Promise<PathCompletionResult> {
  const split = splitPathForCompletion(input.query)
  if (!split) return { query: input.query, parentPath: '', entries: [] }

  let root: string
  try {
    root = await realpath(path.resolve(expandHome(split.dir)))
    const rootStat = await stat(root)
    if (!rootStat.isDirectory()) {
      return { query: input.query, parentPath: '', entries: [] }
    }
  } catch {
    return { query: input.query, parentPath: '', entries: [] }
  }

  const showHidden = Boolean(input.showHidden) || split.prefix.startsWith('.')
  const extensions = normalizeExtensions(input.extensions)
  let entries: FileBrowserEntry[]
  try {
    entries = await readClassifiedEntries(root, {
      showHidden,
      includeFiles: Boolean(input.includeFiles),
      extensions,
    })
  } catch {
    return { query: input.query, parentPath: collapseHome(root), entries: [] }
  }

  const needle = split.prefix.toLowerCase()
  const matched = needle
    ? entries.filter((entry) => entry.name.toLowerCase().includes(needle))
    : entries

  matched.sort((a, b) => {
    if (needle) {
      const aStarts = a.name.toLowerCase().startsWith(needle)
      const bStarts = b.name.toLowerCase().startsWith(needle)
      if (aStarts !== bStarts) return aStarts ? -1 : 1
    }
    return compareEntries(a, b)
  })

  const limit = input.limit ?? DEFAULT_COMPLETION_LIMIT
  return {
    query: input.query,
    parentPath: collapseHome(root),
    entries: matched.slice(0, limit),
  }
}
