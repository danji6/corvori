import { SaxesParser } from 'saxes'

import { detectAttachmentAudio } from './attachment-audio'
import { hasNonTextTextSignature, hasPdfSignature, isKnownBinaryFilename } from './attachment-binary'
import { ATTACHMENT_ANALYSIS_BYTES, type AttachmentAnalysis, type AttachmentKind, attachmentKind, BINARY_ATTACHMENT_TYPE, RASTER_ATTACHMENT_TYPES, SVG_ATTACHMENT_TYPE } from './attachment-kind'
import { hasMp4Signature, hasWebmSignature } from './attachment-video'
import { readImageHeader } from './image-header'
import { isTextFilename } from './workspace/files'

export {
  ATTACHMENT_ANALYSIS_BYTES,
  type AttachmentAnalysis,
  type AttachmentKind,
  attachmentKind,
  BINARY_ATTACHMENT_TYPE,
}

const rasterTypes = RASTER_ATTACHMENT_TYPES
const svgType = SVG_ATTACHMENT_TYPE
const textType = 'text/plain'

type AttachmentSource = {
  size: number
  read: (start: number, end: number) => Promise<Uint8Array>
}

/** Inspects bounded file headers using the same rules in both upload runtimes. */
export async function analyzeAttachment(
  source: AttachmentSource,
  filename: string,
): Promise<AttachmentAnalysis> {
  const end = Math.min(source.size, ATTACHMENT_ANALYSIS_BYTES)
  const bytes = end ? await source.read(0, end) : new Uint8Array()
  const image = readImageHeader(bytes)

  const rasterType = image?.type && rasterTypes[image.type]
  if (rasterType) {
    return {
      kind: 'image',
      mediaType: rasterType,
      imageDimensions: image.imageDimensions,
    }
  }

  if (hasMp4Signature(bytes)) return { kind: 'video', mediaType: 'video/mp4' }
  if (hasWebmSignature(bytes)) return { kind: 'video', mediaType: 'video/webm' }
  const audioType = await detectAttachmentAudio(bytes,
    (offset) =>
      offset + 4 <= source.size
        ? source.read(offset, offset + 4)
        : Promise.resolve(new Uint8Array()))
  if (audioType) return { kind: 'file', mediaType: audioType }
  if (hasPdfSignature(bytes)) {
    return { kind: 'file', mediaType: 'application/pdf' }
  }

  const partial = end < source.size
  const sample = readTextSample(bytes, partial)
  const svgSample = sample ?? readUtf16XmlSample(bytes, partial)

  if (svgSample !== undefined && isSvg(svgSample)) {
    return { kind: 'image', mediaType: svgType }
  }
  if (sample !== undefined && isPlainTextSample(sample, filename)) {
    return { kind: 'text', mediaType: textType }
  }

  return { kind: 'file', mediaType: BINARY_ATTACHMENT_TYPE }
}

function isPlainTextSample(sample: string, filename: string) {
  if (isTextFilename(filename)) return true
  if (!sample) return false
  if (hasNonTextTextSignature(sample)) return false
  return !isKnownBinaryFilename(filename)
}

function readTextSample(bytes: Uint8Array, partial: boolean) {
  const binary = bytes.some(isBinaryControlByte)
  if (binary) return
  return decodeSample(bytes, partial, 'utf-8')
}

function isBinaryControlByte(byte: number) {
  return byte < 9 || (byte > 13 && byte < 32) || byte === 0x7f
}

function readUtf16XmlSample(bytes: Uint8Array, partial: boolean) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeSample(bytes, partial, 'utf-16le')
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeSample(bytes, partial, 'utf-16be')
  }
}

function decodeSample(bytes: Uint8Array, partial: boolean, encoding: string) {
  try {
    // A partial sample can end in the middle of a UTF-8 character.
    return new TextDecoder(encoding, { fatal: true }).decode(bytes, {
      stream: partial,
    })
  } catch {
    return undefined
  }
}

function isSvg(sample: string) {
  if (!sample.trimStart().startsWith('<')) return false
  const parser = new SaxesParser({ xmlns: true })
  const rootFound = new Error()
  let svg = false

  parser.on('opentag', ({ local, uri }) => {
    svg = local === 'svg' && uri === 'http://www.w3.org/2000/svg'
    throw rootFound
  })
  try {
    parser.write(sample)
  } catch (error) {
    return error === rootFound && svg
  }

  return false
}
