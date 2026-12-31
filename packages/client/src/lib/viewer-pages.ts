import { FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import { type FileTarget, lineLabel, type ViewerPage } from '@cv/core/workspace/viewer'

import { MAX_TEXT_PREVIEW_BYTES, type TextPreview } from './text-file-preview'

export type ReadingPosition = {
  offset?: number
  first?: number
  fromStart?: boolean
  pages: number
}
export type ViewerLocation = {
  target: FileTarget
  size: number
  position: ReadingPosition
}

export function missingLines(target: FileTarget, total?: number) {
  if (!target.start || total === undefined || (target.end ?? target.start) <= total) {
    return
  }
  const label = lineLabel(target)
  return target.start > total
    ? `This file no longer contains ${label}.`
    : `Requested ${label}. The file ends at line ${total}.`
}

async function fetchPage(source: string, query: URLSearchParams, signal: AbortSignal) {
  const response = await fetch(source + '?' + query, { signal })
  if (!response.ok) {
    if (response.status === 422) throw new Error((await response.json()).error)
    throw new Error('This preview changed or expired. Refresh the file.')
  }
  return await response.json() as ViewerPage
}

/** Seek to a bounded window, then continue by byte so long lines stay intact. */
export async function* readViewerPages(
  source: string,
  signal: AbortSignal,
  location: ViewerLocation,
): AsyncGenerator<TextPreview, void> {
  const { target, size, position } = location
  const start = target.start ?? 1
  const seek = !position.fromStart && size > FILE_TEXT_MAX_BYTES
  let first = seek ? Math.max(1, start - 32) : 1
  let query = new URLSearchParams({ offset: String(first) })
  let shownBytes = 0
  let line = first
  let pages = 0
  while (!signal.aborted) {
    const page = await fetchPage(source, query, signal)
    if (!pages && first > (page.totalLines ?? Infinity)) {
      first = line = Math.max(1, page.totalLines! - 32)
      query = new URLSearchParams({ offset: String(first) })
      continue
    }
    const text = page.content
    shownBytes += new TextEncoder().encode(text).length
    line += text.split('\n').length - 1
    pages++
    const needsTarget = !position.fromStart && !!target.start
      && line <= (target.end ?? start)
      && shownBytes < MAX_TEXT_PREVIEW_BYTES
    yield {
      text,
      shownBytes,
      truncated: page.truncated,
      first,
      autoLoad: page.truncated && (pages < position.pages || needsTarget),
    }
    if (page.nextByteOffset === undefined) return
    query = new URLSearchParams({ byteOffset: String(page.nextByteOffset) })
  }
}
