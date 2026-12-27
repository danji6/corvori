import type { ComposerSkillEntry } from '@cv/core/skills/types'

/** Names that appear across more than one skill origin in the catalog. */
export function ambiguousSkillNames(
  skills: readonly ComposerSkillEntry[],
): Set<string> {
  const counts = new Map<string, number>()
  for (const skill of skills) {
    counts.set(skill.name, (counts.get(skill.name) ?? 0) + 1)
  }
  const ambiguous = new Set<string>()
  for (const [name, count] of counts) {
    if (count > 1) ambiguous.add(name)
  }
  return ambiguous
}

/** Filters and ranks available skills for `$`-mention autocomplete. */
export function filterSkillMentions(
  skills: readonly ComposerSkillEntry[],
  query: string,
  limit = 50,
): ComposerSkillEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) {
    return [...skills].sort(byNameAndOrigin).slice(0, limit)
  }

  const scored: Array<{ entry: ComposerSkillEntry; score: number }> = []
  const byIdOnly = q.includes('@')

  for (const entry of skills) {
    const name = entry.name.toLowerCase()
    const skillId = entry.skillId.toLowerCase()
    const description = entry.description.toLowerCase()
    const origin = entry.origin.toLowerCase()
    let score = -1

    if (byIdOnly) {
      if (skillId.startsWith(q)) score = 0
      else if (skillId.includes(q)) score = 1
      else if (isSubsequence(q, skillId)) score = 2
    } else if (name === q) {
      score = 0
    } else if (name.startsWith(q)) {
      score = 1
    } else if (name.includes(q)) {
      score = 2
    } else if (skillId.includes(q)) {
      score = 3
    } else if (description.includes(q) || origin.includes(q)) {
      score = 4
    } else if (isSubsequence(q, name)) {
      score = 5
    }

    if (score >= 0) scored.push({ entry, score })
  }

  scored.sort(
    (a, b) =>
      a.score - b.score
      || a.entry.name.length - b.entry.name.length
      || byNameAndOrigin(a.entry, b.entry),
  )
  return scored.slice(0, limit).map((item) => item.entry)
}

function byNameAndOrigin(a: ComposerSkillEntry, b: ComposerSkillEntry): number {
  return (
    a.name.localeCompare(b.name)
    || a.origin.localeCompare(b.origin)
    || a.skillId.localeCompare(b.skillId)
  )
}

function isSubsequence(query: string, text: string): boolean {
  let i = 0
  for (let j = 0; j < text.length && i < query.length; j++) {
    if (text[j] === query[i]) i++
  }
  return i === query.length
}
