import { profilePaths, regularProfile } from '@cv/core/profile'
import { defaultProfileRoot, identityName, locateProfile, locatorName, markProfileInitialized, readLocation } from '@cv/core/profile-location'
import { containsPath, planProfileMove, type ProfileMove } from '@cv/core/profile-move'
import { privateShellPaths } from '@cv/sidecar/shell/sandbox/private-paths'
import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { developmentProfile } from '~/scripts/desktop/dev'
import { checkCompatibility } from '~/scripts/runner/compatibility'
import { assertCurrentProfile, getConfig, parseRunnerOptions, profileFor } from '~/scripts/runner/config'
import { loadEnvFile } from '~/scripts/runner/env-file'
import { lockProfile, ProfileBusy } from '~/scripts/runner/lock'
import { moveProfile, removePreviousProfile } from '~/scripts/runner/profile-migration'

const env = { ...process.env }
const credentials = 'INSTANCE_SECRET=test-instance\nBETTER_AUTH_SECRET=test-auth\n'
let root: string
let source: string
let drive: string
let plan: ProfileMove

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'profile-migration-')))
  process.env.HOME = root
  process.env.LOCALAPPDATA = root
  process.env.XDG_CONFIG_HOME = root
  delete process.env.CORVORI_PROFILE_DIR
  delete process.env.CHAT_DATA_DIR
  delete process.env.INSTANCE_SECRET
  delete process.env.BETTER_AUTH_SECRET
  source = defaultProfileRoot()
  if (!containsPath(root, source)) throw new Error('Expected an isolated profile.')
  drive = join(root, 'second drive')
  mkdirSync(drive)
  for (const dir of ['data', 'desktop', 'provider-auth']) {
    mkdirSync(join(source, dir), { recursive: true })
  }
  writeFileSync(join(source, '.env.local'), credentials)
  writeFileSync(join(source, 'provider-auth', 'test'), 'credential')
  writeFileSync(join(source, 'desktop', 'state'), 'local session')
  writeFileSync(join(source, 'settings.json'), '{"tray":false}')
  const db = new Database(join(source, 'data/convex.sqlite3'))
  db.exec('CREATE TABLE messages (text TEXT)')
  db.close()
  plan = await planProfileMove(source, drive)
})

afterEach(() => {
  process.env = { ...env }
  rmSync(root, { recursive: true, force: true })
})

test('selects matching Electron and runner profiles in desktop dev mode', () => {
  const checkout = developmentProfile([])
  expect(checkout.directory).toBe(profileFor('dev').dataDir)
  expect(parseRunnerOptions(['dev', checkout.flag]).profile).toBe('dev')

  const regular = developmentProfile(['--profile=default'])
  expect(regular.directory).toBeUndefined()
  expect(parseRunnerOptions(['dev', regular.flag]).profile).toBe('default')

  process.env.CORVORI_PROFILE_DIR = drive
  expect(developmentProfile(['--profile', 'default']).directory).toBe(drive)
  expect(developmentProfile(['--profile=dev'])).toEqual(checkout)
})

test('relocates the full profile and only removes originals after confirmation', async () => {
  const dev = profileFor('dev')
  const old = getConfig('start')
  await moveProfile(plan)
  expect(() => assertCurrentProfile(old, old.envFile)).toThrow('profile changed')
  const moved = profilePaths()
  expect(moved.root).toBe(plan.target)
  const hidden = await privateShellPaths([root])
  expect(hidden).toContain(source)
  expect(hidden).toContain(plan.target)
  expect(profileFor('dev')).toEqual(dev)
  expect(readFileSync(moved.envFile, 'utf8')).toBe(credentials)
  expect(readFileSync(moved.settings, 'utf8')).toBe('{"tray":false}')
  expect(readFileSync(join(moved.authDir, 'test'), 'utf8')).toBe('credential')
  expect(readFileSync(join(moved.root, 'desktop/state'), 'utf8')).toBe('local session')
  expect(existsSync(join(source, '.env.local'))).toBe(true)
  await loadEnvFile(profileFor('start').envFile)
  const config = getConfig('start')
  expect(config.instanceSecret).toBe('test-instance')
  checkCompatibility(config)
  await removePreviousProfile(readLocation()!.id)
  expect(existsSync(join(source, '.env.local'))).toBe(false)
  expect(existsSync(join(source, locatorName))).toBe(true)
  expect(regularProfile()).toBe(moved.root)
  checkCompatibility(getConfig('start'))
})

