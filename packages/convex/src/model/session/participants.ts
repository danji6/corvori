import { toDisplayName } from '@cv/core/utils/names'

import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import type { AuthQueryCtx } from '../../functions'
import { mergeAuthorProfile, readLiveProfile } from './authorProfiles'
import { getAccess } from './memberships'
import type { SessionParticipant } from './types'

export type ResolvedSessionParticipant = SessionParticipant & {
  /** Base profile name before session overrides, used for fallback mention matching. */
  baseName?: string
}

/** Lists user IDs belonging to a session (cold table with legacy fallback). */
export async function listSessionUserIds(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<Id<'users'>[]> {
  const coldMembers = await ctx.db
    .query('sessionMembers')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()
  if (coldMembers.length > 0) return coldMembers.map((member) => member.userId)

  const memberships = await ctx.db
    .query('userSessions')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()
  return memberships.map((member) => member.userId)
}

/** Resolves every human member and linked agent in a session with profile overrides. */
export async function listSessionParticipants(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<ResolvedSessionParticipant[]> {
  const [memberUserIds, links, overrides] = await Promise.all([
    listSessionUserIds(ctx, sessionId),
    ctx.db
      .query('sessionAgents')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .collect(),
    ctx.db
      .query('sessionProfiles')
      .withIndex('by_sessionId_sender', (q) => q.eq('sessionId', sessionId))
      .collect(),
  ])

  const overrideBySender = new Map(
    overrides.map((override) => [
      `${override.sender.type}:${override.sender.id}`,
      override,
    ]),
  )

  const [users, agents] = await Promise.all([
    Promise.all(
      memberUserIds.map(async (userId): Promise<ResolvedSessionParticipant> => {
        const live = await readLiveProfile(ctx, { type: 'user', id: userId })
        const profile = mergeAuthorProfile(
          'user',
          overrideBySender.get(`user:${userId}`),
          live,
        )
        return {
          id: userId,
          kind: 'user',
          name: toDisplayName(profile.name),
          baseName: live.name,
          avatarId: profile.avatarId,
        }
      }),
    ),
    Promise.all(
      links.map(async (link): Promise<ResolvedSessionParticipant | null> => {
        const live = await readLiveProfile(ctx, {
          type: 'agent',
          id: link.agentId,
        })
        if (!live.exists) return null
        const profile = mergeAuthorProfile(
          'agent',
          overrideBySender.get(`agent:${link.agentId}`),
          live,
        )
        return {
          id: link.agentId,
          kind: 'agent',
          name: toDisplayName(profile.name),
          baseName: live.name,
          avatarId: profile.avatarId,
        }
      }),
    ),
  ])

  return [
    ...users,
    ...agents.filter(
      (agent): agent is ResolvedSessionParticipant => agent !== null,
    ),
  ]
}

/** Public session participant projection for the composer and mention popovers. */
export async function listParticipants(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
): Promise<SessionParticipant[]> {
  if (!(await getAccess(ctx, sessionId, ctx.userId))) return []

  const participants = await listSessionParticipants(ctx, sessionId)
  return participants.map(({ id, kind, name, avatarId }) => ({
    id,
    kind,
    name,
    avatarId,
  }))
}
