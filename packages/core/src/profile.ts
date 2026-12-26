import { join, resolve } from 'node:path'
import { checkLocation, defaultProfileRoot, readLocation } from './profile-location'

export function regularProfile() {
  const override = process.env.CORVORI_PROFILE_DIR
  if (override) return resolve(override)
  const location = readLocation()
  return location ? checkLocation(location) : defaultProfileRoot()
}

export function profilePaths(devRoot?: string) {
  const root = devRoot ?? regularProfile()
  const dataDir = resolve(root, process.env.CHAT_DATA_DIR || (devRoot ? '.data' : 'data'))
  return {
    root,
    dataDir,
    envFile: join(root, '.env.local'),
    authDir: join(devRoot ? dataDir : root, 'provider-auth'),
    settings: join(root, 'settings.json'),
  }
}
