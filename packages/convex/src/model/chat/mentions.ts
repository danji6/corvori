import { findParticipantMentions, type ParticipantMentionCandidate } from '@cv/core/mentions/participants'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { MessageMention, MessageMentionHint } from '../../validators/messages'
import { listSelectedSegments } from '../messageContents'
import { isTextPart } from '../messages'
import { listSessionParticipants, type ResolvedSessionParticipant } from '../session/participants'

export type ResolveMentionsOptions = {
  hints?: readonly MessageMentionHint[]
  excludeUserId?: Id<'users'>
  excludeAgentId?: Id<'agents'>
  availableAgentIds?: ReadonlySet<string>
  allowTurnTrigger?: boolean
}

export type ResolvedMentions = {
  mentions: MessageMention[]
  mentionedUserIds: Set<Id<'users'>>
  targetAgentId?: Id<'agents'>
}

/** Resolves participant `@mentions` in `text` against live session members and agents. */
export async function resolveMentionsInText(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  text: string,
  options: ResolveMentionsOptions = {},
): Promise<ResolvedMentions> {
  if (!text.includes('@')) {
    return { mentions: [], mentionedUserIds: new Set() }
  }

  const participants = await listSessionParticipants(ctx, sessionId)
  const candidates = buildMentionCandidates(participants, options.hints)
  return matchCandidates(text, candidates, options)
}

/** Resolves participant `@mentions` across all text parts of a segment or message. */
export async function resolveMentionsInParts(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  parts: readonly unknown[],
  options: ResolveMentionsOptions = {},
): Promise<ResolvedMentions> {
  const text = extractMentionableText(parts)
  return resolveMentionsInText(ctx, sessionId, text, options)
}

/** Extracts text parts joined by newlines for mention scanning. */
export function extractMentionableText(parts: readonly unknown[]): string {
  const chunks: string[] = []
  for (const part of parts) {
    if (isTextPart(part) && part.text) chunks.push(part.text)
  }
  return chunks.join('\n')
}

function buildMentionCandidates(
  participants: readonly ResolvedSessionParticipant[],
  hints?: readonly MessageMentionHint[],
): ParticipantMentionCandidate[] {
  const byKey = new Map<string, ResolvedSessionParticipant>()
  const activeNames = new Set<string>()
  for (const participant of participants) {
    byKey.set(`${participant.kind}:${participant.id}`, participant)
    activeNames.add(participant.name.trim().toLowerCase())
  }

  const candidates: ParticipantMentionCandidate[] = []
  const seen = new Set<string>()

  const add = (candidate: ParticipantMentionCandidate) => {
    const key = `${candidate.kind}:${candidate.id}:${candidate.name.trim().toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(candidate)
  }

  // Put validated picker hints first so duplicate display names resolve accurately.
  if (hints?.length) {
    for (const hint of hints) {
      const member = byKey.get(`${hint.kind}:${hint.id}`)
      if (!member) continue
      const hintLower = hint.name.trim().toLowerCase()
      const matchesDisplay = member.name.trim().toLowerCase() === hintLower
      const matchesBase = member.baseName?.trim().toLowerCase() === hintLower
      if (matchesDisplay || matchesBase) {
        add({ kind: member.kind, id: member.id, name: hint.name.trim() })
      }
    }
  }

  for (const participant of participants) {
    add({
      kind: participant.kind,
      id: participant.id,
      name: participant.name,
    })
  }

  // Allow matching an agent's base name when overridden, if it doesn't collide.
  for (const participant of participants) {
    if (participant.kind !== 'agent' || !participant.baseName) continue
    const baseLower = participant.baseName.trim().toLowerCase()
    if (!baseLower || activeNames.has(baseLower)) continue
    add({
      kind: 'agent',
      id: participant.id,
      name: participant.baseName.trim(),
    })
  }

  return candidates
}

function matchCandidates(
  text: string,
  candidates: readonly ParticipantMentionCandidate[],
  options: ResolveMentionsOptions,
): ResolvedMentions {
  const matches = findParticipantMentions(text, candidates)
  if (matches.length === 0) {
    return { mentions: [], mentionedUserIds: new Set() }
  }

  const mentionedUserIds = new Set<Id<'users'>>()
  let targetAgentId: Id<'agents'> | undefined
  const byKey = new Map<string, MessageMention>()

  for (const match of matches) {
    const { kind, id, name } = match.candidate

    if (kind === 'user' && id !== options.excludeUserId) {
      mentionedUserIds.add(id as Id<'users'>)
    }

    let triggersTurn = false
    if (
      !targetAgentId
      && options.allowTurnTrigger
      && kind === 'agent'
      && id !== options.excludeAgentId
      && (!options.availableAgentIds || options.availableAgentIds.has(id))
    ) {
      targetAgentId = id as Id<'agents'>
      triggersTurn = true
    }

    const key = `${kind}:${id}:${name.toLowerCase()}`
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, {
        kind,
        id,
        name,
        ...(triggersTurn && { triggersTurn: true as const }),
      })
    } else if (triggersTurn && !existing.triggersTurn) {
      existing.triggersTurn = true
    }
  }

  return {
    mentions: [...byKey.values()],
    mentionedUserIds,
    targetAgentId,
  }
}

/** Returns the first triggering agent ID persisted on a message's selected segments. */
export async function findTriggeringAgentInMessage(
  ctx: QueryCtx,
  message: Doc<'messages'>,
): Promise<Id<'agents'> | undefined> {
  const segments = await listSelectedSegments(ctx, message)
  for (const segment of segments) {
    const match = segment.mentions?.find(
      (mention) => mention.kind === 'agent' && mention.triggersTurn,
    )
    if (match) return match.id as Id<'agents'>
  }
  return undefined
}

/** Collects every user ID mentioned across a message's selected segments. */
export async function collectMentionedUsersInMessage(
  ctx: QueryCtx,
  message: Doc<'messages'>,
): Promise<Set<Id<'users'>>> {
  const segments = await listSelectedSegments(ctx, message)
  const users = new Set<Id<'users'>>()
  for (const segment of segments) {
    for (const mention of segment.mentions ?? []) {
      if (mention.kind === 'user') users.add(mention.id as Id<'users'>)
    }
  }
  return users
}

/** Re-resolves persisted mentions on an edited segment without re-triggering turns. */
export async function refreshSegmentMentions(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  row: Doc<'messageContents'>,
  parts: readonly unknown[],
) {
  const previousTriggerId = row.mentions?.find(
    (mention) => mention.kind === 'agent' && mention.triggersTurn,
  )?.id

  const resolved = await resolveMentionsInParts(ctx, sessionId, parts, {
    allowTurnTrigger: false,
  })

  const mentions = resolved.mentions.map((mention) =>
    previousTriggerId && mention.kind === 'agent' && mention.id === previousTriggerId
      ? { ...mention, triggersTurn: true as const }
      : mention
  )

  await ctx.db.patch(row._id, {
    mentions: mentions.length > 0 ? mentions : undefined,
  })
}
