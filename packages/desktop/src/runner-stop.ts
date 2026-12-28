import { type ChildProcess, spawn } from 'node:child_process'

export const SHUTDOWN_GRACE_MS = 35_000
export const SHUTDOWN_KILL_MS = 5_000

export type StopFallbackTimers = {
  graceMs?: number
  killMs?: number
}

/** Bounds runner shutdown so a wedged child cannot trap the launcher forever. */
export function scheduleStopFallback(
  child: ChildProcess,
  snapshot: boolean,
  timers: StopFallbackTimers = {},
) {
  if (snapshot) return () => {}
  const graceMs = timers.graceMs ?? SHUTDOWN_GRACE_MS
  const killMs = timers.killMs ?? SHUTDOWN_KILL_MS
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  let killTimer: ReturnType<typeof setTimeout> | undefined

  const armKill = () => {
    killTimer = setTimeout(() => terminateRunner(child, 'SIGKILL'), killMs)
    killTimer.unref?.()
  }

  if (child.connected) {
    graceTimer = setTimeout(() => {
      terminateRunner(child, 'SIGTERM')
      armKill()
    }, graceMs)
    graceTimer.unref?.()
  } else {
    armKill()
  }

  return () => {
    clearTimeout(graceTimer)
    clearTimeout(killTimer)
  }
}

/** Sends a termination signal to the runner (or its detached process group on SIGKILL). */
export function terminateRunner(
  child: ChildProcess,
  signal: 'SIGTERM' | 'SIGKILL',
) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    const killer = spawn(
      'taskkill',
      [
        '/PID',
        String(child.pid),
        '/T',
        ...(signal === 'SIGKILL' ? ['/F'] : []),
      ],
      { stdio: 'ignore', windowsHide: true },
    )
    killer.on('error', () => child.kill())
    killer.unref()
    return
  }
  if (signal === 'SIGKILL') {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  } else {
    child.kill('SIGTERM')
  }
}
