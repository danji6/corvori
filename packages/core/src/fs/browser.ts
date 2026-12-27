export type FilePickerMode = 'directory' | 'file' | 'any'

export type FileEntryKind = 'directory' | 'file'

export type FileBrowserEntry = {
  name: string
  path: string
  kind: FileEntryKind
}

export type FileBrowserListing = {
  path: string
  parent?: string
  entries: FileBrowserEntry[]
  /** Set when the requested path resolved to a file inside `path`. */
  selectedPath?: string
  truncated?: boolean
}

export type PathCompletionResult = {
  query: string
  parentPath: string
  entries: FileBrowserEntry[]
}

const MAX_ENTRY_NAME_LENGTH = 255
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:[/\\]/

/** Validate a single directory or file entry name (no path separators). */
export function validateEntryName(raw: string): string | null {
  const name = raw.trim()
  if (!name) return 'Name is required'
  if (name === '.' || name === '..') return 'Invalid name'
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) {
    return 'Name cannot contain path separators'
  }
  if (name.length > MAX_ENTRY_NAME_LENGTH) return 'Name is too long'
  return null
}

/** Normalize file extensions to lowercase with a leading dot. */
export function normalizeExtensions(
  extensions?: readonly string[],
): string[] {
  if (!extensions || extensions.length === 0) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of extensions) {
    const trimmed = raw.trim().toLowerCase()
    if (!trimmed) continue
    const ext = trimmed.startsWith('.') ? trimmed : `.${trimmed}`
    if (!seen.has(ext)) {
      seen.add(ext)
      result.push(ext)
    }
  }
  return result
}

/** Check whether a file name matches any normalized extension filter. */
export function matchesExtension(
  filename: string,
  normalizedExtensions: readonly string[],
): boolean {
  if (normalizedExtensions.length === 0) return true
  const lower = filename.toLowerCase()
  return normalizedExtensions.some((ext) => lower.endsWith(ext))
}

/** Determine whether user input looks like a filesystem path rather than a fuzzy keyword. */
export function looksLikePath(input: string): boolean {
  const value = input.trim()
  if (!value) return false
  if (
    value === '~'
    || value.startsWith('~/')
    || value.startsWith('~\\')
    || value.startsWith('/')
    || value.startsWith('\\')
    || value.startsWith('./')
    || value.startsWith('../')
    || WINDOWS_DRIVE_PREFIX.test(value)
  ) {
    return true
  }
  return value.includes('/') || value.includes('\\')
}

/** Split a typed path into its parent directory and partial name prefix for completion. */
export function splitPathForCompletion(
  input: string,
): { dir: string; prefix: string } | null {
  const value = input.trim()
  if (!looksLikePath(value)) return null
  if (value === '~' || value === '~/' || value === '~\\') {
    return { dir: '~', prefix: '' }
  }

  const lastSlash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  if (lastSlash === -1) return null

  const prefix = value.slice(lastSlash + 1)
  if (lastSlash === 0) {
    return { dir: value[0]!, prefix }
  }

  const rawDir = value.slice(0, lastSlash)
  // Preserve Windows drive roots like `C:\` when completing direct children
  if (/^[a-zA-Z]:$/.test(rawDir)) {
    return { dir: `${rawDir}${value[lastSlash]}`, prefix }
  }
  return { dir: rawDir, prefix }
}

/** Return the selection end index for renaming an entry (stem before final extension for files). */
export function fileNameStemLength(name: string, kind: FileEntryKind): number {
  if (kind === 'directory') return name.length
  const dot = name.lastIndexOf('.')
  // Keep dotfiles like `.env` fully selected
  return dot > 0 ? dot : name.length
}