test('fails closed until the matching profile is available again', async () => {
  await moveProfile(plan)
  const other = join(root, 'remounted')
  renameSync(plan.target, other)
  expect(() => getConfig('start')).toThrow('Profile unavailable')
  expect(existsSync(plan.target)).toBe(false)
  mkdirSync(plan.target)
  expect(() => regularProfile()).toThrow('Profile unavailable')
  writeFileSync(join(plan.target, identityName), '{"id":"other"}')
  expect(() => locateProfile(plan.target)).toThrow('Profile unavailable')
  expect(() => locateProfile(source)).toThrow('Profile unavailable')
  locateProfile(other)
  expect(regularProfile()).toBe(other)
  rmSync(join(other, '.env.local'))
  expect(() => regularProfile()).toThrow('Profile unavailable')
  process.env.CORVORI_PROFILE_DIR = source
  expect(regularProfile()).toBe(source)
  await expect(moveProfile(plan)).rejects.toThrow('externally managed')
})

test('accepts an empty profile folder selected directly or through its parent', async () => {
  mkdirSync(plan.target)
  const direct = await planProfileMove(source, plan.target)
  expect(direct.target).toBe(plan.target)
  // Free disk space from statfs can shift between calls under concurrent I/O.
  const viaParent = await planProfileMove(source, drive)
  const { available: directAvailable, ...directPlan } = direct
  const { available: parentAvailable, ...parentPlan } = viaParent
  expect(parentPlan).toEqual(directPlan)
  expect(directAvailable).toBeGreaterThanOrEqual(directPlan.size)
  expect(parentAvailable).toBeGreaterThanOrEqual(parentPlan.size)
  await moveProfile(direct)
  expect(regularProfile()).toBe(plan.target)
  expect(readFileSync(profilePaths().envFile, 'utf8')).toBe(credentials)
})

test('refuses occupied folders, files and links before restarting', async () => {
  mkdirSync(plan.target)
  writeFileSync(join(plan.target, '.hidden'), 'keep')
  await expect(planProfileMove(source, plan.target)).rejects.toThrow('not empty')
  await expect(planProfileMove(source, drive)).rejects.toThrow('not empty')
  renameSync(plan.target, plan.target + '-saved')
  writeFileSync(plan.target, 'file')
  await expect(planProfileMove(source, drive)).rejects.toThrow('regular folder')
  rmSync(plan.target)
  symlinkSync(source, plan.target, 'junction')
  await expect(planProfileMove(source, plan.target)).rejects.toThrow('regular folder')
})

test('preserves a file added to an approved empty folder during copying', async () => {
  mkdirSync(plan.target)
  const direct = await planProfileMove(source, plan.target)
  const file = join(plan.target, 'new')
  await expect(moveProfile(direct, () => {
    writeFileSync(file, 'keep')
  })).rejects.toThrow('not empty')
  expect(readFileSync(file, 'utf8')).toBe('keep')
  expect(regularProfile()).toBe(source)
})

test('refuses overlap, changed destinations and active writers', async () => {
  await expect(planProfileMove(source, source)).rejects.toThrow('outside')
  const lock = lockProfile(join(source, 'data'))
  try {
    await expect(moveProfile(plan)).rejects.toThrow(ProfileBusy)
  } finally {
    lock.release()
  }
  mkdirSync(plan.target)
  await expect(moveProfile(plan)).rejects.toThrow('drive or directory changed')
  const direct = await planProfileMove(source, plan.target)
  renameSync(plan.target, plan.target + '-original')
  mkdirSync(plan.target)
  await expect(moveProfile(direct)).rejects.toThrow('drive or directory changed')
  renameSync(drive, drive + '-disconnected')
  mkdirSync(drive)
  await expect(moveProfile(plan)).rejects.toThrow('drive or directory changed')
  expect(regularProfile()).toBe(source)
})

test('leaves the source selected after an interrupted copy or missing identity', async () => {
  await expect(moveProfile(plan, () => {
    throw new Error('cancel')
  })).rejects.toThrow('cancel')
  expect(regularProfile()).toBe(source)
  expect(existsSync(plan.target)).toBe(false)
  writeFileSync(join(source, '.env.local'), 'CHAT_DATA_DIR=other')
  await expect(moveProfile(plan)).rejects.toThrow('externally managed')
  rmSync(join(source, '.env.local'))
  await expect(moveProfile(plan)).rejects.toThrow('Missing database identity')
  expect(readLocation()).toBeUndefined()
})

test('preserves the backup if its contents changed after the move', async () => {
  await moveProfile(plan)
  writeFileSync(join(source, 'new'), 'new data')
  await expect(removePreviousProfile(readLocation()!.id)).rejects.toThrow('changed')
  expect(existsSync(join(source, '.env.local'))).toBe(true)
  expect(regularProfile()).toBe(plan.target)
})

test('requires the database after first local use of a relocated remote profile', async () => {
  rmSync(join(source, 'data/convex.sqlite3'))
  rmSync(join(source, '.env.local'))
  await moveProfile(plan)
  const moved = profilePaths()
  writeFileSync(moved.envFile, credentials)
  const file = join(moved.dataDir, 'convex.sqlite3')
  writeFileSync(file, 'initialized')
  markProfileInitialized(moved.dataDir)
  rmSync(file)
  expect(() => regularProfile()).toThrow('Profile unavailable')
})
