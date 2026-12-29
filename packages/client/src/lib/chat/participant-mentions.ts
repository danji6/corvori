import type { SessionParticipant } from './types'

/** Filters and ranks session participants for `@`-mention autocomplete. */
export function filterParticipantMentions(
  participants: readonly SessionParticipant[],
  query: string,
  limit = 20,
): SessionParticipant[] {
  const q = query.trim().toLowerCase()
  if (!q) {
    return [...participants].sort(byKindAndName).slice(0, limit)
  }

  const scored: Array<{ entry: SessionParticipant; score: number }> = []
  for (const entry of participants) {
    const name = entry.name.toLowerCase()
    let score = -1
    if (name === q) score = 0
    else if (name.startsWith(q)) score = 1
    else if (name.includes(q)) score = 2
    else if (isSubsequence(q, name)) score = 3
    if (score >= 0) scored.push({ entry, score })
  }

  scored.sort(
    (a, b) =>
      a.score - b.score
      || a.entry.name.length - b.entry.name.length
      || byKindAndName(a.entry, b.entry),
  )
  return scored.slice(0, limit).map((item) => item.entry)
}

function byKindAndName(a: SessionParticipant, b: SessionParticipant): number {
  if (a.kind !== b.kind) return a.kind === 'agent' ? -1 : 1
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
}

function isSubsequence(query: string, text: string): boolean {
  let i = 0
  for (let j = 0; j < text.length && i < query.length; j++) {
    if (text[j] === query[i]) i++
  }
  return i === query.length
}
