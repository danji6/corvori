import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import type { StreamCommand } from '../../validators/streams'
import { applyPositionRange, findLatestByType } from '../session/segmentReader'
import { clipSlices, getSessionSegments } from '../session/segments'

/** Sorts strictly before every valid `messagePosition`. */
export const MIN_POSITION = ''

/** Sorts strictly after every valid `messagePosition`. */
export const MAX_POSITION = '\uffff'

type HistoryStream = Pick<
  Doc<'streams'>,
  'sessionId' | 'contextBoundaryPosition' | 'command'
>

/** Retry and resume write to a historical message with a fixed history ceiling. */
export function isHistoricalTurn(command: StreamCommand) {
  return (
    command.kind === 'retry'
    || (command.kind === 'invoke' && command.preserveContextBoundary === true)
  )
}

export function replaysProcessingMessage(command: StreamCommand) {
  return command.kind === 'invoke' || command.kind === 'retry'
}

export function canCheckCompactionThreshold(command: StreamCommand) {
  return (
    command.kind === 'invoke'
    && !isHistoricalTurn(command)
    && !command.skipThresholdCompaction
  )
}

/** Keeps the current input batch as the anchor after a threshold summary. */
export function latestClaimAnchor(ctx: QueryCtx, stream: Doc<'streams'>) {
  const resumed = stream.command.kind === 'invoke'
    && stream.command.skipThresholdCompaction
  return latestHistoryAnchor(ctx, stream.sessionId, undefined, !resumed)
}

export function historyUpperBound(stream: HistoryStream): string {
  return (
    stream.contextBoundaryPosition
      ?? (isHistoricalTurn(stream.command) ? MIN_POSITION : MAX_POSITION)
  )
}

/** Returns the last reset visible at this turn's history upper bound. */
export async function latestContextReset(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  upper: string,
) {
  const slices = await getSessionSegments(ctx, sessionId)
  return findLatestByType(ctx, slices, {
    type: 'contextReset',
    status: 'done',
    bounds: { upper, upperInclusive: true },
  })
}

/** Finds the newest content or reset that can serve as a turn's upper bound. */
export async function latestHistoryAnchor(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  before?: string,
  includeSummary = true,
) {
  const slices = await getSessionSegments(ctx, sessionId)
  const bounds = before === undefined
    ? {}
    : { upper: before, upperInclusive: false }

  const [message, reset] = await Promise.all([
    latestEligibleContent(ctx, slices, bounds, includeSummary),
    findLatestByType(ctx, slices, {
      type: 'contextReset',
      status: 'done',
      bounds,
    }),
  ])

  return reset && (!message || reset.position > message.position)
    ? reset
    : message
}

async function latestEligibleContent(
  ctx: QueryCtx,
  slices: Awaited<ReturnType<typeof getSessionSegments>>,
  bounds: { upper?: string; upperInclusive?: boolean },
  includeSummary: boolean,
): Promise<Doc<'messages'> | null> {
  const clipped = [...clipSlices(slices, bounds)].reverse()
  for (const slice of clipped) {
    const query = ctx.db
      .query('messages')
      .withIndex('by_segmentId_status_contextEligible_position',
        (q) =>
          applyPositionRange(
            q
              .eq('segmentId', slice.segmentId)
              .eq('status', 'done')
              .eq('contextEligible', true),
            slice,
          ))
      .order('desc')

    if (includeSummary) {
      const hit = await query.first()
      if (hit) return hit
      continue
    }

    for await (const row of query) {
      if (row.type !== 'summary') return row
    }
  }
  return null
}

/** Resolves the exclusive history floor and the summary carried across it. */
export async function resolveHistoryBoundary(
  ctx: QueryCtx,
  stream: HistoryStream,
) {
  const { sessionId, command } = stream
  const historical = isHistoricalTurn(command)
  return readHistoryBoundary(ctx, sessionId, historyUpperBound(stream), historical)
}

/** Resolves the history floor at a position ceiling. */
export async function readHistoryBoundary(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  upper: string,
  historical: boolean,
) {
  const slices = await getSessionSegments(ctx, sessionId)
  const reset = await findLatestByType(ctx, slices, {
    type: 'contextReset',
    status: 'done',
    bounds: { upper, upperInclusive: true },
  })
  const resetAt = reset?.position ?? MIN_POSITION

  const summary = await findLatestByType(ctx, slices, {
    type: 'summary',
    status: 'done',
    bounds: {
      lower: resetAt,
      lowerInclusive: false,
      ...(historical && { upper, upperInclusive: true }),
    },
    predicate: (row) => {
      if (!row.contextEligible) return false
      // A summary can be created after a queued message it did not summarize.
      const logical = row.summaryBoundaryPosition ?? row.position
      return logical >= resetAt && logical <= upper
    },
  })

  const floor = summary?.summaryBoundaryPosition ?? summary?.position
  return { upper, floor: floor ?? resetAt, resetAt, summary }
}
