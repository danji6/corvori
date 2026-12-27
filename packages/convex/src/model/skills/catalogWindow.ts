import { sha256 } from '@cv/core/sha256'
import { SKILL_CATALOG_CHARACTERS } from '@cv/core/skills/catalog'
import { SKILL_PAGE_SIZE } from '@cv/core/skills/types'
import type { SkillCatalogPage, SkillCatalogSlice } from '@cv/core/skills/types'

export type CatalogRequest = {
  cursor?: string | null
  search?: string
  exactName?: string
  compact?: boolean
  limit?: number
}

/** Validates continuation against the complete merged metadata, including entries outside the page. */
export class CatalogWindow {
  private readonly cursor: ReturnType<typeof parseCursor>
  constructor(
    private readonly agentId: string,
    private readonly input: CatalogRequest,
  ) {
    this.cursor = parseCursor(input.cursor, input.search)
  }

  sourceOptions() {
    return {
      offset: this.cursor.offset,
      search: this.input.search,
      exactName: this.input.exactName,
      limit: this.input.exactName ? 5000 : this.pageLimit(),
      characterBudget: this.input.compact
        ? SKILL_CATALOG_CHARACTERS - 1000
        : undefined,
    }
  }

  private pageLimit() {
    if (this.input.limit !== undefined) {
      return Math.max(0, Math.min(5000, Math.floor(this.input.limit)))
    }
    return this.input.compact ? SKILL_CATALOG_CHARACTERS : SKILL_PAGE_SIZE
  }

  async finish(page?: SkillCatalogSlice): Promise<SkillCatalogPage> {
    const fingerprint = await sha256(
      JSON.stringify([this.agentId, page?.fingerprint ?? '']),
    )
    const catalogChanged =
      this.cursor.fingerprint && this.cursor.fingerprint !== fingerprint
    if (catalogChanged)
      throw new Error(
        'Skill catalog changed. Restart list_skills without a cursor.',
      )
    const entries = page?.entries ?? []
    const offset = this.cursor.offset + entries.length
    const isDone = offset >= (page?.total ?? 0)
    return {
      entries,
      availability: page?.availability,
      fingerprint,
      isDone,
      cursor: isDone
        ? null
        : JSON.stringify({
            offset,
            fingerprint,
            search: this.input.search ?? '',
          }),
    }
  }
}

function parseCursor(value: string | null | undefined, search = '') {
  if (!value) return { offset: 0, fingerprint: undefined }
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    const offset = Number(parsed.offset)
    const validOffset = Number.isSafeInteger(offset) && offset >= 0
    const matchingRequest =
      typeof parsed.fingerprint === 'string' && parsed.search === search
    if (!validOffset || !matchingRequest) throw new Error('Invalid cursor')
    return { offset, fingerprint: parsed.fingerprint }
  } catch {
    throw new Error(
      'Invalid skill cursor. Restart list_skills without a cursor.',
    )
  }
}
