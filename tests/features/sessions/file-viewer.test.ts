import { readSse } from '@/lib/sse'
import { VIEWER_EDIT_MAX_BYTES, VIEWER_PATH } from '@cv/core/workspace/viewer'
import { collapseHome } from '@cv/sidecar/mcp/workspace/paths'
import { viewerRequest } from '@cv/sidecar/viewer/access'
import { grantViewer, revokeViewers } from '@cv/sidecar/viewer/leases'
import { viewerStreams } from '@cv/sidecar/viewer/routes'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { viewerMiddleware } from '../../../packages/client/server/viewer'

let root: string
let project: string
const owner = { sessionId: 'session', userId: 'owner', source: 'picker' as const }

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'viewer-')))
  project = join(root, 'project')
  await mkdir(project)
})

afterEach(async () => {
  revokeViewers()
  await rm(root, { recursive: true, force: true })
})

function linked(path: string) {
  return {
    ...owner,
    source: 'link' as const,
    path,
    workspace: {
      workspaceId: 'project',
      label: 'Project',
      path: project,
      sources: [{ id: 'primary', label: 'Project', path: project }],
    },
  }
}

test('only picker requests expand home paths returned by directory listings', () => {
  const absolute = join(homedir(), 'Projects', 'Example file.ts')
  const path = collapseHome(absolute)
  expect(viewerRequest.parse({ ...owner, path }).path).toBe(absolute)
  expect(viewerRequest.safeParse(linked(path)).success).toBe(false)
  expect(viewerRequest.safeParse(linked('workspace://~/secret.txt')).success).toBe(false)
  expect(viewerRequest.safeParse(linked('file:///etc/passwd')).success).toBe(false)
  expect(viewerRequest.safeParse(linked('http://example.com')).success).toBe(false)
  expect(viewerRequest.safeParse({ ...owner, path: 'relative.ts' }).success).toBe(false)
})

test('link requests resolve workspace-relative and scoped paths within bounds', async () => {
  const nested = join(project, 'src', 'app.ts')
  await mkdir(join(project, 'src'), { recursive: true })
  await writeFile(nested, 'export const ok = true\n')

  const relFile = await grantViewer(linked('src/app.ts'))
  expect(relFile.path).toBe(nested)

  const scopedWorkspace = await grantViewer(linked('workspace://src/app.ts'))
  expect(scopedWorkspace.path).toBe(nested)

  const outside = join(root, 'outside.txt')
  await writeFile(outside, 'secret')
  await expect(grantViewer(linked('../outside.txt'))).rejects.toThrow()
  await expect(grantViewer(linked('workspace://../outside.txt'))).rejects.toThrow()

  const agentDir = join(root, 'agent-home')
  await mkdir(agentDir, { recursive: true })
  const agentNote = join(agentDir, 'notes.md')
  await writeFile(agentNote, '# Agent Note\n')
  const agentFile = await grantViewer({
    ...linked('agent://notes.md'),
    workspace: {
      ...linked('agent://notes.md').workspace,
      agentHome: { agentId: 'agent', ownerId: 'owner', path: agentDir, revision: 1 },
    },
  })
  expect(agentFile.path).toBe(agentNote)
})

test('link permissions are independent of picker grants and symlinks', async () => {
  const path = join(root, 'outside.txt')
  await writeFile(path, 'outside')
  const linkWithoutScope = { ...owner, source: 'link', path }
  expect(viewerRequest.safeParse(linkWithoutScope).success).toBe(false)
  const manual = await grantViewer({ path, ...owner })
  await expect(grantViewer({ ...linked(path), previous: manual.token })).rejects.toThrow()
  const alias = join(project, 'alias')
  await symlink(path, alias)
  await expect(grantViewer(linked(alias))).rejects.toThrow()
  const url = VIEWER_PATH + manual.token + '/content'
  expect(await (await viewerStreams.request(url)).json()).toMatchObject({
    content: 'outside',
  })
  revokeViewers([owner.sessionId], 'unrelated')
  expect((await viewerStreams.request(url)).status).toBe(200)
  revokeViewers([owner.sessionId], owner.userId)
  expect((await viewerStreams.request(url)).status).toBe(404)
})

