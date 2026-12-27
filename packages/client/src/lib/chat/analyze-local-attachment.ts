import { type AttachmentAnalysis, BINARY_ATTACHMENT_TYPE } from '@cv/core/attachment-kind'

const analyses = new WeakMap<File, Promise<AttachmentAnalysis>>()

/** Reuses a local file's analysis throughout the draft and send. */
export function analyzeLocalAttachment(file: File) {
  let analysis = analyses.get(file)
  if (!analysis) {
    analysis = import('@cv/core/attachment-analysis')
      .then(({ analyzeAttachment }) =>
        analyzeAttachment({
          size: file.size,
          read: async (start, end) =>
            new Uint8Array(
              await file.slice(start, end).arrayBuffer(),
            ),
        }, file.name)
      )
      .catch(() => ({
        kind: 'file',
        mediaType: BINARY_ATTACHMENT_TYPE,
      }))
    analyses.set(file, analysis)
  }
  return analysis
}
