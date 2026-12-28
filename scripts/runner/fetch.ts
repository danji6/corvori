const DEFAULT_IDLE_TIMEOUT_MS = 30_000

export type FetchBytesOptions = {
  headers?: HeadersInit
  idleTimeoutMs?: number
  redirect?: RequestRedirect
  signal?: AbortSignal
}

/** Combines a timeout signal with an optional cancellation signal. */
export function combineSignals(
  timeoutMs: number,
  signal?: AbortSignal,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([timeout, signal]) : timeout
}

/** Fetches a URL and reads its body, aborting if the transfer stalls or shutdown starts. */
export async function fetchBytes(
  url: string,
  options: FetchBytesOptions = {},
): Promise<Uint8Array> {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const stall = new AbortController()
  const signal = options.signal
    ? AbortSignal.any([options.signal, stall.signal])
    : stall.signal

  signal.throwIfAborted()

  let timer: ReturnType<typeof setTimeout> | undefined
  const resetTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      stall.abort(new Error(`Timed out downloading ${url}`))
    }, idleTimeoutMs)
    timer.unref?.()
  }

  resetTimer()
  try {
    const response = await fetch(url, {
      headers: options.headers,
      redirect: options.redirect,
      signal,
    })
    if (!response.ok) {
      throw new Error(`Failed to download ${url}: ${response.status}`)
    }
    return await readResponseBytes(response, resetTimer)
  } finally {
    clearTimeout(timer)
  }
}

async function readResponseBytes(
  response: Response,
  onProgress: () => void,
): Promise<Uint8Array> {
  if (!response.body) {
    onProgress()
    return new Uint8Array(await response.arrayBuffer())
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      onProgress()
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }

  return concatBytes(chunks, total)
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}
