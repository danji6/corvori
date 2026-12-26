import { spawnRuntime } from './runner'

type WorkerEvent = { percent?: number; done?: boolean; error?: string }

export function runProfileWorker(args: string[], progress?: (percent: number) => void) {
  const child = spawnRuntime(['scripts/runner/profile-migration.ts', ...args])
  return new Promise<void>((resolve, reject) => {
    let done = false
    let error = 'The profile operation was interrupted.'
    child.on('message', (event: WorkerEvent) => {
      if (event.percent !== undefined) progress?.(event.percent)
      if (event.done) done = true
      if (event.error) error = event.error
    })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0 && done) resolve()
      else reject(new Error(error))
    })
  })
}
