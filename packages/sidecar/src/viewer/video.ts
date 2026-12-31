import type { FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'

/** Resolve one browser media request, including suffix and open-ended ranges. */
export function videoRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (start > end || start >= size) return
  return { start, end }
}

type VideoSource = {
  file: FileHandle
  size: number
  mediaType: string
  signal: AbortSignal
}

/** Serve only the already verified file descriptor, even during a rename. */
export async function videoResponse(req: Request, source: VideoSource) {
  const { size, file, mediaType, signal } = source
  const headers = new Headers({
    'Content-Type': mediaType,
    'Accept-Ranges': 'bytes',
  })
  const head = req.method === 'HEAD'
  const range = head ? null : req.headers.get('range')
  const bounds = range ? videoRange(range, size) : { start: 0, end: size - 1 }
  if (!bounds) {
    await file.close()
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }

  const { start, end } = bounds
  headers.set('Content-Length', String(end - start + 1))
  if (range) {
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  if (head) {
    await file.close()
    return new Response(null, { headers })
  }
  const stream = file.createReadStream({ start, end, autoClose: true })
  const stop = () => stream.destroy()
  signal.addEventListener('abort', stop, { once: true })
  stream.once('close', () => signal.removeEventListener('abort', stop))
  // The Web Streams queue counts chunks. Keep read-ahead bounded during seeks.
  const body = Readable.toWeb(stream, { strategy: { highWaterMark: 1 } })

  return new Response(body as unknown as ReadableStream<Uint8Array>, {
    status: range ? 206 : 200,
    headers,
  })
}