test('a replaced file invalidates its old version and triggers a refresh', async () => {
  const path = join(project, 'source.ts')
  await writeFile(path, 'first\nsecond')
  const file = await grantViewer(linked(path))
  const url = VIEWER_PATH + file.token
  const page = await viewerStreams.request(url + '/content?offset=2')
  expect(await page.json()).toMatchObject({ content: 'second', offset: 2 })
  const stream = await viewerStreams.request(url + '/watch')
  const events = readSse(stream.body!)
  expect((await events.next()).value).toMatchObject({ event: 'ready' })
  await writeFile(path + '.new', 'replacement')
  await rename(path + '.new', path)
  expect((await events.next()).value).toMatchObject({ event: 'change' })
  expect((await viewerStreams.request(url + '/content')).status).toBe(409)
  const next = await grantViewer({ ...linked(path), previous: file.token })
  expect(next.token).not.toBe(file.token)
  expect((await events.next()).done).toBe(true)
  expect((await viewerStreams.request(url + '/content')).status).toBe(404)
})

test('a removed file stays watched until replacement or tab close', async () => {
  const path = join(project, 'notes.txt')
  await writeFile(path, 'original')
  const file = await grantViewer(linked(path))
  const url = VIEWER_PATH + file.token
  const stream = await viewerStreams.request(url + '/watch')
  const events = readSse(stream.body!)
  expect((await events.next()).value).toMatchObject({ event: 'ready' })
  await rm(path)
  expect((await events.next()).value).toMatchObject({ event: 'missing' })
  await writeFile(path, 'new')
  expect((await events.next()).value).toMatchObject({ event: 'change' })
  expect((await viewerStreams.request(url + '/content')).status).toBe(409)
  await viewerStreams.request(url, { method: 'DELETE' })
  expect((await events.next()).done).toBe(true)
})

test('video grants support metadata and repeated seeks until closed', async () => {
  const path = join(project, 'clip.webm')
  const bytes = Buffer.concat([
    Buffer.from('1a45dfa34282847765626d', 'hex'),
    Buffer.alloc(100),
  ])
  await writeFile(path, bytes)
  const file = await grantViewer(linked(path))
  expect(file.kind).toBe('video')
  const url = VIEWER_PATH + file.token
  const head = await viewerStreams.request(url + '/content', { method: 'HEAD' })
  expect(head.headers.get('content-length')).toBe(String(bytes.length))
  const seek = (range: string) =>
    viewerStreams.request(url + '/content', { headers: { range } })
  const first = await seek('bytes=0-8')
  expect(first.status).toBe(206)
  expect(Buffer.from(await first.arrayBuffer())).toEqual(bytes.subarray(0, 9))
  const last = await seek('bytes=-10')
  expect(last.headers.get('content-range')).toBe('bytes 101-110/111')
  expect((await last.arrayBuffer()).byteLength).toBe(10)
  expect((await seek('bytes=900-')).status).toBe(416)
  await viewerStreams.request(url, { method: 'DELETE' })
  expect((await seek('bytes=20-')).status).toBe(404)
})

