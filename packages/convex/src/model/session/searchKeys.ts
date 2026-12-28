import type { Doc } from '../../_generated/dataModel'

export type EntryKey = Pick<Doc<'sessionSearchEntries'>, 'key' | 'p1' | 'p2' | 'p3'>

export const MAX_WORD_LENGTH = 128

const MAX_NAME_LENGTH = 400
// Convex search expressions accept at most 16 AND terms per query.
const MAX_SEARCH_TERMS = 16
const SEARCH_CURSOR_RE = /^\d{16}\.\d{5}:./

/** Effective searchable title matching what the sidebar displays. */
export function searchableTitle(
  session: Pick<Doc<'sessions'>, 'title' | 'firstMessagePreview'>,
) {
  return session.title || session.firstMessagePreview || ''
}

export function titleWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

/** Sort by the displayed timestamp, with a unique tie breaker across indexes. */
export function searchPosition(time: number, sessionId: string) {
  return (time ?? 0).toFixed(5).padStart(22, '0') + ':' + sessionId
}

/** Distinguishes search index cursors from Convex's opaque pagination cursors. */
export function isSearchCursor(cursor: string) {
  return SEARCH_CURSOR_RE.test(cursor)
}

/** Assign a shared prefix to only one word so each lookup hits a session once. */
export function wordKeys(words: string[]): EntryKey[] {
  const seen = new Set<string>()
  return words.map(word => {
    const row: EntryKey = { key: 'word:' + word }
    const letters = Array.from(word)
    for (const size of [1, 2, 3] as const) {
      if (size > letters.length) break
      const prefix = letters.slice(0, size).join('')
      if (!seen.has(prefix)) row[`p${size}`] = prefix
      seen.add(prefix)
    }
    return row
  })
}

/** Encode punctuation and spaces as part of a single searchable token. */
export function fragment(letters: string[]) {
  return 'x' + letters.map(c => c.codePointAt(0)!.toString(16).padStart(6, '0')).join('')
}

/** Builds searchable trigrams, or marks extremely long names for B-tree lookup. */
export function namePayload(name: string): { fragments: string; oversize?: boolean } {
  if (name.length > MAX_NAME_LENGTH) return { fragments: '', oversize: true }
  const letters = Array.from(name.toLowerCase())
  const tokens = letters.map((_, i) => fragment(letters.slice(i, i + 3)))
  return { fragments: [...new Set(tokens)].join(' ') }
}

/** Builds a multi-trigram AND search expression for substring matching. */
export function nameQuery(value: string) {
  const letters = Array.from(value.toLowerCase())
  if (letters.length <= 3) return fragment(letters)
  const last = letters.length - 3
  const indices: number[] = []
  if (Math.ceil(last / 3) + 1 <= MAX_SEARCH_TERMS) {
    for (let i = 0; i < last; i += 3) indices.push(i)
    indices.push(last)
  } else {
    const step = last / (MAX_SEARCH_TERMS - 1)
    for (let i = 0; i < MAX_SEARCH_TERMS; i++) {
      indices.push(Math.round(i * step))
    }
  }
  const tokens = indices.map(i => fragment(letters.slice(i, i + 3)))
  return [...new Set(tokens)].join(' ')
}
