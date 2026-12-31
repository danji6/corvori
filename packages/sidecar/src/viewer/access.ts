import { hasMp4Signature, hasWebmSignature } from '@cv/core/attachment-video'
import type { ViewerFile } from '@cv/core/workspace/viewer'
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

import { imageFormat } from '../files/read-image'
import { readFilePrefix } from '../files/read-text'
import { resolveToolPath } from '../mcp/workspace/access'
import { withFilesystemOperation, workspaceContextSchema } from '../mcp/workspace/context'
import { assertFileContentAccess } from '../mcp/workspace/file-access'
import { expandHome } from '../mcp/workspace/paths'
import { requireWorkspace } from '../mcp/workspace/resolve-workspace'

const viewerBase = z.object({
  sessionId: z.string(),
  userId: z.string(),
  previous: z.string().optional(),
})

export const viewerRequest = z.discriminatedUnion('source', [
  viewerBase.extend({
    source: z.literal('picker'),
    path: z.string().transform(expandHome).refine(isAbsolute),
    workspace: z.undefined().optional(),
  }),
  viewerBase.extend({
    source: z.literal('link'),
    path: z.string().refine(isAbsolute),
    workspace: workspaceContextSchema,
  }),
])

export type ViewerRequest = z.infer<typeof viewerRequest>
export type FileInfo = Omit<ViewerFile, 'token'> & { mediaType?: string }

async function authorizedPath(input: ViewerRequest) {
  const { sessionId, path } = input
  if (input.source === 'picker') {
    const absolutePath = await realpath(path)
    await assertFileContentAccess({ sessionId, unrestrictedFiles: true }, {
      absolutePath,
    })
    return absolutePath
  }
  const { workspace } = input
  const scope = await requireWorkspace(sessionId, workspace.workspaceId, workspace)
  const target = await resolveToolPath(scope.root, path, [], scope.roots)
  if (target.forbidden) throw new Error('This file requires explicit approval.')
  await assertFileContentAccess({ sessionId, workspace }, target)
  return target.absolutePath
}

/** Verify the opened descriptor still refers to the authorized regular file. */
export async function openChecked(path: string) {
  const before = await lstat(path, { bigint: true })
  if (!before.isFile()) throw new Error('Choose a regular file.')
  const file = await open(path, 'r')
  try {
    const info = await file.stat({ bigint: true })
    const replaced = before.dev !== info.dev || before.ino !== info.ino
    if (!info.isFile() || replaced || await realpath(path) !== path) {
      throw new Error('File changed.')
    }
    const version = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
    return { file, version, size: Number(info.size) }
  } catch (error) {
    await file.close()
    throw error
  }
}

export class UnsupportedFile extends Error {}

async function classify(file: FileHandle): Promise<Pick<FileInfo, 'kind' | 'mediaType'>> {
  const { buffer } = await readFilePrefix(file, 4096)
  if (imageFormat(buffer)) return { kind: 'image' }
  if (hasMp4Signature(buffer)) return { kind: 'video', mediaType: 'video/mp4' }
  if (hasWebmSignature(buffer)) return { kind: 'video', mediaType: 'video/webm' }
  if (buffer.includes(0) || buffer.subarray(0, 5).toString() === '%PDF-') {
    throw new UnsupportedFile('This file type cannot be previewed.')
  }
  return { kind: 'text' }
}

export function inspectFile(input: ViewerRequest): Promise<FileInfo> {
  return withFilesystemOperation(input, async () => {
    const path = await authorizedPath(input)
    const { file, version, size } = await openChecked(path)
    try {
      return { path, version, size, ...await classify(file) }
    } finally {
      await file.close()
    }
  })
}
