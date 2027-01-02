import { expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { desktopProof } from '~/packages/client/server/frontend-proof'
import { verifiedFrontend } from '~/scripts/runner/frontend'

test('authenticates Vite documents and hot reload modules for Electron', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-vite-'))
  const key = crypto.randomUUID()
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, watch: null, ws: false },
    plugins: [desktopProof(key)],
  })
  try {
    await writeFile(join(root, 'index.html'), '<html></html>')
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('Missing Vite port')
    const url = await verifiedFrontend(address.port, key)
    expect(url).toBe('http://127.0.0.1:' + address.port)
    expect(await verifiedFrontend(address.port, 'wrong')).toBeUndefined()
    const challenge = 'a'.repeat(64)
    const headers = { 'X-Corvori-Challenge': challenge }
    const module = await fetch(url + '/@vite/client', { headers })
    expect(module.ok).toBe(true)
    const expected = createHmac('sha256', key).update(challenge).digest('hex')
    expect(module.headers.get('x-corvori-proof')).toBe(expected)
    await module.body?.cancel()
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})
