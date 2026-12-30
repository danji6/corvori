import { DEFAULT_BATCH_SIZE, type MigrationFunctionReference, Migrations, runToCompletion } from '@convex-dev/migrations'
import { SCHEMA_MIGRATION_VERSION, SCHEMA_MIGRATIONS, type SchemaMigrationName } from '@cv/core/migration-version'
import { getFunctionName } from 'convex/server'

import { components, internal } from '../../_generated/api'
import type { DataModel } from '../../_generated/dataModel'
import { type ActionCtx, internalMutation } from '../../_generated/server'

const WRITE_RATE_LIMIT_PATTERN = /too many writes per second/i
const WRITE_RATE_BACKOFF_MS = 1_100
const MAX_CONSECUTIVE_RATE_LIMIT_RETRIES = 6

export const migrations = new Migrations<DataModel>(components.migrations, {
  internalMutation,
})

type ReleaseMigrationEntry = {
  fn: MigrationFunctionReference
  batchSize?: number
}

const migrationFunctions: Record<SchemaMigrationName, ReleaseMigrationEntry> = {}

const releaseEntries: ReleaseMigrationEntry[] = SCHEMA_MIGRATIONS.map(
  name => migrationFunctions[name],
)

const releaseMigrations: MigrationFunctionReference[] = releaseEntries.map(
  entry => entry.fn,
)

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/** Detects Convex's committer write-throughput rate limit error. */
export function isWriteRateLimitError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return WRITE_RATE_LIMIT_PATTERN.test(message)
}

type WriteRateBackoffOptions<T> = {
  run: (batchSize?: number) => Promise<T>
  readProgress: () => Promise<number>
  sleep?: (ms: number) => Promise<void>
  initialBatchSize?: number
}

/** Retries migration batches after Convex's 1s write window, shrinking batch size on stalls. */
export async function runWithWriteRateBackoff<T>(
  options: WriteRateBackoffOptions<T>,
): Promise<T> {
  const sleep = options.sleep ?? delay
  let batchSize = options.initialBatchSize
  let lastProgress = -1
  let stalledAttempts = 0

  while (true) {
    try {
      return await options.run(batchSize)
    } catch (err) {
      if (!isWriteRateLimitError(err)) throw err
      const progress = await options.readProgress()
      if (progress > lastProgress) {
        lastProgress = progress
        stalledAttempts = 0
      } else {
        stalledAttempts += 1
        if (stalledAttempts >= MAX_CONSECUTIVE_RATE_LIMIT_RETRIES) throw err
        const current = batchSize ?? DEFAULT_BATCH_SIZE
        if (current > 1) batchSize = Math.max(1, Math.floor(current / 2))
      }
      await sleep(WRITE_RATE_BACKOFF_MS)
    }
  }
}

export async function applyRelease(ctx: ActionCtx): Promise<string> {
  await ctx.runMutation(internal.migrations._beginRelease, {
    targetVersion: SCHEMA_MIGRATION_VERSION,
  })
  const statuses = await migrations.getStatus(ctx, {
    migrations: releaseMigrations,
  })
  const completed = new Set(
    statuses.filter((status) => status.isDone).map((status) => status.name),
  )
  let applied = 0

  for (const entry of releaseEntries) {
    if (completed.has(getFunctionName(entry.fn))) continue
    await runWithWriteRateBackoff({
      initialBatchSize: entry.batchSize,
      readProgress: async () => {
        const [status] = await migrations.getStatus(ctx, {
          migrations: [entry.fn],
        })
        return status?.processed ?? 0
      },
      run: (batchSize) =>
        runToCompletion(
          ctx,
          components.migrations,
          entry.fn,
          batchSize ? { batchSize } : undefined,
        ),
    })
    applied += 1
  }

  return applied === 0
    ? 'No pending migrations.'
    : `Applied ${applied} migration${applied === 1 ? '' : 's'}.`
}

export async function completeRelease(ctx: ActionCtx): Promise<void> {
  const statuses = await migrations.getStatus(ctx, {
    migrations: releaseMigrations,
  })
  const incomplete = statuses.filter((status) => !status.isDone)
  if (incomplete.length > 0) {
    throw new Error(
      `Cannot complete release with ${incomplete.length} pending migrations`,
    )
  }

  await ctx.runMutation(internal.migrations._markReleaseComplete, {
    targetVersion: SCHEMA_MIGRATION_VERSION,
  })
}
