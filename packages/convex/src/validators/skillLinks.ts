import { type Infer, v } from 'convex/values'

export const skillTextSnapshotValidator = v.object({
  kind: v.literal('text'),
  path: v.string(),
  content: v.string(),
  truncated: v.boolean(),
})

export const skillSkippedSnapshotValidator = v.object({
  kind: v.literal('skipped'),
  path: v.string(),
  reason: v.string(),
})

export const skillLinkSnapshotValidator = v.union(
  skillTextSnapshotValidator,
  skillSkippedSnapshotValidator,
)

export const resolvedSkillLinkValidator = v.object({
  name: v.string(),
  skillId: v.string(),
  path: v.string(),
  origin: v.optional(v.string()),
  snapshot: v.optional(skillLinkSnapshotValidator),
})

export type ResolvedSkillLink = Infer<typeof resolvedSkillLinkValidator>
