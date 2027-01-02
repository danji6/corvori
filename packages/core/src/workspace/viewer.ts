export const VIEWER_PATH = '/_file-viewer/'
export const VIEWER_LEASE_MS = 90_000
/** Maximum file size (1 MiB) loaded as a full editable document in the file pane. */
export const VIEWER_EDIT_MAX_BYTES = 1024 * 1024

export type ViewerReadonlyReason = 'too-large' | 'permissions'

export type ViewerFile = {
  path: string
  version: string
  token: string
  size: number
  kind: 'text' | 'image' | 'video'
  writable?: boolean
  readonlyReason?: ViewerReadonlyReason
}

export type ViewerDocument = {
  content: string
  version: string
  size: number
  lineEnding: '\r\n' | '\n'
  trailingNewline: boolean
}

export type ViewerSaveResult = {
  version: string
  size: number
}

export type ViewerPage = {
  content: string
  offset: number
  totalLines?: number
  truncated: boolean
  nextByteOffset?: number
}

export type FileTarget = {
  path: string
  start?: number
  end?: number
}

/** Identifies Markdown files that open in the rich TipTap editor by default. */
export function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(path)
}

/** Parse Markdown destinations without confusing a drive letter with a line. */
export function parseFileTarget(href: string): FileTarget | undefined {
  if (!/^(?:\/(?!\/)|[a-z]:[\\/])/i.test(href) || /[?#]/.test(href)) return
  const match = /:(\d+)(?:-(\d+))?$/.exec(href)
  let path: string
  try {
    path = decodeURIComponent(match ? href.slice(0, match.index) : href)
  } catch {
    return
  }
  if (/\p{Cc}/u.test(path) || /[\\/]$|^\/[/\\]/.test(path)) return
  if (!match) {
    if (/:(?:-?\d+[-:]|-[0-9])/.test(href.split('/').at(-1) ?? '')) return
    return { path }
  }
  const start = Number(match[1])
  const end = Number(match[2] ?? start)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return
  if (start < 1 || end < start) return
  return { path, start, end }
}

export function lineLabel({ start, end }: FileTarget) {
  if (!start) return ''
  return end && end !== start ? `lines ${start}–${end}` : `line ${start}`
}
