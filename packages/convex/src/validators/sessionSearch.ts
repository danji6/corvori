import { v } from 'convex/values'

export const searchEntry = v.object({
  userId: v.id('users'),
  sessionId: v.id('sessions'),
  userHidden: v.optional(v.boolean()),
  membershipId: v.id('userSessions'),
  position: v.string(),
  key: v.string(),
  p1: v.optional(v.string()),
  p2: v.optional(v.string()),
  p3: v.optional(v.string()),
})

export const searchName = v.object({
  userId: v.id('users'),
  key: v.string(),
  kind: v.union(v.literal('agent'), v.literal('user'), v.literal('folder')),
  scope: v.union(v.literal('participant'), v.literal('folder')),
  fragments: v.string(),
  oversize: v.optional(v.boolean()),
})
