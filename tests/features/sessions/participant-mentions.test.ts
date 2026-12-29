/// <reference types="bun-types" />
import { filterParticipantMentions } from '@/lib/chat/participant-mentions'
import type { SessionParticipant } from '@/lib/chat/types'
import { remarkParticipantMention } from '@/lib/markdown/remark'
import { findParticipantMentions, getActiveParticipantMention, type ParticipantMentionCandidate, participantMentionToken } from '@cv/core/mentions/participants'
import { describe, expect, test } from 'bun:test'

const CANDIDATES: ParticipantMentionCandidate[] = [
  { id: 'user_1', kind: 'user', name: 'Alice' },
  { id: 'agent_1', kind: 'agent', name: 'Code' },
  { id: 'agent_2', kind: 'agent', name: 'Code Reviewer' },
  { id: 'user_2', kind: 'user', name: 'Bob Smith' },
]

describe('findParticipantMentions', () => {
  test('matches single-word and multi-word unquoted mentions case-insensitively', () => {
    const text = 'Hey @alice, ask @code reviewer to check with @Bob Smith!'
    const matches = findParticipantMentions(text, CANDIDATES)
    expect(matches.map((m) => ({ raw: m.raw, id: m.candidate.id }))).toEqual([
      { raw: '@alice', id: 'user_1' },
      { raw: '@code reviewer', id: 'agent_2' },
      { raw: '@Bob Smith', id: 'user_2' },
    ])
  })

  test('matches quoted mentions for spaced names', () => {
    const text = 'Ping @"Code Reviewer", then @"Bob Smith".'
    const matches = findParticipantMentions(text, CANDIDATES)
    expect(
      matches.map((m) => ({
        raw: m.raw,
        id: m.candidate.id,
        quoted: m.quoted,
      })),
    ).toEqual([
      { raw: '@"Code Reviewer"', id: 'agent_2', quoted: true },
      { raw: '@"Bob Smith"', id: 'user_2', quoted: true },
    ])
  })

  test('prefers longest matching prefix over shorter candidate names', () => {
    const matches = findParticipantMentions(
      '@Code Reviewer and @Code',
      CANDIDATES,
    )
    expect(matches.map((m) => m.candidate.id)).toEqual(['agent_2', 'agent_1'])
  })

  test('ignores emails, escaped mentions, unknown tokens, and partial word matches', () => {
    expect(
      findParticipantMentions(
        'email alice@example.com, escaped \\@Alice, unknown @media, partial @Alice2',
        CANDIDATES,
      ),
    ).toEqual([])
  })

  test('allows trailing punctuation and markdown emphasis boundaries', () => {
    const matches = findParticipantMentions(
      "**@Alice**, check @Alice's PR",
      CANDIDATES,
    )
    expect(matches.map((m) => m.raw)).toEqual(['@Alice', '@Alice'])
  })
})

describe('getActiveParticipantMention', () => {
  test('triggers at `@` and updates query until whitespace or closed quote', () => {
    expect(getActiveParticipantMention('hi @', 4)).toEqual({
      query: '',
      start: 3,
      end: 4,
    })
    expect(getActiveParticipantMention('hi @Ali', 7)).toEqual({
      query: 'Ali',
      start: 3,
      end: 7,
    })
    expect(getActiveParticipantMention('hi @"Code Rev', 13)).toEqual({
      query: 'Code Rev',
      start: 3,
      end: 13,
    })
    expect(getActiveParticipantMention('hi @Alice ', 10)).toBeNull()
    expect(getActiveParticipantMention('hi @"Code Reviewer"', 19)).toBeNull()
    expect(getActiveParticipantMention('foo@bar', 7)).toBeNull()
    expect(getActiveParticipantMention('hi \\@Ali', 8)).toBeNull()
  })
})

describe('participantMentionToken', () => {
  test('formats single-word and spaced names without quotes', () => {
    expect(participantMentionToken('Alice')).toBe('@Alice')
    expect(participantMentionToken('Code Reviewer')).toBe('@Code Reviewer')
  })
})

describe('filterParticipantMentions', () => {
  const participants = CANDIDATES as unknown as SessionParticipant[]

  test('lists agents before members when query is empty', () => {
    const result = filterParticipantMentions(participants, '')
    expect(result.map((entry) => entry.kind)).toEqual([
      'agent',
      'agent',
      'user',
      'user',
    ])
  })

  test('ranks exact and prefix matches ahead of substring and subsequence matches', () => {
    const result = filterParticipantMentions(participants, 'code')
    expect(result.map((entry) => entry.name)).toEqual([
      'Code',
      'Code Reviewer',
    ])
    expect(
      filterParticipantMentions(participants, 'cr').map((e) => e.name),
    ).toEqual(['Code Reviewer'])
  })
})

describe('remarkParticipantMention', () => {
  test('marks triggersturn only on the first occurrence of the triggering agent', () => {
    const tree = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'text',
              value: 'Hey @Code Reviewer, ask @Alice and @Code Reviewer again.',
            },
          ],
        },
      ],
    }

    remarkParticipantMention([
      {
        kind: 'agent',
        id: 'agent_2',
        name: 'Code Reviewer',
        triggersTurn: true,
      },
      { kind: 'user', id: 'user_1', name: 'Alice' },
    ])(tree)

    const mentions = (
      tree.children[0].children as unknown as Array<{
        type: string
        data?: { hProperties: Record<string, string> }
      }>
    ).filter((node) => node.type === 'md-participant-mention')

    expect(mentions.map((node) => node.data?.hProperties)).toEqual([
      {
        kind: 'agent',
        participantid: 'agent_2',
        name: 'Code Reviewer',
        triggersturn: 'true',
      },
      {
        kind: 'user',
        participantid: 'user_1',
        name: 'Alice',
      },
      {
        kind: 'agent',
        participantid: 'agent_2',
        name: 'Code Reviewer',
      },
    ])
  })

  test('renders quoted mentions without surrounding quotes', () => {
    const tree = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [{ type: 'text', value: 'Ping @"Code Reviewer" please.' }],
        },
      ],
    }

    remarkParticipantMention([
      { kind: 'agent', id: 'agent_2', name: 'Code Reviewer' },
    ])(tree)

    const mention = (
      tree.children[0].children as unknown as Array<{
        type: string
        children?: Array<{ value: string }>
      }>
    ).find((node) => node.type === 'md-participant-mention')

    expect(mention?.children?.[0]?.value).toBe('@Code Reviewer')
  })
})
