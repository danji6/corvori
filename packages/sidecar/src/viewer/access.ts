import { hasMp4Signature, hasWebmSignature } from '@cv/core/attachment-video'
import { detectLineEnding, normalizeToLf, restoreLineEndings, stripBom } from '@cv/core/workspace/edit'
import { isScopedPath } from '@cv/core/workspace/scoped-path'
import { VIEWER_EDIT_MAX_BYTES, type ViewerDocument, type ViewerFile, type ViewerReadonlyReason, type ViewerSaveResult } from '@cv/core/workspace/viewer'
import { type BigIntStats, constants } from 'node:fs'
import { access, type FileHandle, lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

import { imageFormat } from '../files/read-image'
import { readFilePrefix } from '../files/read-text'
import { resolveToolPath } from '../mcp/workspace/access'
import { withFilesystemOperation, workspaceContextSchema } from '../mcp/workspace/context'
import { assertFileContentAccess } from '../mcp/workspace/file-access'
import { expandHome } from '../mcp/workspace/paths'
import { resolveAlias } from '../mcp/workspace/resolve-aliases'
import { requireWorkspace } from '../mcp/workspace/resolve-workspace'

/** Accepts absolute, workspace-relative, or scoped (`workspace://`, `agent://`, `session://`) paths while rejecting `~` home expansion and arbitrary URI schemes. */
function isAllowedLinkPath(value: string): boolean {
  if (!value || value.includes('\0')) return false
  if (isScopedPath(value)) {
    const rest = value.slice(value.indexOf('://') + 3)
    return Boolean(rest) && !/^~(?:[\\/]|$)/.test(rest)
  }
  if (/^~(?:[\\/]|$)/.test(value)) return false
  if (isAbsolute(value)) return true
  return !/^[a-z][a-z\d+.-]*:\/\//i.test(value)
}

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
    path: z.string().refine(isAllowedLinkPath),
    workspace: workspaceContextSchema,
  }),
])

export type ViewerRequest = z.infer<typeof viewerRequest>
export type FileInfo = Omit<ViewerFile, 'token'> & { mediaType?: string }

export class UnsupportedFile extends Error {}
export class PayloadTooLargeError extends Error {}
export class InvalidTextError extends Error {}

export class VersionConflictError extends Error {
  constructor(readonly currentVersion: string) {
    super('File changed on disk.')
  }
}

export async function authorizedPath(input: ViewerRequest) {
  const { sessionId, path } = input
  if (input.source === 'picker') {
    const absolutePath = await realpath(path)
    await assertFileContentAccess({ sessionId, unrestrictedFiles: true }, {
      absolutePath,
    })
    return absolutePath
  }
  const { workspace } = input
  if (isScopedPath(path)) {
    const { selected, target } = await resolveAlias(
      { sessionId, workspaceId: workspace.workspaceId, workspace },
      path,
    )
    if (target.forbidden) throw new Error('This file requires explicit approval.')
    await assertFileContentAccess({ sessionId, workspace: selected }, target)
    return target.absolutePath
  }
  const scope = await requireWorkspace(sessionId, workspace.workspaceId, workspace)
  const target = await resolveToolPath(scope.root, path, [], scope.roots)
  if (target.forbidden) throw new Error('This file requires explicit approval.')
  await assertFileContentAccess({ sessionId, workspace }, target)
  return target.absolutePath
}

