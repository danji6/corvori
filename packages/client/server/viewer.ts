import { request } from 'node:http'
import { pipeline } from 'node:stream'
import type { Connect, Plugin } from 'vite'

import { VIEWER_PATH } from '../../core/src/workspace/viewer.ts'

const endpoint = /^([a-f0-9-]{36})(?:\/(content|watch))?$/
const responseHeaders = [
  'content-length',
  'content-type',
  'accept-ranges',
  'content-range',
]

/** Forward only opaque viewer capabilities, never arbitrary sidecar paths. */
export function viewerMiddleware(
  port = process.env.CORVORI_BROWSER_PORT ?? '3212',
): Connect.NextHandleFunction {
  return (req, res, next) => {
    const url = req.url ?? ''
    if (!url.startsWith(VIEWER_PATH)) return next()
    const path = url.split('?')[0]
    const match = endpoint.exec(path.slice(VIEWER_PATH.length))
    if (!match) return res.writeHead(404).end()
    const allowed = match[2] ? ['HEAD', 'GET'] : ['DELETE']
    if (!allowed.includes(req.method ?? '')) return res.writeHead(405).end()
    const source = req.headers['sec-fetch-site']
    if (source && source !== 'same-origin') return res.writeHead(403).end()

    const upstream = request({
      hostname: '127.0.0.1',
      port,
      path: url,
      method: req.method,
      headers: req.headers.range ? { range: req.headers.range } : {},
    }, (stream) => {
      for (const header of responseHeaders) {
        const value = stream.headers[header]
        if (value) res.setHeader(header, value)
      }
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cache-Control', 'private, no-store')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
      res.writeHead(stream.statusCode ?? 502)
      pipeline(stream, res, () => {})
    })
    res.once('close', () => upstream.destroy())
    upstream.once('error', () => {
      if (!res.headersSent && !res.destroyed) res.writeHead(502).end()
    })
    upstream.end()
  }
}

export function viewerPlugin(): Plugin {
  const middleware = viewerMiddleware()
  return {
    name: 'file-viewer',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}
