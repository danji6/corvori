import { request } from 'node:http'
import { pipeline, Transform } from 'node:stream'
import type { Connect, Plugin } from 'vite'

import { VIEWER_PATH } from '../../core/src/workspace/viewer.ts'

const endpoint = /^([a-f0-9-]{36})(?:\/(content|watch))?$/
const MAX_PUT_BYTES = 2 * 1024 * 1024
const responseHeaders = [
  'content-length',
  'content-type',
  'accept-ranges',
  'content-range',
]

function allowedMethods(resource: string | undefined) {
  if (resource === 'content') return ['HEAD', 'GET', 'PUT']
  if (resource === 'watch') return ['GET']
  return ['DELETE']
}

function sameOriginOriginHeader(origin: string | undefined, host: string | undefined) {
  if (!origin) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function byteLimitStream(maxBytes: number, onExceed: () => void) {
  let received = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.byteLength
      if (received > maxBytes) {
        onExceed()
        callback(new Error('Payload too large'))
        return
      }
      callback(null, chunk)
    },
  })
}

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

    const method = req.method ?? ''
    if (!allowedMethods(match[2]).includes(method)) {
      return res.writeHead(405).end()
    }

    const source = req.headers['sec-fetch-site']
    if (source && source !== 'same-origin') return res.writeHead(403).end()
    if (
      method === 'PUT'
      && !sameOriginOriginHeader(req.headers.origin, req.headers.host)
    ) return res.writeHead(403).end()

    const declaredLength = Number(req.headers['content-length'])
    if (
      method === 'PUT' && Number.isFinite(declaredLength)
      && declaredLength > MAX_PUT_BYTES
    ) return res.writeHead(413).end()

    const headers: Record<string, string> = {}
    if (req.headers.range) headers.range = req.headers.range
    if (method === 'PUT') {
      if (req.headers['content-type']) {
        headers['content-type'] = req.headers['content-type']
      }
      if (req.headers['content-length']) {
        headers['content-length'] = req.headers['content-length']
      }
    }

    const upstream = request({
      hostname: '127.0.0.1',
      port,
      path: url,
      method,
      headers,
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

    if (method === 'PUT') {
      const limiter = byteLimitStream(MAX_PUT_BYTES, () => {
        upstream.destroy()
        if (!res.headersSent && !res.destroyed) res.writeHead(413).end()
      })
      pipeline(req, limiter, upstream, () => {})
    } else {
      upstream.end()
    }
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
