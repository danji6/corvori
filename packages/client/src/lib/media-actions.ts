import { downloadAttachment, nativeDownloadUrl } from '@/lib/chat/attachment-download'
import { writeClipboardText } from '@/lib/clipboard'
import { ImageTool } from '@/lib/io'
import { toast, toastError } from '@/lib/notifications'
import { download } from '@/lib/utils'
import { browserUrl } from '@cv/core/browser'

type Original = File | string

export type MediaSource = {
  original?: Original
  filename: string
  link?: string
}

export function mediaLink(url?: string) {
  return url && browserUrl(url) ? url : undefined
}

export function standaloneImage(src: string): MediaSource {
  const url = URL.parse(src, document.baseURI)
  const link = mediaLink(url?.href)
  const name = link && url?.pathname.split('/').pop()
  return { original: src, filename: name || 'image', link }
}

export async function copyImage(original: Original) {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      throw new Error('Image copying is unavailable in this browser')
    }
    // Start the write within the user gesture, before fetching or decoding.
    const png = new ImageTool(original).format('image/png').toBlob()
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    toast.success('Image copied')
  } catch (error) {
    toastError(error, 'Failed to copy image')
  }
}

export async function copyLink(link: string) {
  try {
    await writeClipboardText(link)
    toast.success('Link copied')
  } catch (error) {
    toastError(error, 'Failed to copy link')
  }
}

export function downloadMedia({ original, filename }: MediaSource) {
  if (!original) return
  if (typeof original === 'string') return downloadAttachment(original, filename)
  download(original, filename)
}

type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>

async function originalStream(original: Original, filename: string) {
  if (typeof original !== 'string') return original.stream()
  const url = new URL(original, window.location.href)
  const response = await fetch(nativeDownloadUrl(url, filename) ?? url)
  if (!response.ok || !response.body) {
    throw new Error('Failed to fetch the original file')
  }
  return response.body
}

export async function saveMediaAs(source: MediaSource) {
  const { original, filename } = source
  if (!original) return
  const picker = (window as Window & { showSaveFilePicker?: SavePicker })
    .showSaveFilePicker
  try {
    if (!picker) {
      const name = window.prompt('Save as', filename)?.trim()
      if (name) await downloadMedia({ ...source, filename: name })
      return
    }

    const handle = await picker.call(window, { suggestedName: filename })
    const stream = await originalStream(original, filename)
    await stream.pipeTo(await handle.createWritable())
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    toastError(error, 'Failed to save file')
  }
}
