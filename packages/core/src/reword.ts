export const REWORD_CONTEXT_STOPS = [
  0,
  1024,
  2048,
  4096,
  8192,
  16384,
  32768,
  65536,
  'full',
] as const

export type RewordContextLimit = typeof REWORD_CONTEXT_STOPS[number]

export type RewordContext = {
  before: RewordContextLimit
  after: RewordContextLimit
}

export const DEFAULT_REWORD_CONTEXT: RewordContext = {
  before: 'full',
  after: 0,
}

export const COLD_REWORD_CONTEXT: RewordContext = {
  before: 1024,
  after: 1024,
}

/** Preserves the earlier-message limit from legacy one-sided or checkbox settings. */
export function resolveRewordContext(
  context?: (RewordContext & { includeFullMessage?: boolean }) | RewordContextLimit,
): RewordContext {
  if (context === undefined) return DEFAULT_REWORD_CONTEXT
  return typeof context === 'object'
    ? { before: context.before, after: context.after }
    : { before: context, after: 0 }
}

export const MAX_REWORD_SELECTION_CHARS = 32_000
