import { VIEWER_PATH } from '@cv/core/workspace/viewer'
import { type Context, Hono } from 'hono'
import { z } from 'zod'

import { readImagePreview } from '../files/read-image'
import { readTextPage } from '../files/read-text'
import { withFilesystemOperation } from '../mcp/workspace/context'
import { openChecked, UnsupportedFile, viewerRequest } from './access'
import { grantViewer, type Lease, lookupLease, revokeLease } from './leases'
import { videoResponse } from './video'
import { watchViewer } from './watch'

const pageOptions = z.object({
  offset: z.coerce.number().int().positive().optional(),
  byteOffset: z.coerce.number().int().nonnegative().optional(),
})

/** Mounted behind the sidecar's backend authentication middleware. */
export async function openViewer(c: Context) {
  try {
    const input = viewerRequest.parse(await c.req.json())
    return c.json(await grantViewer(input))
  } catch (error) {
    if (error instanceof z.ZodError) {
      return c.json({ error: 'Invalid file viewer request.' }, 400)
    }
    if (error instanceof UnsupportedFile) {
      return c.json({ error: error.message }, 415)
    }
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    return c.json({
      error: missing
        ? 'File no longer exists.'
        : 'Cannot open this file. Check its type and access permissions.',
    }, 403)
  }
}

async function content(c: Context, grant: Lease) {
  const { file, version } = await openChecked(grant.path)
  const signal = grant.lifetime.signal
  let streaming = false
  try {
    if (version !== grant.version || signal.aborted) return c.body(null, 409)
    if (grant.mediaType) {
      const response = await videoResponse(c.req.raw, {
        file,
        signal,
        size: grant.size,
        mediaType: grant.mediaType,
      })
      streaming = true
      return response
    }
    if (grant.kind === 'image') {
      const image = await readImagePreview(file, {})
      if (!image) return c.body(null, 409)
      return c.body(Buffer.from(image.base64, 'base64'), 200, {
        'Content-Type': image.mediaType,
      })
    }
    const options = pageOptions.parse(c.req.query())
    return c.json(await readTextPage(file, options))
  } finally {
    if (!streaming) await file.close()
  }
}

export const viewerStreams = new Hono()
  .delete(`${VIEWER_PATH}:token`, c => {
    revokeLease(c.req.param('token'))
    return c.body(null, 204)
  })
  .get(`${VIEWER_PATH}:token/:resource`, async c => {
    const grant = lookupLease(c.req.param('token'))
    if (!grant) return c.body(null, 404)
    const resource = c.req.param('resource')
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    if (resource === 'watch') {
      if (c.req.method !== 'GET') return c.body(null, 405)
      return watchViewer(c, grant)
    }
    if (resource !== 'content') return c.body(null, 404)
    try {
      return await withFilesystemOperation(grant.request, () => content(c, grant))
    } catch (error) {
      const limit = error instanceof Error && error.message.includes('scan budget')
      return c.json({
        error: limit
          ? 'Line exceeds the file scan limit.'
          : 'Preview unavailable for this file.',
      }, 422)
    }
  })
