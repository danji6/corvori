import { isKnownTextMediaType } from './workspace/files'

export const ATTACHMENT_ANALYSIS_BYTES = 256 * 1024
export const BINARY_ATTACHMENT_TYPE = 'application/octet-stream'

export const RASTER_ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

export const SVG_ATTACHMENT_TYPE = 'image/svg+xml'

const videoTypes = ['video/mp4', 'video/webm']
const imageTypes = [
  ...Object.values(RASTER_ATTACHMENT_TYPES),
  SVG_ATTACHMENT_TYPE,
]

export type AttachmentKind = 'image' | 'video' | 'text' | 'file'

export type AttachmentAnalysis = {
  mediaType: string
  kind: AttachmentKind
  imageDimensions?: { width: number; height: number }
}

/** Maps canonical MIME types to the preview supported for a chat upload. */
export function attachmentKind(mediaType: string): AttachmentKind {
  if (imageTypes.includes(mediaType)) return 'image'
  if (videoTypes.includes(mediaType)) return 'video'
  return isKnownTextMediaType(mediaType) ? 'text' : 'file'
}
