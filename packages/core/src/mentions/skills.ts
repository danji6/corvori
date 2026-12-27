import { isSkillName } from '../skills/names'

const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]+$/
const CURRENCY_QUERY = /^\d[\d,._]*(?:[kmb]n?)?$/i

const QUOTED = '["\\u201C]([^"\\u201C\\u201D\\r\\n]*)["\\u201D]'
const BARE = '([^\\s$"\\u201C\\u201D]+)'
const SKILL_SCAN = new RegExp(`(?<![\\\\$\\w])\\$(?:${QUOTED}|${BARE})`, 'g')
const ACTIVE_SKILL_PATTERN = new RegExp(
  '(?<![\\\\$\\w])\\$(?:["\\u201C]([^"\\u201C\\u201D\\r\\n]*)|([^\\s$@"\\u201C\\u201D]*(?:@[^\\s$"\\u201C\\u201D]*)?))$',
)

export type SkillMentionMatch = {
  /** Offset of the leading `$`. */
  start: number
  /** Offset just past the mention's last meaningful character. */
  end: number
  /** Bare skill name or qualified `skill_id`, without `$` or quotes. */
  ref: string
  /** Base skill name (before `@origin` when qualified). */
  name: string
  /** Whether the mention explicitly qualified an origin (`@agent`, `@project:...`, `@toolkit:...`). */
  qualified: boolean
}

export type ActiveSkillMention = {
  query: string
  start: number
  end: number
}

/** Validates a bare skill name or qualified `skill_id`. */
export function parseSkillReference(
  raw: string,
): { ref: string; name: string; qualified: boolean } | null {
  const ref = raw.trim()
  if (!ref) return null

  const at = ref.indexOf('@')
  if (at < 0) {
    if (!isSkillName(ref) || CURRENCY_QUERY.test(ref)) return null
    return { ref, name: ref, qualified: false }
  }

  const name = ref.slice(0, at)
  const origin = ref.slice(at + 1)
  if (!isSkillName(name) || !isValidOrigin(origin)) return null
  return { ref, name, qualified: true }
}

/** Locate every `$skill` reference in `text`, returning spans and parsed refs. */
export function findSkillMentions(text: string): SkillMentionMatch[] {
  const matches: SkillMentionMatch[] = []
  for (const match of text.matchAll(SKILL_SCAN)) {
    const start = match.index
    if (match[1] !== undefined) {
      const parsed = parseSkillReference(match[1])
      if (parsed) {
        matches.push({ start, end: start + match[0].length, ...parsed })
      }
      continue
    }

    const token = match[2] ?? ''
    const trimmed = token.replace(TRAILING_PUNCTUATION, '')
    if (!trimmed) continue

    const end = start + 1 + trimmed.length
    // Leave `$x$` inline math and identifier continuations (`$a_b`, `$a.ts`) alone.
    if (text[end] === '$') continue
    const parsed = parseSkillReference(trimmed)
    if (parsed) matches.push({ start, end, ...parsed })
  }
  return matches
}

/** Extract all deduped `$skill` references from a message text in order. */
export function parseSkillMentions(text: string): string[] {
  const refs = new Set<string>()
  for (const { ref } of findSkillMentions(text)) refs.add(ref)
  return [...refs]
}

/** Format a skill mention token, qualifying (and quoting if needed) on collisions. */
export function skillMentionToken(
  skill: { name: string; skillId: string },
  ambiguous = false,
): string {
  const ref = ambiguous ? skill.skillId : skill.name
  return /\s/.test(ref) ? `$"${ref}"` : `$${ref}`
}

/** Unescaped, in-progress `$skill` trigger under the caret for the chat composer. */
export function getActiveSkillMention(
  text: string,
  caret: number,
): ActiveSkillMention | null {
  const prefix = text.slice(0, caret)
  const match = ACTIVE_SKILL_PATTERN.exec(prefix)
  if (!match) return null

  const query = match[1] ?? match[2] ?? ''
  if (query && CURRENCY_QUERY.test(query)) return null
  return { query, start: caret - match[0].length, end: caret }
}

function isValidOrigin(origin: string): boolean {
  if (origin === 'agent') return true
  if (origin.startsWith('project:')) return origin.length > 'project:'.length
  if (origin.startsWith('toolkit:')) return origin.length > 'toolkit:'.length
  return false
}
