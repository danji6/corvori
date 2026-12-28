/* global process,console */
import { spawn } from 'node:child_process'

const [runtime, command, ...args] = process.argv.slice(2)

if (!runtime || !command) {
  console.error(
    'Usage: node scripts/desktop/verify-smoke.mjs <runtime-dir> <window-cmd> [args...]',
  )
  process.exit(1)
}

/** Runs a verification script while buffering output so parallel logs stay readable. */
function runBuffered(label, cmd, cmdArgs) {
  return new Promise((resolve) => {
    const chunks = []
    const child = spawn(cmd, cmdArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })

    child.stdout.on('data', (chunk) => chunks.push({ stream: 'stdout', chunk }))
    child.stderr.on('data', (chunk) => chunks.push({ stream: 'stderr', chunk }))
    child.on('error', (error) => {
      chunks.push({ stream: 'stderr', chunk: `${error.stack ?? error.message}\n` })
      resolve({ code: 1, label, chunks })
    })
    child.on('close', (code, signal) => {
      const exitCode = code ?? (signal ? 1 : 0)
      resolve({ code: exitCode, label, chunks })
    })
  })
}

function flushResult(result) {
  const status = result.code === 0 ? 'passed' : `failed (exit ${result.code})`
  console.log(`\n=== ${result.label}: ${status} ===`)
  for (const { stream, chunk } of result.chunks) {
    process[stream].write(chunk)
  }
}

const results = await Promise.all([
  runBuffered('Runtime smoke', process.execPath, [
    'scripts/desktop/smoke.mjs',
    runtime,
  ]),
  runBuffered('Window smoke', command, args),
])

for (const result of results) flushResult(result)

const failed = results.find((result) => result.code !== 0)
if (failed) process.exit(failed.code)
