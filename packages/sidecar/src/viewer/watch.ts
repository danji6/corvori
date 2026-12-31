import { watch } from 'chokidar'
import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'

import type { Lease } from './leases'

/** Send invalidations only. The client must reauthorize before reloading. */
export function watchViewer(c: Context, lease: Lease) {
  return streamSSE(c, async (stream) => {
    const watcher = watch(lease.path, {
      ignoreInitial: true,
      followSymlinks: false,
      atomic: true,
      depth: 0,
    })

    const { signal } = lease.lifetime
    const { promise, resolve: done } = Promise.withResolvers<void>()
    const resolve = () => done()
    const notify = (event: string) => stream.writeSSE({ event, data: '1' }).catch(resolve)
    let pending: NodeJS.Timeout | undefined

    watcher.on('all', event => {
      clearTimeout(pending)
      const message = event === 'unlink' ? 'missing' : 'change'
      pending = setTimeout(() => void notify(message), 80)
    })
    watcher.on('ready', () => void notify('ready'))
    watcher.on('error', () => void notify('unavailable').finally(resolve))

    const ping = setInterval(() => {
      stream.write(': ping\n\n').catch(resolve)
    }, 15000)

    signal.addEventListener('abort', resolve, { once: true })
    stream.onAbort(resolve)
    if (signal.aborted || stream.aborted) resolve()
    await promise
    signal.removeEventListener('abort', resolve)
    clearInterval(ping)
    clearTimeout(pending)
    await watcher.close()
  })
}
