import { readSse } from '@/lib/sse'
import { VIEWER_PATH } from '@cv/core/workspace/viewer'
import { collapseHome } from '@cv/sidecar/mcp/workspace/paths'
import { viewerRequest } from '@cv/sidecar/viewer/access'
import { grantViewer, revokeViewers } from '@cv/sidecar/viewer/leases'
import { viewerStreams } from '@cv/sidecar/viewer/routes'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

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
  expect(viewerRequest.safeParse({ ...owner, path: 'relative.ts' }).success).toBe(false)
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
