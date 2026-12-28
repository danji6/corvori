import { existsSync, readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const suites = readdirSync(join(root, 'tests/features'), {
  withFileTypes: true,
})
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()

type TestBatch = {
  label: string
  targets: string[]
  weight: number
}

type CapturedResult = {
  code: number
  label: string
  stderr: string
  stdout: string
}

function testConcurrency() {
  const override = Number.parseInt(process.env.TEST_CONCURRENCY ?? '', 10)
  if (Number.isFinite(override) && override > 0) return override
  return Math.max(1, Math.min(availableParallelism(), 4))
}

async function writeAll(stream: NodeJS.WriteStream, text: string) {
  if (!text) return
  if (stream.write(text)) return
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      stream.off('drain', onDrain)
      stream.off('error', onError)
    }
    const onDrain = () => {
      cleanup()
      resolve()
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    stream.once('drain', onDrain)
    stream.once('error', onError)
  })
}

async function run(args: string[]) {
  const child = Bun.spawn([process.execPath, '--no-env-file', ...args], {
    cwd: root,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const code = await child.exited
  if (code !== 0) {
    process.exit(code)
  }
}

async function runCaptured(
  batch: TestBatch,
  args: string[],
): Promise<CapturedResult> {
  const env = process.stdout.isTTY
    ? { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR ?? '1' }
    : process.env
  const child = Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      'test',
      '--path-ignore-patterns',
      '**/browser/**',
      ...batch.targets,
      ...args,
    ],
    { cwd: root, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, label: batch.label, stderr, stdout }
}

async function printCaptured(result: CapturedResult) {
  await writeAll(process.stdout, result.stdout)
  await writeAll(process.stderr, result.stderr)
}

/** Prints failed batches last so CI logs always end with the actual failure. */
async function reportFailures(failures: CapturedResult[]) {
  for (const failure of failures) {
    await writeAll(
      process.stderr,
      `\n=== Failed test batch: ${failure.label} (exit ${failure.code}) ===\n`,
    )
    await printCaptured(failure)
  }
  const labels = failures.map((failure) => failure.label).join(', ')
  await writeAll(process.stderr, `\nFailed test batches: ${labels}\n`)
  process.exitCode = failures[0]!.code
}

/** Runs test batches concurrently while preserving readable per-batch output. */
async function runBatches(batches: TestBatch[], args: string[]) {
  const concurrency = Math.min(testConcurrency(), batches.length)
  if (concurrency <= 1) {
    for (const batch of batches) {
      await run([
        'test',
        '--path-ignore-patterns',
        '**/browser/**',
        ...batch.targets,
        ...args,
      ])
    }
    return
  }

  let next = 0
  let outputChain = Promise.resolve()
  const failures: CapturedResult[] = []

  const worker = async () => {
    while (failures.length === 0 && next < batches.length) {
      const batch = batches[next++]!
      const result = await runCaptured(batch, args)
      if (result.code === 0) {
        outputChain = outputChain.then(() => printCaptured(result))
      } else {
        failures.push(result)
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker))
  await outputChain
  if (failures.length > 0) await reportFailures(failures)
}

function listTestFiles(directory: string) {
  return readdirSync(join(root, directory), {
    recursive: true,
    encoding: 'utf8',
  })
    .filter((file) => /[._](test|spec)\.(js|jsx|ts|tsx|mjs|cjs|mts|cts)$/.test(file))
    .filter((file) => !file.split(/[\\/]/).includes('browser'))
    .sort()
    .map((file) => join(root, directory, file))
}

function suiteBatches(suite: string): TestBatch[] {
  const directory = `./tests/features/${suite}`
  const smoke = `./tests/smoke/${suite}.test.ts`
  const smokeTargets = existsSync(join(root, smoke)) ? [smoke] : []

  if (suite === 'ui') {
    // Use processes instead of Bun 1.3's unstable --isolate realm swaps.
    const targets = [...listTestFiles(directory), ...smokeTargets]
    return targets.map((target) => ({ label: target, targets: [target], weight: 1 }))
  }

  const weight = listTestFiles(directory).length + smokeTargets.length
  return [{ label: suite, targets: [directory, ...smokeTargets], weight }]
}

async function runSuite(suite: string, args: string[]) {
  await runBatches(suiteBatches(suite), args)
}

async function runAllSuites(args: string[]) {
  // Schedule the largest suites first to minimize tail latency across workers.
  const batches = suites
    .flatMap(suiteBatches)
    .sort((a, b) => b.weight - a.weight)
  await runBatches(batches, args)
}

async function runBrowser(args: string[]) {
  const [feature, ...flags] = args
  if (suites.includes(feature)) {
    if (!existsSync(join(root, 'tests/browser/specs', feature))) {
      throw new Error(`No browser tests for ${feature}.`)
    }
    args = [`${feature}/`, ...flags]
  }
  await run([
    'x',
    '--no-install',
    'playwright',
    'test',
    '--config',
    'tests/browser/playwright.config.ts',
    ...args,
  ])
}

async function main() {
  const [suite = 'smoke', ...args] = process.argv.slice(2)
  if (suite === '--help' || suite === '-h') {
    console.log('Usage: bun run tests <suite|all|smoke|browser> [native flags]')
    console.log(`Suites: ${suites.join(', ')}`)
    console.log(
      'Browser feature: bun run test:browser <feature> [native flags]',
    )
    return
  }
  if (suite === 'browser') {
    return runBrowser(args)
  }
  if (suite === 'smoke') {
    return run(['test', ...args])
  }
  if (suite === 'all') {
    return runAllSuites(args)
  }
  if (!suites.includes(suite)) {
    throw new Error(
      `Unknown suite: ${suite}. Choose ${suites.join(', ')}, smoke, all, or browser.`,
    )
  }
  await runSuite(suite, args)
}

await main().catch((error: Error) => {
  console.error(error.message)
  process.exit(1)
})
