/** A personal directory resolved across authenticated server boundaries. */
export type AgentHome = {
  agentId: string
  homeId?: string
  originAgentId?: string
  ownerId: string
  path: string
  revision: number
}

export type SkillMetadata = {
  name: string
  description: string
}

export type SkillImportCandidate = {
  path: string
  metadata?: SkillMetadata
  error?: string
}

export type SkillImportPage = {
  entries: (SkillImportCandidate & { nextCursor: number })[]
  nextCursor: number
  isDone: boolean
}

export type SkillImportSummary = {
  installed: number
  skipped: number
  failed: number
}

export type SkillAvailability = {
  skills: boolean
}

export type SkillCatalogEntry = SkillMetadata & {
  skill_id?: string
  revision?: string
  origins?: string[]
  canonicalDirectory?: string
  origin?: string
  path: string
  error?: string
}

/** Lightweight skill row returned for composer `$skill` autocomplete. */
export type ComposerSkillEntry = {
  skillId: string
  name: string
  description: string
  origin: string
  path: string
}

export type SkillCatalogPage = {
  availability?: SkillAvailability
  entries: SkillCatalogEntry[]
  fingerprint: string
  cursor: string | null
  isDone: boolean
}

/** A bounded source window with a digest of all of its metadata. */
export type SkillCatalogSlice = {
  availability?: SkillAvailability
  entries: SkillCatalogEntry[]
  total: number
  fingerprint: string
}

/** Limits for pages and model reads. */
export const SKILL_PAGE_SIZE = 20
export const SKILL_HEADER_READ_BYTES = 50_000
