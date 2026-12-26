import { profileEntries } from '@cv/core/profile-move'
import { createHash } from 'node:crypto'
import { constants, createReadStream, type Stats } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readdir, readlink, symlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'

type Copy = {
  root: string
  progress: (bytes: number) => void
}

async function checksum(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function copyVerified(from: string, to: string, stat: Stats) {
  await copyFile(from, to, constants.COPYFILE_EXCL)
  if (await checksum(from) !== await checksum(to)) {
    throw new Error('File verification failed. The original profile is unchanged.')
  }
  await chmod(to, stat.mode & 0o777)
  await utimes(to, stat.atime, stat.mtime)
}

const requiredDirectories = new Set(['data', 'desktop', 'desktop-dev', 'provider-auth'])

/** Record source metadata so a later cleanup cannot remove a changed backup. */
export async function scanProfile(source: string, copy?: Copy) {
  const fingerprint = createHash('sha256')
  const entries = await profileEntries(source)

  async function visit(name: string) {
    const path = join(source, name)
    const stat = await lstat(path)
    if (requiredDirectories.has(name) && !stat.isDirectory()) {
      throw new Error(`Expected a regular directory for ${name}.`)
    }
    const { ino, size, mode, mtimeMs, ctimeMs } = stat
    fingerprint.update(JSON.stringify([name, ino, size, mode, mtimeMs, ctimeMs]))
    const to = copy && join(copy.root, name)
    if (stat.isDirectory()) {
      if (to) await mkdir(to, { mode: 0o700 })
      for (const child of (await readdir(path)).sort()) await visit(join(name, child))
      if (to) await chmod(to, mode & 0o777)
    } else if (stat.isSymbolicLink()) {
      if (to) await symlink(await readlink(path), to)
    } else if (stat.isFile()) {
      if (to) await copyVerified(path, to, stat)
      copy?.progress(size)
    } else if (!stat.isSocket()) {
      throw new Error(`Unsupported file in profile at ${name}.`)
    }
  }

  for (const name of entries) await visit(name)
  return { entries, fingerprint: fingerprint.digest('hex') }
}
