export type ParticipantMentionKind = 'user' | 'agent'

export type ParticipantMentionCandidate = {
  id: string
  kind: ParticipantMentionKind
  name: string
}

export type ParticipantMentionMatch<
  T extends ParticipantMentionCandidate = ParticipantMentionCandidate,
> = {
  /** Offset of the leading `@`. */
  start: number
  /** Offset just past the mention's last character (including closing quote). */
  end: number
  /** Exact matched source text, including `@` and quotes when present. */
  raw: string
  /** Whether the source used the quoted `@"Name"` form. */
  quoted: boolean
  /** The matched participant candidate. */
  candidate: T
}

export type ActiveParticipantMention = {
  query: string
  start: number
  end: number
}

const AT_TRIGGER = /(?<![\\\w])@/g
const TRAILING_BOUNDARY = /[\s.,;:!?)\]}'"/*~]/
const ACTIVE_PARTICIPANT_PATTERN = new RegExp(
  '(?<![\\\\\\w])@(?:["\\u201C]([^"\\u201C\\u201D\\r\\n]*)|([^\\s@"\\u201C\\u201D]*))$',
)

type PreparedCandidate<T extends ParticipantMentionCandidate> = {
  candidate: T
  name: string
  lower: string
}

function prepareCandidates<T extends ParticipantMentionCandidate>(
  candidates: readonly T[],
): PreparedCandidate<T>[] {
  const prepared: PreparedCandidate<T>[] = []
  for (const candidate of candidates) {
    const name = candidate.name.trim()
    if (!name) continue
    prepared.push({ candidate, name, lower: name.toLowerCase() })
  }
  // Prefer longest names first so multi-word names win over shorter prefixes.
  prepared.sort((a, b) => b.name.length - a.name.length)
  return prepared
}

function matchQuotedMention<T extends ParticipantMentionCandidate>(
  text: string,
  start: number,
  prepared: readonly PreparedCandidate<T>[],
): ParticipantMentionMatch<T> | null {
  const open = text[start + 1]
  if (open !== '"' && open !== '\u201C') return null

  let closeIdx = -1
  for (let i = start + 2; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\r' || ch === '\n') return null
    if (ch === '"' || ch === '\u201D') {
      closeIdx = i
      break
    }
  }
  if (closeIdx < 0) return null

  const inner = text.slice(start + 2, closeIdx).trim().toLowerCase()
  if (!inner) return null

  const hit = prepared.find((entry) => entry.lower === inner)
  if (!hit) return null

  const end = closeIdx + 1
  return {
    start,
    end,
    raw: text.slice(start, end),
    quoted: true,
    candidate: hit.candidate,
  }
}

function matchUnquotedMention<T extends ParticipantMentionCandidate>(
  text: string,
  start: number,
  prepared: readonly PreparedCandidate<T>[],
): ParticipantMentionMatch<T> | null {
  const contentStart = start + 1
  for (const entry of prepared) {
    const end = contentStart + entry.name.length
    if (end > text.length) continue
    if (text.slice(contentStart, end).toLowerCase() !== entry.lower) continue
    if (end < text.length && !TRAILING_BOUNDARY.test(text[end]!)) continue

    return {
      start,
      end,
      raw: text.slice(start, end),
      quoted: false,
      candidate: entry.candidate,
    }
  }
  return null
}

/** Locate every participant `@mention` in `text` matching a known candidate. */
export function findParticipantMentions<T extends ParticipantMentionCandidate>(
  text: string,
  candidates: readonly T[],
): ParticipantMentionMatch<T>[] {
  if (!text.includes('@') || candidates.length === 0) return []

  const prepared = prepareCandidates(candidates)
  if (prepared.length === 0) return []

  const matches: ParticipantMentionMatch<T>[] = []
  let cursor = 0

  for (const trigger of text.matchAll(AT_TRIGGER)) {
    const start = trigger.index
    if (start < cursor) continue

    const match = matchQuotedMention(text, start, prepared)
      ?? matchUnquotedMention(text, start, prepared)
    if (!match) continue

    matches.push(match)
    cursor = match.end
  }

  return matches
}

/** Format a participant display name as an `@mention` token. */
export function participantMentionToken(name: string): string {
  const trimmed = name.trim()
  return trimmed ? `@${trimmed}` : '@'
}

/** Unescaped, in-progress `@participant` trigger under the caret. */
export function getActiveParticipantMention(
  text: string,
  caret: number,
): ActiveParticipantMention | null {
  const match = ACTIVE_PARTICIPANT_PATTERN.exec(text.slice(0, caret))
  if (!match) return null
  const query = match[1] ?? match[2] ?? ''
  return { query, start: caret - match[0].length, end: caret }
}
