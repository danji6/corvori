/// <reference types="bun-types" />
import { completePath, listDirectories } from '@cv/sidecar/mcp/workspace/browser'
import { createDirectory, deleteEntry, renameEntry } from '@cv/sidecar/mcp/workspace/browser-mutations'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

let rootDir: string

beforeEach(async () => {
  const raw = await mkdtemp(path.join(tmpdir(), 'corvori-browser-test-'))
  rootDir = await realpath(raw)
  await mkdir(path.join(rootDir, 'alpha'))
  await mkdir(path.join(rootDir, 'beta'))
  await mkdir(path.join(rootDir, '.hidden-dir'))
  await writeFile(path.join(rootDir, 'notes.txt'), 'hello')
  await writeFile(path.join(rootDir, 'config.json'), '{}')
  await writeFile(path.join(rootDir, '.secret'), 'shh')
})

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true })
})

describe('listDirectories', () => {
  test('lists only visible directories by default and includes symlinked folders', async () => {
    await symlink(path.join(rootDir, 'beta'), path.join(rootDir, 'beta-link'))
    const result = await listDirectories({ path: rootDir })
    expect(result.entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ['alpha', 'directory'],
      ['beta', 'directory'],
      ['beta-link', 'directory'],
    ])
  })

  test('includes files and applies extension filters when requested', async () => {
    const all = await listDirectories({
      path: rootDir,
      includeFiles: true,
    })
    expect(all.entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ['alpha', 'directory'],
      ['beta', 'directory'],
      ['config.json', 'file'],
      ['notes.txt', 'file'],
    ])

    const jsonOnly = await listDirectories({
      path: rootDir,
      includeFiles: true,
      extensions: ['json'],
    })
    expect(jsonOnly.entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ['alpha', 'directory'],
      ['beta', 'directory'],
      ['config.json', 'file'],
    ])
  })

  test('lists parent directory and sets selectedPath when given a file path', async () => {
    const filePath = path.join(rootDir, 'config.json')
    const result = await listDirectories({
      path: filePath,
      includeFiles: true,
    })
    expect(result.selectedPath).toEndWith('/config.json')
    expect(result.entries.some((entry) => entry.name === 'config.json')).toBe(
      true,
    )
  })
})

describe('completePath', () => {
  test('ranks prefix matches first, reveals dotfiles on leading dot, and never throws on missing dirs', async () => {
    await mkdir(path.join(rootDir, 'my-alpha'))
    const match = await completePath({
      query: `${rootDir}/al`,
      includeFiles: false,
    })
    expect(match.entries.map((entry) => entry.name)).toEqual([
      'alpha',
      'my-alpha',
    ])

    const dotMatch = await completePath({
      query: `${rootDir}/.h`,
      showHidden: false,
    })
    expect(dotMatch.entries.map((entry) => entry.name)).toEqual(['.hidden-dir'])

    const missing = await completePath({
      query: `${rootDir}/does-not-exist/foo`,
    })
    expect(missing.entries).toEqual([])
  })
})

describe('browser filesystem mutations', () => {
  test('creates, renames, and deletes folders and files with collision guards', async () => {
    const created = await createDirectory({
      parentPath: rootDir,
      name: 'gamma',
    })
    expect(created.name).toBe('gamma')
    expect(created.kind).toBe('directory')
    expect((await stat(path.join(rootDir, 'gamma'))).isDirectory()).toBe(true)

    await expect(
      createDirectory({ parentPath: rootDir, name: 'gamma' }),
    ).rejects.toThrow()
    await expect(
      createDirectory({ parentPath: rootDir, name: '../escape' }),
    ).rejects.toThrow('Name cannot contain path separators')

    const renamed = await renameEntry({
      path: path.join(rootDir, 'gamma'),
      newName: 'delta',
    })
    expect(renamed.name).toBe('delta')
    expect((await stat(path.join(rootDir, 'delta'))).isDirectory()).toBe(true)

    await expect(
      renameEntry({
        path: path.join(rootDir, 'delta'),
        newName: 'alpha',
      }),
    ).rejects.toThrow(/already exists/i)

    await writeFile(path.join(rootDir, 'delta', 'nested.txt'), 'nested')
    await deleteEntry({ path: path.join(rootDir, 'delta') })
    await expect(stat(path.join(rootDir, 'delta'))).rejects.toThrow()
  })

  test('refuses deleting filesystem root or OS home directory', async () => {
    await expect(deleteEntry({ path: path.parse(rootDir).root })).rejects.toThrow(
      /filesystem root/i,
    )
    await expect(deleteEntry({ path: homedir() })).rejects.toThrow(
      /home directory/i,
    )
    await expect(deleteEntry({ path: '~' })).rejects.toThrow(/home directory/i)
  })
})
