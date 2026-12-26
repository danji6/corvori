import { type BigIntStats, constants } from 'node:fs'
import { access, lstat, readdir, realpath, stat, statfs } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { APP_NAME } from './const'
import { identityName, locatorName, managedLocation, moveName } from './profile-location'

export const maintenanceName = '.profile-maintenance'

export type ProfileMove = {
  source: string
  target: string
  parentId: string
  targetId?: string
}

const excluded = new Set([
  locatorName,
  moveName,
  maintenanceName,
  identityName,
  'data.lock',
  'data.owner.json',
  'data.lock-journal',
])

export async function profileEntries(root: string) {
  return (await readdir(root)).filter(name => !excluded.has(name)).sort()
}

export function containsPath(parent: string, child: string) {
  const part = relative(parent, child)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

async function entrySize(path: string): Promise<number> {
  // Chromium can remove cache files during the initial size estimate.
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!entry) return 0
  if (entry.isFile()) return entry.size
  if (!entry.isDirectory()) return 0
  let size = 0
  for (const name of await readdir(path)) size += await entrySize(join(path, name))
  return size
}

function directoryId({ dev, ino }: BigIntStats) {
  return `${dev}:${ino}`
}

function isProfileName(name: string) {
  return name.toLowerCase() === APP_NAME.toLowerCase()
}

async function emptyTargetId(target: string, parent: BigIntStats) {
  const entry = await lstat(target, { bigint: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  if (!entry) return
  if (!entry.isDirectory() || entry.dev !== parent.dev) {
    throw new Error(`Choose a regular folder for ${APP_NAME}. Cannot use ${target}.`)
  }
  if ((await readdir(target)).length) {
    throw new Error(
      `${target} is not empty. Choose another location to keep those files safe.`,
    )
  }
  await access(target, constants.W_OK)
  return directoryId(entry)
}

async function inspectDestination(source: string, target: string) {
  const directory = dirname(target)
  if (!isProfileName(basename(target)) || await realpath(directory) !== directory) {
    throw new Error('Invalid profile destination. Please select it again.')
  }
  if (containsPath(source, target) || containsPath(target, source)) {
    throw new Error('Choose a location outside the current profile.')
  }
  const parent = await stat(directory, { bigint: true })
  await access(directory, constants.W_OK)
  const targetId = await emptyTargetId(target, parent)
  return { parentId: directoryId(parent), targetId }
}

/** Recheck both the drive and the approved empty folder before copying and publishing. */
export async function validateDestination(move: ProfileMove) {
  const { parentId, targetId } = await inspectDestination(move.source, move.target)
  if (move.parentId !== parentId || move.targetId !== targetId) {
    throw new Error('The selected drive or directory changed. Please select it again.')
  }
}

export async function profileMoveSize({ source, target }: ProfileMove) {
  let size = 0
  for (const name of await profileEntries(source)) {
    size += await entrySize(join(source, name))
  }
  const { bavail, bsize } = await statfs(dirname(target))
  const available = bavail * bsize
  if (size > available) throw new Error('The selected drive has insufficient space.')
  return { size, available }
}

/** Accept either an empty Corvori folder or the parent where it should be created. */
export async function planProfileMove(root: string, selection: string) {
  if (managedLocation()) throw new Error('The profile location is externally managed.')
  const source = await realpath(root)
  const name = basename(selection)
  const target = isProfileName(name)
    ? join(await realpath(dirname(selection)), name)
    : join(await realpath(selection), APP_NAME)
  const move = { source, target, ...await inspectDestination(source, target) }
  return { ...move, ...await profileMoveSize(move) }
}
