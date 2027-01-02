import { createHmac } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

/** Let Electron authenticate local documents and assets on either frontend. */
export function proveFrontend(req: IncomingMessage, res: ServerResponse, key: string) {
  const challenge = req.headers['x-corvori-challenge']
  if (
    typeof challenge === 'string' && challenge.length === 64
    && req.socket.remoteAddress === '127.0.0.1'
  ) {
    res.setHeader('X-Corvori-Proof',
      createHmac('sha256', key).update(challenge).digest('hex'))
  }
}

export function desktopProof(key = process.env.CORVORI_PROOF): Plugin {
  return {
    name: 'desktop-proof',
    enforce: 'pre',
    configureServer(server) {
      if (!key) return
      server.middlewares.use((req, res, next) => {
        proveFrontend(req, res, key)
        next()
      })
    },
  }
}
