import { watch } from 'chokidar'
import { parseProfile, profileFor } from '../runner/config'

type Hashes = Map<string, string | null>

type Development = {
  binary: string
  application: string
  hashes: Hashes
  buildShell: () => Promise<Hashes>
  buildLauncher: () => Promise<void>
}

export function developmentProfile(args: string[]) {
  const profile = parseProfile(args, 'dev')
  // Only override Electron's profile for the checkout. The default may have moved.
  const directory = profile === 'dev'
    ? profileFor('dev').dataDir
    : process.env.CORVORI_PROFILE_DIR
  return { flag: '--profile=' + profile, directory }
}

function launch({ binary, application }: Development) {
  const { flag, directory } = developmentProfile(process.argv.slice(2))
  return Bun.spawn([binary, application, '--desktop-dev', flag], {
    stdout: 'inherit',
    stderr: 'inherit',
    serialization: 'json',
    ipc() {},
    env: {
      ...process.env,
      CORVORI_BUN: process.execPath,
      CORVORI_PROFILE_DIR: directory,
    },
  })
}

/** Only restart Electron when the main bundle actually changed. */
async function rebuild(dev: Development, files: Set<string>) {
  const launcher = [...files].some(file =>
    /\.(tsx|html|css)$|vite\.config\.ts$/.test(file)
  )
  const previous = dev.hashes
  const next = await dev.buildShell()
  if (launcher) await dev.buildLauncher()
  dev.hashes = next
  const changed = (name: string) => previous.get(name) !== next.get(name)
  return {
    restart: changed('bootstrap.cjs'),
    launcher: launcher || changed('launcher.cjs'),
    workspace: changed('preload.cjs') || changed('window-controls-preload.cjs'),
  }
}

/** Batch editor saves and serialize builds, including edits made during a restart. */
function watchSources(refresh: (files: Set<string>) => Promise<void>) {
  const watcher = watch(['packages/desktop', 'packages/core/src'], {
    ignoreInitial: true,
    ignored: /[/\\]node_modules[/\\]/,
  })
  let pending = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let building = Promise.resolve()

  watcher.on('all', (_, path) => {
    pending.add(path)
    clearTimeout(timer)
    timer = setTimeout(() => {
      const files = pending
      pending = new Set()
      building = building.then(() => refresh(files)).catch(console.error)
    }, 100)
  })

  return async () => {
    clearTimeout(timer)
    await watcher.close()
    await building
  }
}

export async function develop(dev: Development) {
  let child = launch(dev)
  let restart = false
  const stopWatching = watchSources(async files => {
    const update = await rebuild(dev, files)
    if (child.exitCode !== null) return
    if (update.restart) {
      console.log('Restarting Electron…')
      child.send('restart')
      restart = true
      await child.exited
      return
    }
    if (update.launcher) child.send('launcher')
    if (update.workspace) child.send('workspace')
  })

  try {
    while (true) {
      const code = await child.exited
      if (code) throw new Error('Electron exited with code ' + code)
      if (!restart) break
      restart = false
      child = launch(dev)
    }
  } finally {
    await stopWatching()
  }
}
