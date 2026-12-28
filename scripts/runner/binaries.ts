import { existsSync } from 'node:fs'
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { extractTar, extractZip } from './archive'
import { executableName, type RunnerConfig } from './config'
import { fetchBytes } from './fetch'
import { output } from './processes'

export async function ensureConvexBinaries(
  config: RunnerConfig,
  signal?: AbortSignal,
) {
  await mkdir(config.binDir, { recursive: true })

  await ensureNode(config, signal)
  prependPath(dirname(config.nodeBinary))
  await ensureConvex(config, signal)
}

function assertProvided(path: string, variable: string) {
  if (!existsSync(path)) {
    throw new Error(`${variable} points at a missing file: ${path}`)
  }
}

async function ensureNode(config: RunnerConfig, signal?: AbortSignal) {
  if (!config.manageNodeBinary) {
    assertProvided(config.nodeBinary, 'NODE_BINARY')
    return
  }
  if (!(await hasPinnedNode(config, signal))) {
    await downloadNode(config, signal)
  }
}

async function ensureConvex(config: RunnerConfig, signal?: AbortSignal) {
  if (!config.manageConvexBinary) {
    assertProvided(config.convexBinary, 'CONVEX_BINARY')
    return
  }
  if (!(await hasPinnedConvex(config))) {
    await downloadBinary(config, signal)
  }
}

/**
 * A tag added beside the binary to keep track of its version. Needed because
 * we can't tell from the binary itself.
 */
function convexVersion(config: RunnerConfig) {
  return `${config.convexBinary}.version`
}

async function hasPinnedConvex(config: RunnerConfig) {
  if (!existsSync(config.convexBinary)) return false
  try {
    const tag = await readFile(convexVersion(config), 'utf8')
    return tag.trim() === config.releaseTag
  } catch {
    return false
  }
}

async function hasPinnedNode(config: RunnerConfig, signal?: AbortSignal) {
  if (!existsSync(config.nodeBinary)) return false
  try {
    const version = await output([config.nodeBinary, '--version'], {
      cwd: config.projectRoot,
      signal,
    })
    return version.replace(/^v/, '') === config.nodeVersion.replace(/^v/, '')
  } catch (error) {
    if (signal?.aborted) throw error
    return false
  }
}

async function downloadNode(config: RunnerConfig, signal?: AbortSignal) {
  const version = config.nodeVersion.startsWith('v')
    ? config.nodeVersion
    : `v${config.nodeVersion}`
  const archiveName = nodeArchiveName(version)
  const url = `https://nodejs.org/dist/${version}/${archiveName}`
  const tmp = join(config.projectRoot, 'build/tmp', `node-${Date.now()}`)
  const archivePath = join(tmp, archiveName)

  console.log(`Downloading Node.js ${version}...`)
  await mkdir(tmp, { recursive: true })
  try {
    await writeFile(archivePath, await fetchBytes(url, { signal }))
    await extractNodeArchive(archivePath, tmp, config.projectRoot)

    const node = await findExtractedBinary(tmp, 'node')
    const sourceRoot = nodeInstallDir(node)
    const destinationRoot = nodeInstallDir(config.nodeBinary)

    await rm(destinationRoot, { force: true, recursive: true })
    await mkdir(dirname(destinationRoot), { recursive: true })
    await cp(sourceRoot, destinationRoot, { recursive: true })
    if (process.platform !== 'win32') {
      await chmod(config.nodeBinary, 0o755)
    }
  } finally {
    await rm(tmp, { force: true, recursive: true })
  }

  console.log(`Saved Node.js to ${config.nodeBinary}`)
}

async function downloadBinary(config: RunnerConfig, signal?: AbortSignal) {
  const asset = 'convex-local-backend'
  const tag = config.releaseTag
  const triple = platformTriple()
  const zipName = `${asset}-${triple}.zip`
  const url =
    `https://github.com/get-convex/convex-backend/releases/download/${tag}/${zipName}`
  const tmp = join(config.projectRoot, 'build/tmp', `${asset}-${Date.now()}`)
  const zipPath = join(tmp, zipName)
  const destination = config.convexBinary

  console.log(`Downloading ${asset} (${tag})...`)
  await mkdir(tmp, { recursive: true })
  try {
    await writeFile(zipPath, await fetchBytes(url, { signal }))
    await extractZip(zipPath, tmp, config.projectRoot)

    const binary = await findExtractedBinary(tmp, asset)
    await cp(binary, destination)
    if (process.platform !== 'win32') {
      await chmod(destination, 0o755)
    }
    await writeFile(convexVersion(config), `${tag}\n`)
  } finally {
    await rm(tmp, { force: true, recursive: true })
  }

  console.log(`Saved to ${destination}`)
}

function prependPath(dir: string) {
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const current = process.env.PATH ?? ''
  const entries = current.split(delimiter).filter(Boolean)
  if (!entries.includes(dir)) {
    process.env.PATH = [dir, ...entries].join(delimiter)
  }
}

function nodeInstallDir(nodeBinary: string) {
  return process.platform === 'win32'
    ? dirname(nodeBinary)
    : dirname(dirname(nodeBinary))
}

function extractNodeArchive(
  archivePath: string,
  destination: string,
  cwd: string,
) {
  return process.platform === 'win32'
    ? extractZip(archivePath, destination, cwd)
    : extractTar(archivePath, destination, cwd)
}

async function findExtractedBinary(
  dir: string,
  asset: string,
): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true })
  const expected = new Set([executableName(asset), asset])

  for (const entry of entries) {
    if (entry.isFile() && expected.has(entry.name)) {
      return join(dir, entry.name)
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      return await findExtractedBinary(join(dir, entry.name), asset)
    } catch {
      continue
    }
  }

  throw new Error(`Could not find ${asset} in downloaded archive`)
}

function platformTriple() {
  const arch = archName()

  switch (process.platform) {
    case 'darwin':
      return `${arch}-apple-darwin`
    case 'linux':
      return `${arch}-unknown-linux-gnu`
    case 'win32':
      if (arch !== 'x86_64') {
        throw new Error(
          'Convex does not publish a Windows build for this architecture '
            + `(${process.arch}). Run the app under WSL2 instead.`,
        )
      }
      return `${arch}-pc-windows-msvc`
    default:
      throw new Error(`Unsupported OS: ${process.platform}`)
  }
}

function nodeArchiveName(version: string) {
  const arch = nodeArchName()

  switch (process.platform) {
    case 'darwin':
      return `node-${version}-darwin-${arch}.tar.xz`
    case 'linux':
      return `node-${version}-linux-${arch}.tar.xz`
    case 'win32':
      return `node-${version}-win-${arch}.zip`
    default:
      throw new Error(`Unsupported OS: ${process.platform}`)
  }
}

function archName() {
  switch (process.arch) {
    case 'arm64':
      return 'aarch64'
    case 'x64':
      return 'x86_64'
    default:
      throw new Error(`Unsupported arch: ${process.arch}`)
  }
}

function nodeArchName() {
  switch (process.arch) {
    case 'arm64':
      return process.platform === 'win32' ? 'arm64' : 'arm64'
    case 'x64':
      return 'x64'
    default:
      throw new Error(`Unsupported arch: ${process.arch}`)
  }
}
