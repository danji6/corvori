import { linuxHelperAsset, linuxHelperCache, linuxHelpersIn, linuxSandboxHelpers } from '@cv/core/shell/linux-helpers'
import { DEFAULT_UPDATE_FEED_URL, parseChecksums, parseRelease, selectChecksumAsset } from '@cv/core/update/source'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { extractTar } from './archive'
import type { RunnerConfig } from './config'
import { combineSignals, fetchBytes } from './fetch'

export async function ensureSandboxHelpers(
  config: RunnerConfig,
  options: { enabled: boolean; signal?: AbortSignal },
) {
  const { arch, platform } = process
  if (platform !== 'linux' || (arch !== 'x64' && arch !== 'arm64')) return
  if (!options.enabled || process.env.CORVORI_SHELL_SANDBOX_PREVIEW === '0') {
    return
  }

  const vendor = join(config.sidecarRoot, 'vendor')
  if (linuxSandboxHelpers(vendor, config.dataDir)) return

  try {
    await installLinuxSandboxHelpers(config.dataDir, arch, options.signal)
  } catch (error) {
    if (options.signal?.aborted) return
    const detail = error instanceof Error ? error.message : String(error)
    console.warn(`Could not install Linux sandbox helpers. ${detail}`)
  }
}

/** Stage a verified release bundle beside the cache and publish it atomically. */
export async function installLinuxSandboxHelpers(
  dataDir: string,
  arch: string,
  signal?: AbortSignal,
) {
  const destination = linuxHelperCache(dataDir, arch)
  if (linuxHelpersIn(destination)) return

  const assetName = linuxHelperAsset(arch)
  const archive = await downloadHelpers(assetName, signal)
  const parent = dirname(destination)
  await mkdir(parent, { recursive: true })
  const staging = await mkdtemp(join(parent, 'staging-'))
  try {
    const unpacked = join(staging, 'bundle')
    const archivePath = join(staging, assetName)
    await mkdir(unpacked)
    await writeFile(archivePath, archive)
    await extractTar(archivePath, unpacked, staging)
    // Nix archives store these directories with read-only modes.
    await chmod(unpacked, 0o755)
    await chmod(join(unpacked, 'sources'), 0o755)
    if (!linuxHelpersIn(unpacked)) {
      throw new Error(`${assetName} is missing executable sandbox helpers`)
    }
    await rename(unpacked, destination).catch((error: unknown) => {
      if (!linuxHelpersIn(destination)) throw error
    })
  } finally {
    await rm(staging, { force: true, recursive: true })
  }
}

async function downloadHelpers(name: string, signal?: AbortSignal) {
  const release = parseRelease(
    await (await fetchAsset(DEFAULT_UPDATE_FEED_URL, signal)).json(),
  )
  const asset = release?.assets.find((asset) => asset.name === name)
  if (!release || !asset) throw new Error(`The current release has no ${name}`)

  const checksums = selectChecksumAsset(release)
  const expected = checksums
    && parseChecksums(await (await fetchAsset(checksums.url, signal)).text())
      .get(name)
  if (!expected) throw new Error(`The release has no checksum for ${name}`)

  console.log(`Downloading ${name}...`)
  const archive = await fetchBytes(asset.url, {
    idleTimeoutMs: 15_000,
    signal,
  })
  const actual = createHash('sha256').update(archive).digest('hex')
  if (actual !== expected) throw new Error(`Checksum mismatch for ${name}`)
  return archive
}

async function fetchAsset(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal: combineSignals(15_000, signal) })
  if (!response.ok) {
    throw new Error(`Sandbox helper request failed (HTTP ${response.status})`)
  }
  return response
}