test('full text read and optimistic-concurrency PUT preserve BOM, CRLF, and active lease', async () => {
  const path = join(project, 'guide.md')
  await writeFile(path, '\uFEFF# Title\r\n\r\nHello\r\n', 'utf8')
  const file = await grantViewer(linked(path))
  expect(file.writable).toBe(true)

  const url = VIEWER_PATH + file.token + '/content'
  const full = await viewerStreams.request(url + '?full=1')
  expect(full.status).toBe(200)
  expect(await full.json()).toMatchObject({
    content: '# Title\n\nHello\n',
    version: file.version,
    lineEnding: '\r\n',
    trailingNewline: true,
  })

  // Saving with the current version succeeds, preserves BOM + CRLF, and keeps the lease valid.
  const saveRes = await viewerStreams.request(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: '# Title\n\nUpdated\n',
      expectedVersion: file.version,
    }),
  })
  expect(saveRes.status).toBe(200)
  const saved = await saveRes.json() as { version: string; size: number }
  expect(saved.version).not.toBe(file.version)
  expect(await readFile(path, 'utf8')).toBe('\uFEFF# Title\r\n\r\nUpdated\r\n')

  // Re-authorizing after a self-write preserves the exact token without revoking.
  const renewed = await grantViewer({ ...linked(path), previous: file.token })
  expect(renewed.token).toBe(file.token)
  expect(renewed.version).toBe(saved.version)

  // Stale version fails with 409 Conflict; explicit force overwrites cleanly.
  const staleRes = await viewerStreams.request(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: '# Stale\n',
      expectedVersion: file.version,
    }),
  })
  expect(staleRes.status).toBe(409)
  expect(await readFile(path, 'utf8')).toBe('\uFEFF# Title\r\n\r\nUpdated\r\n')

  const forceRes = await viewerStreams.request(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: '# Forced\n',
      expectedVersion: file.version,
      force: true,
    }),
  })
  expect(forceRes.status).toBe(200)
  expect(await readFile(path, 'utf8')).toBe('\uFEFF# Forced\r\n')
})

test('full text read rejects oversized and invalid UTF-8 files, and write guards read-only files', async () => {
  const large = join(project, 'huge.txt')
  await writeFile(large, 'a'.repeat(VIEWER_EDIT_MAX_BYTES + 16))
  const largeFile = await grantViewer(linked(large))
  expect(largeFile.writable).toBe(false)
  expect(largeFile.readonlyReason).toBe('too-large')
  expect(
    (await viewerStreams.request(`${VIEWER_PATH}${largeFile.token}/content?full=1`))
      .status,
  ).toBe(413)

  const invalidUtf8 = join(project, 'bad.txt')
  await writeFile(invalidUtf8, Buffer.from([0x68, 0x69, 0xff, 0x0a]))
  const badFile = await grantViewer(linked(invalidUtf8))
  expect(
    (await viewerStreams.request(`${VIEWER_PATH}${badFile.token}/content?full=1`)).status,
  ).toBe(422)

  if (process.getuid?.() !== 0) {
    const readonly = join(project, 'locked.txt')
    await writeFile(readonly, 'locked\n')
    await chmod(readonly, 0o444)
    try {
      const roFile = await grantViewer(linked(readonly))
      expect(roFile.writable).toBe(false)
      expect(roFile.readonlyReason).toBe('permissions')
      const saveRes = await viewerStreams.request(`${VIEWER_PATH}${roFile.token}/content`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'hack', expectedVersion: roFile.version }),
        })
      expect(saveRes.status).toBe(403)
    } finally {
      await chmod(readonly, 0o644)
    }
  }
})

test('viewerMiddleware forwards same-origin PUT and blocks cross-origin or oversized writes', async () => {
  let receivedBody = ''
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      receivedBody = Buffer.concat(chunks).toString('utf8')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ version: '2', size: receivedBody.length }))
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamPort = String((upstream.address() as { port: number }).port)

  const mw = viewerMiddleware(upstreamPort)
  const proxy = createServer((req, res) => mw(req, res, () => res.writeHead(404).end()))
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const proxyPort = (proxy.address() as { port: number }).port
  const baseUrl =
    `http://127.0.0.1:${proxyPort}${VIEWER_PATH}${crypto.randomUUID()}/content`

  try {
    const ok = await fetch(baseUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
        Origin: `http://127.0.0.1:${proxyPort}`,
      },
      body: JSON.stringify({ content: 'hello', expectedVersion: '1' }),
    })
    expect(ok.status).toBe(200)
    expect(JSON.parse(receivedBody)).toEqual({ content: 'hello', expectedVersion: '1' })

    const crossOrigin = await fetch(baseUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ content: 'bad', expectedVersion: '1' }),
    })
    expect(crossOrigin.status).toBe(403)

    const tooLarge = await fetch(baseUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: 'x'.repeat(2 * 1024 * 1024 + 100),
    })
    expect(tooLarge.status).toBe(413)
  } finally {
    proxy.close()
    upstream.close()
  }
})
