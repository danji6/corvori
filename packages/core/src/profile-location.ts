import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { readJson, writeJson } from './atomic-json'
import { APP_NAME } from './const'

export type ProfileLocation = {
  path: string
  id: string
  database: boolean
  previous?: { path: string; fingerprint: string }
}

export const locatorName = 'profile.json'
export const identityName = '.corvori-profile.json'
export const moveName = '.profile-move.json'

export function managedLocation(env: NodeJS.ProcessEnv = process.env) {
  return !!(env.CORVORI_PROFILE_DIR || env.CHAT_DATA_DIR)
}

export function defaultProfileRoot() {
  const home = homedir()
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(home, 'AppData/Local'), APP_NAME)
  }
  if (process.platform === 'darwin') {
    return join(home, 'Library/Application Support', APP_NAME)
  }
  return resolve(process.env.XDG_CONFIG_HOME || join(home, '.config'), APP_NAME)
}

export function readLocation() {
  const file = join(defaultProfileRoot(), locatorName)
  const location = readJson<ProfileLocation>(file)
  if (location === undefined) return

  const previous = location?.previous
  const validBackup = previous === undefined || (previous
    && typeof previous.path === 'string' && isAbsolute(previous.path)
    && typeof previous.fingerprint === 'string')
  const valid = validBackup && location && typeof location.path === 'string'
    && isAbsolute(location.path) && typeof location.id === 'string'
    && location.id && typeof location.database === 'boolean'
  if (!valid) throw new Error(`Invalid profile location in ${file}`)

  return location
}

/** Refuse empty mount points, unrelated profiles and partial restores. */
export function checkLocation(location: ProfileLocation) {
  const root = location.path
  try {
    const marker = readJson<{ id: string }>(join(root, identityName))
    if (marker?.id !== location.id) throw new Error('Profile identity mismatch.')
    if (location.database) {
      for (const name of ['data/convex.sqlite3', '.env.local']) {
        const file = lstatSync(join(root, name))
        if (!file.isFile() || !file.size) throw new Error(`Missing ${name}`)
      }
    }
    accessSync(root, constants.R_OK | constants.W_OK)
  } catch (cause) {
    throw new Error(
      `Profile unavailable or incomplete at ${root}. Reconnect the drive or locate the profile in your settings.`,
      { cause },
    )
  }
  return root
}

export function saveLocation(location: ProfileLocation) {
  checkLocation(location)
  writeJson(join(defaultProfileRoot(), locatorName), location)
}

export function locateProfile(path: string) {
  const current = readLocation()
  if (!current) throw new Error('Missing profile location.')
  saveLocation({ ...current, path: realpathSync(path) })
}

/** Remember the first local startup of a previously remote-only profile. */
export function markProfileInitialized(dataDir: string) {
  if (managedLocation()) return
  const location = readLocation()
  if (!location || location.database || join(location.path, 'data') !== dataDir) return
  saveLocation({ ...location, database: true })
}
