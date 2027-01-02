export type AddressFileQuery = {
  /** Leading trigger (`%`), or empty string when browsing files directly. */
  prefix: '%' | ''
  /** Normalized workspace path/search query without quotes or trailing `:line`. */
  query: string
  /** Optional 1-based line start when the user appended `:start` or `:start-end`. */
  start?: number
  /** Optional 1-based line end (equals `start` for single-line targets). */
  end?: number
  /** Set when the user appended an invalid line range like `:0` or `:20-10`. */
  invalidLine?: boolean
}

const LINE_SUFFIX = /:(\d+)(?:-(\d+))?$/
const OPENING_QUOTE = /^["\u201C]/
const CLOSING_QUOTE = /["\u201D]$/

/** Extracts an optional `:line` or `:start-end` suffix from a workspace path. */
function splitLineSuffix(body: string) {
  const trimmedEnd = body.trimEnd()
  const match = LINE_SUFFIX.exec(trimmedEnd)
  if (!match) return { pathPart: body }

  const candidatePath = trimmedEnd.slice(0, match.index)
  if (!candidatePath || candidatePath.endsWith('://')) {
    return { pathPart: body }
  }

  const start = Number(match[1])
  const end = Number(match[2] ?? match[1])
  const valid = Number.isSafeInteger(start)
    && Number.isSafeInteger(end)
    && start >= 1
    && end >= start

  return valid
    ? { pathPart: candidatePath, start, end }
    : { pathPart: candidatePath, invalidLine: true as const }
}

/** Strips optional surrounding quotes while preserving spaces inside unclosed quotes. */
function unquoteQuery(value: string): string {
  if (OPENING_QUOTE.test(value)) {
    const withoutOpen = value.replace(OPENING_QUOTE, '')
    const trimmed = withoutOpen.trimEnd()
    return CLOSING_QUOTE.test(trimmed)
      ? trimmed.replace(CLOSING_QUOTE, '')
      : withoutOpen
  }
  return value.trimEnd()
}

/** Parses `%file` or files-only bar input into a workspace query and optional line range. */
export function parseAddressFileQuery(
  raw: string,
  filesOnly: boolean,
): AddressFileQuery | null {
  const trimmed = raw.trimStart()
  if (!trimmed) return null

  let prefix: '%' | '' = ''
  let body = trimmed
  if (trimmed[0] === '%') {
    prefix = '%'
    body = trimmed.slice(1)
  } else if (!filesOnly) {
    return null
  }

  const { pathPart, start, end, invalidLine } = splitLineSuffix(body)

  return {
    prefix,
    query: unquoteQuery(pathPart),
    ...(start !== undefined ? { start, end } : {}),
    ...(invalidLine ? { invalidLine: true } : {}),
  }
}
