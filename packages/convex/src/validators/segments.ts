import { type Infer, v } from 'convex/values'

/** One contiguous, ordered slice of a segment visible to a session. */
export const sessionSegmentSliceValidator = v.object({
  segmentId: v.id('messageSegments'),
  /** Exclusive lower bound: position > afterPosition. */
  afterPosition: v.optional(v.string()),
  /** Upper bound: position <= upToPosition (or < when upToExclusive is true). */
  upToPosition: v.optional(v.string()),
  upToExclusive: v.optional(v.boolean()),
})
export type SessionSegmentSlice = Infer<typeof sessionSegmentSliceValidator>

/** A contiguous, append-only container of messages shared across branches. */
export const messageSegmentSchema = v.object({
  /** Maximum upToPosition referenced by another session; <= is immutable. */
  frozenThroughPosition: v.optional(v.string()),
  /** Advisory origin session that created this segment. */
  originSessionId: v.optional(v.id('sessions')),
})

/** Join table linking sessions to segments for refcounted GC and auth. */
export const sessionSegmentLinkSchema = v.object({
  sessionId: v.id('sessions'),
  segmentId: v.id('messageSegments'),
  order: v.number(),
  afterPosition: v.optional(v.string()),
  upToPosition: v.optional(v.string()),
  upToExclusive: v.optional(v.boolean()),
})
export type SessionSegmentLink = Infer<typeof sessionSegmentLinkSchema>

/** Refcount for storage blobs shared across CoW-cloned messageContents rows. */
export const storageBlobRefSchema = v.object({
  storageId: v.id('_storage'),
  count: v.number(),
})
