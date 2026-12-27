import { type FileBrowserEntry, type FileEntryKind, validateEntryName } from '@cv/core/fs/browser'
import { lstat, mkdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'

import { assertInside, collapseHome, expandHome } from './paths'

export const createDirectorySchema = z.object({
  parentPath: z.string().min(1),
  name: z.string().min(1),
})

export const renameEntrySchema = z.object({
  path: z.string().min(1),
  newName: z.string().min(1),
})

export const deleteEntrySchema = z.object({
  path: z.string().min(1),
})

/** Throw a validation error if `name` is not a single valid filename segment. */
function assertValidEntryName(raw: string): string {
  const error = validateEntryName(raw)
  if (error) throw new Error(error)
  return raw.trim()
}

/** Classify an existing entry by path, following symlinks for kind reporting. */
async function entryKind(entryPath: string): Promise<FileEntryKind> {
  const linkStat = await lstat(entryPath)
  if (linkStat.isDirectory()) return 'directory'
  if (linkStat.isSymbolicLink()) {
    try {
      const target = await stat(entryPath)
      return target.isDirectory() ? 'directory' : 'file'
    } catch {
      return 'file'
    }
  }
  return 'file'
}

/** Create a new folder directly inside `parentPath`. */
export async function createDirectory(
  input: z.infer<typeof createDirectorySchema>,
): Promise<FileBrowserEntry> {
  const name = assertValidEntryName(input.name)
  const parent = await realpath(path.resolve(expandHome(input.parentPath)))
  const parentStat = await stat(parent)
  if (!parentStat.isDirectory()) {
    throw new Error('ENOTDIR: Parent path is not a directory')
  }

  const target = path.join(parent, name)
  assertInside(parent, target)
  if (path.dirname(target) !== parent) {
    throw new Error('Name cannot contain path separators')
  }

  await mkdir(target, { recursive: false })
  return { name, path: collapseHome(target), kind: 'directory' }
}

/** Rename a file or folder within its parent directory without overwriting another entry. */
export async function renameEntry(
  input: z.infer<typeof renameEntrySchema>,
): Promise<FileBrowserEntry> {
  const newName = assertValidEntryName(input.newName)
  const resolved = path.resolve(expandHome(input.path))
  const parentRaw = path.dirname(resolved)
  if (parentRaw === resolved) {
    throw new Error('Cannot rename the filesystem root')
  }

  const parent = await realpath(parentRaw)
  const source = path.join(parent, path.basename(resolved))
  const sourceStat = await lstat(source)
  const destination = path.join(parent, newName)
  assertInside(parent, destination)

  const kind = await entryKind(source)
  if (source === destination) {
    return { name: newName, path: collapseHome(destination), kind }
  }

  await assertDestinationAvailable(sourceStat, destination)
  await rename(source, destination)
  return { name: newName, path: collapseHome(destination), kind }
}

/** Prevent silent POSIX overwrites while still allowing case-only renames on case-insensitive disks. */
async function assertDestinationAvailable(
  sourceStat: Awaited<ReturnType<typeof lstat>>,
  destination: string,
) {
  try {
    const destStat = await lstat(destination)
    const sameInode = destStat.ino !== 0
      && destStat.ino === sourceStat.ino
      && destStat.dev === sourceStat.dev
    if (!sameInode) {
      throw new Error('EEXIST: An item with that name already exists')
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return
    throw err
  }
}

/** Permanently delete a file, symlink, or directory (recursively), guarding system roots. */
export async function deleteEntry(
  input: z.infer<typeof deleteEntrySchema>,
): Promise<{ deleted: string }> {
  const resolved = path.resolve(expandHome(input.path))
  const parentRaw = path.dirname(resolved)
  if (parentRaw === resolved) {
    throw new Error('Cannot delete the filesystem root')
  }

  const parent = await realpath(parentRaw)
  const target = path.join(parent, path.basename(resolved))
  const linkStat = await lstat(target)

  const homeReal = await realpath(homedir()).catch(() => path.resolve(homedir()))
  const canonical = linkStat.isSymbolicLink()
    ? target
    : await realpath(target)

  if (path.dirname(canonical) === canonical) {
    throw new Error('Cannot delete the filesystem root')
  }
  if (canonical === homeReal) {
    throw new Error('Cannot delete the home directory')
  }

  await rm(target, { recursive: true, force: false })
  return { deleted: collapseHome(target) }
}
