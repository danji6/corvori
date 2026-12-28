import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { scheduleStopFallback } from '~/packages/desktop/src/runner-stop'

test.skipIf(process.platform === 'win32')(
  'force kills a detached runner that ignores SIGTERM after the grace period',
  async () => {
    const child = spawn(
      process.execPath,
      [
        '--no-env-file',
        '-e',
        `process.on('SIGTERM', () => {})
         console.log('ready')
         setInterval(() => {}, 1000)`,
      ],
      { detached: true, stdio: ['ignore', 'pipe', 'ignore', 'ipc'] },
    )

    try {
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.stdout?.on('data', (chunk) => {
          if (chunk.toString().includes('ready')) resolve()
        })
      })

      const cancel = scheduleStopFallback(child, false, {
        graceMs: 50,
        killMs: 100,
      })
      const signal = await new Promise<NodeJS.Signals | null>((resolve) => {
        child.once('exit', (_code, sig) => resolve(sig))
      })
      cancel()
      expect(signal).toBe('SIGKILL')
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // Process already exited.
        }
      }
    }
  },
)

test('does not schedule a kill timer for snapshot shutdowns', async () => {
  const child = spawn(
    process.execPath,
    ['--no-env-file', '-e', 'setInterval(() => {}, 1000)'],
    { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
  )

  try {
    const cancel = scheduleStopFallback(child, true, {
      graceMs: 20,
      killMs: 20,
    })
    await Bun.sleep(80)
    expect(child.exitCode).toBeNull()
    expect(child.signalCode).toBeNull()
    cancel()
  } finally {
    child.kill('SIGKILL')
    await new Promise<void>((resolve) => child.once('exit', () => resolve()))
  }
})
