import { readJson, writeJson } from '@cv/core/atomic-json'
import { regularProfile } from '@cv/core/profile'
import { checkLocation, defaultProfileRoot, identityName, managedLocation, moveName, type ProfileLocation, readLocation, saveLocation } from '@cv/core/profile-location'
import { containsPath, type ProfileMove, profileMoveSize, validateDestination } from '@cv/core/profile-move'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { checkCompatibility } from './compatibility'
import { getConfig } from './config'
import { readEnvFile } from './env-file'
import { lockProfile } from './lock'
import { scanProfile } from './profile-copy'

async function validateSource(source: string) {
  const env = await readEnvFile(join(source, '.env.local'))
  if (managedLocation(env)) {
    throw new Error('The profile location is externally managed.')
  }
  const config = getConfig('start')
  checkCompatibility({
    ...config,
    instanceSecret: env.INSTANCE_SECRET,
    betterAuthSecret: env.BETTER_AUTH_SECRET,
  })
  return existsSync(join(config.dataDir, 'convex.sqlite3'))
}

async function publishProfile(
  move: ProfileMove,
  staging: string,
  location: ProfileLocation,
) {
  const { path, id } = location
  writeJson(join(staging, identityName), { id })
  checkLocation({ ...location, path: staging })
  await validateDestination(move)
  // Windows cannot rename a directory over an empty one.
  if (process.platform === 'win32' && move.targetId) await rmdir(path)
  await rename(staging, path)
  const lock = lockProfile(join(path, 'data'))
  try {
    saveLocation(location)
  } finally {
    lock.release()
  }
}

type Progress = (percent: number) => void

async function verifiedCopy(
  move: ProfileMove,
  staging: string,
  size: number,
  progress?: Progress,
) {
  let copied = 0
  const { fingerprint } = await scanProfile(move.source, {
    root: staging,
    progress(bytes) {
      copied += bytes
      progress?.(Math.floor(100 * copied / Math.max(1, size)))
    },
  })
  if ((await scanProfile(move.source)).fingerprint !== fingerprint) {
    throw new Error('The profile changed during the move. Please try again.')
  }
  return fingerprint
}

async function copyProfile(move: ProfileMove, progress?: Progress) {
  const { source, target } = move
  const database = await validateSource(source)
  await validateDestination(move)
  const { size } = await profileMoveSize(move)
  const staging = await mkdtemp(target + '.moving-')
  try {
    const fingerprint = await verifiedCopy(move, staging, size, progress)
    await publishProfile(move, staging, {
      path: target,
      id: randomUUID(),
      database,
      previous: { path: source, fingerprint },
    })
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

export async function moveProfile(
  move: ProfileMove,
  progress?: Progress,
) {
  if (managedLocation()) {
    throw new Error('The profile location is externally managed.')
  }
  const source = await realpath(regularProfile())
  if (source !== move.source) {
    throw new Error('The active profile changed.')
  }
  const lock = lockProfile(join(source, 'data'))
  try {
    await copyProfile(move, progress)
  } finally {
    lock.release()
  }
}

/** Only delete the entries verified at migration time, never the locator directory. */
export async function removePreviousProfile(id: string) {
  const location = readLocation()
  if (managedLocation() || !location?.previous || location.id !== id) {
    throw new Error('The profile changed. Cleanup cancelled.')
  }
  const current = await realpath(checkLocation(location))
  const { path, fingerprint } = location.previous
  const source = await realpath(path)
  if (path !== source || containsPath(source, current) || containsPath(current, source)) {
    throw new Error('Unsafe backup location. Cleanup cancelled.')
  }
  const lock = lockProfile(join(source, 'data'))
  try {
    const backup = await scanProfile(source)
    if (backup.fingerprint !== fingerprint) {
      throw new Error('The old profile has changed. Its files have been kept.')
    }
    checkLocation(location)
    for (const entry of backup.entries) await rm(join(source, entry), { recursive: true })
    saveLocation({ ...location, previous: undefined })
  } finally {
    lock.release()
  }
}

async function main() {
  const [action, id] = process.argv.slice(2)
  if (action === 'cleanup' && id) return removePreviousProfile(id)
  const file = join(defaultProfileRoot(), moveName)
  const move = readJson<ProfileMove>(file)
  if (action !== 'move' || !move) throw new Error('Missing move request.')
  let last = -1
  await moveProfile(move, percent => {
    if (percent !== last) process.send?.({ percent })
    last = percent
  })
}

if (import.meta.main) {
  try {
    await main()
    process.send?.({ done: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Profile operation failed.'
    process.send?.({ error: message })
    process.exitCode = 1
  }
  process.disconnect?.()
}