function fileVersion(info: BigIntStats): string {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

/** Verify the opened descriptor still refers to the authorized regular file. */
export async function openChecked(path: string, mode: 'r' | 'r+' = 'r') {
  const before = await lstat(path, { bigint: true })
  if (!before.isFile()) throw new Error('Choose a regular file.')
  const file = await open(path, mode)
  try {
    const info = await file.stat({ bigint: true })
    const replaced = before.dev !== info.dev || before.ino !== info.ino
    if (!info.isFile() || replaced || await realpath(path) !== path) {
      throw new Error('File changed.')
    }
    return { file, version: fileVersion(info), size: Number(info.size) }
  } catch (error) {
    await file.close()
    throw error
  }
}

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

async function textWritability(
  path: string,
  size: number,
): Promise<{ writable: boolean; readonlyReason?: ViewerReadonlyReason }> {
  if (size > VIEWER_EDIT_MAX_BYTES) {
    return { writable: false, readonlyReason: 'too-large' }
  }
  try {
    await access(path, constants.W_OK)
    return { writable: true }
  } catch {
    return { writable: false, readonlyReason: 'permissions' }
  }
}

export function inspectFile(input: ViewerRequest): Promise<FileInfo> {
  return withFilesystemOperation(input, async () => {
    const path = await authorizedPath(input)
    const { file, version, size } = await openChecked(path)
    try {
      const classified = await classify(file)
      const accessInfo = classified.kind === 'text'
        ? await textWritability(path, size)
        : {}
      return { path, version, size, ...classified, ...accessInfo }
    } finally {
      await file.close()
    }
  })
}

async function readBoundedBytes(file: FileHandle, size: number): Promise<Buffer> {
  if (size > VIEWER_EDIT_MAX_BYTES) {
    throw new PayloadTooLargeError('File exceeds the 1 MB edit limit.')
  }
  const buffer = Buffer.alloc(Math.min(size, VIEWER_EDIT_MAX_BYTES) + 1)
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
    if (!bytesRead) break
    offset += bytesRead
  }
  if (offset > VIEWER_EDIT_MAX_BYTES) {
    throw new PayloadTooLargeError('File exceeds the 1 MB edit limit.')
  }
  return buffer.subarray(0, offset)
}

/** Reads an entire bounded UTF-8 text file for full-document editing. */
export async function readFullTextDocument(
  file: FileHandle,
  size: number,
  version: string,
): Promise<ViewerDocument> {
  const bytes = await readBoundedBytes(file, size)
  if (bytes.includes(0)) {
    throw new InvalidTextError('Binary files cannot be edited as text.')
  }

  let decoded: string
  try {
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(bytes)
  } catch {
    throw new InvalidTextError('File is not valid UTF-8.')
  }

  const { text } = stripBom(decoded)
  const lineEnding = detectLineEnding(text)
  const content = normalizeToLf(text)

  return {
    content,
    version,
    size,
    lineEnding,
    trailingNewline: content.endsWith('\n'),
  }
}

async function readExistingFormat(file: FileHandle, size: number) {
  if (size === 0 || size > VIEWER_EDIT_MAX_BYTES) {
    return { bom: '', ending: '\n' as const }
  }

  const bytes = await readBoundedBytes(file, size)
  const decoded = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true })
    .decode(bytes)
  const { bom, text } = stripBom(decoded)

  return { bom, ending: detectLineEnding(text) }
}

/** Writes text back to a verified regular file, preserving BOM, line endings, and inode. */
export async function writeFullTextDocument(
  request: ViewerRequest,
  expectedPath: string,
  input: { content: string; expectedVersion: string; force?: boolean },
): Promise<ViewerSaveResult> {
  if (input.content.includes('\0')) {
    throw new InvalidTextError('Text files cannot contain null bytes.')
  }
  if (Buffer.byteLength(input.content, 'utf8') > VIEWER_EDIT_MAX_BYTES) {
    throw new PayloadTooLargeError('File exceeds the 1 MB edit limit.')
  }
  const canonical = await authorizedPath(request)
  if (canonical !== expectedPath) {
    throw new Error('File path changed.')
  }

  const { file, version, size } = await openChecked(expectedPath, 'r+')
  try {
    if (!input.force && version !== input.expectedVersion) {
      throw new VersionConflictError(version)
    }

    const { bom, ending } = await readExistingFormat(file, size)
    const normalized = normalizeToLf(input.content)
    const output = Buffer.from(bom + restoreLineEndings(normalized, ending), 'utf8')

    let written = 0
    while (written < output.byteLength) {
      const { bytesWritten } = await file.write(
        output,
        written,
        output.byteLength - written,
        written,
      )
      if (!bytesWritten) throw new Error('Short write while saving file.')
      written += bytesWritten
    }

    await file.truncate(output.byteLength)
    const updated = await file.stat({ bigint: true })

    return { version: fileVersion(updated), size: Number(updated.size) }
  } finally {
    await file.close()
  }
}
