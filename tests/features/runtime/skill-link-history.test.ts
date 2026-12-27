/// <reference types="bun-types" />
import { transcriptParts } from '@cv/convex/model/chat/transcriptParts'
import { buildProviderHistory } from '@cv/convex/model/stream/history'
import { FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import { describe, expect, test } from 'bun:test'
import { agent, providerData, providerDataWithWorkspace, userMessage, withFetch } from '~/tests/helpers/provider-history'

describe('provider skill-link history', () => {
  test('embeds frozen skill-link snapshots as <skill> blocks without touching disk', async () => {
    const message = userMessage([
      {
        type: 'skill-link',
        name: 'review',
        skillId: 'review@agent',
        path: 'agent://skills/review/SKILL.md',
        origin: 'Agent',
        snapshot: {
          kind: 'text',
          path: 'agent://skills/review/SKILL.md',
          content: '# Review\nCheck edge cases.',
          truncated: false,
        },
      },
      { type: 'text', text: 'Use $review on this diff' },
    ])
    const ctx = { runQuery: async () => [message] } as never

    const history = await withFetch(
      () => {
        throw new Error('History must not reread skills from disk')
      },
      async () => {
        const unbound = await buildProviderHistory(ctx, providerData(), [])
        const bound = await buildProviderHistory(
          ctx,
          providerDataWithWorkspace(),
          [],
        )
        expect(bound).toEqual(unbound)
        return unbound
      },
    )

    expect(history).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              '<skill path="agent://skills/review/SKILL.md" name="review" skill_id="review@agent">\n'
              + '# Review\nCheck edge cases.\n'
              + '</skill>',
          },
          { type: 'text', text: 'Use $review on this diff' },
        ],
      },
    ])
  })

  test('does not prepend sender names onto embedded <skill> blocks', async () => {
    const message = {
      ...userMessage([
        {
          type: 'skill-link',
          name: 'review',
          skillId: 'review@project:src-1',
          path: '.agents/skills/review/SKILL.md',
          snapshot: {
            kind: 'text',
            path: '.agents/skills/review/SKILL.md',
            content: 'Check types.',
            truncated: false,
          },
        },
        { type: 'text', text: 'Run $review' },
      ]),
      senderName: 'Alice',
    }
    const ctx = { runQuery: async () => [message] } as never
    const data = {
      ...(providerData() as Record<string, unknown>),
      agent: agent({ shareUserDisplayNames: true }),
    } as never

    const history = await buildProviderHistory(ctx, data, [])
    expect(history).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              '<skill path=".agents/skills/review/SKILL.md" name="review" skill_id="review@project:src-1">\n'
              + 'Check types.\n'
              + '</skill>',
          },
          { type: 'text', text: 'Alice: Run $review' },
        ],
      },
    ])
  })

  test('renders skipped, over-cap, and snapshotless skill links deterministically', async () => {
    const message = userMessage([
      {
        type: 'skill-link',
        name: 'huge',
        skillId: 'huge@agent',
        path: 'agent://skills/huge/SKILL.md',
        snapshot: {
          kind: 'text',
          path: 'agent://skills/huge/SKILL.md',
          content: 'é'.repeat(FILE_TEXT_MAX_BYTES / 2) + 'x',
          truncated: false,
        },
      },
      {
        type: 'skill-link',
        name: 'review',
        skillId: 'review',
        path: 'review',
        snapshot: {
          kind: 'skipped',
          path: 'review',
          reason: 'more than one skill is named "review"',
        },
      },
      {
        type: 'skill-link',
        name: 'missing',
        skillId: 'missing@agent',
        path: 'agent://skills/missing/SKILL.md',
      },
    ])
    const ctx = { runQuery: async () => [message] } as never

    const history = await buildProviderHistory(ctx, providerData(), [])
    expect(history).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: expect.stringContaining('status="skipped"'),
          },
          {
            type: 'text',
            text:
              '<skill path="review" name="review" skill_id="review" status="skipped">\n'
              + 'Not included: more than one skill is named "review".\n'
              + '</skill>',
          },
          {
            type: 'text',
            text:
              '<skill path="agent://skills/missing/SKILL.md" name="missing" skill_id="missing@agent" status="unavailable">\n'
              + 'This skill is no longer available.\n'
              + '</skill>',
          },
        ],
      },
    ])
  })

  test('transcriptParts strips skill snapshot bodies and exposes only skippedReason', () => {
    const projected = transcriptParts({
      parts: [
        {
          type: 'skill-link',
          name: 'review',
          skillId: 'review@agent',
          path: 'agent://skills/review/SKILL.md',
          origin: 'Agent',
          snapshot: {
            kind: 'text',
            path: 'agent://skills/review/SKILL.md',
            content: 'Full secret body',
            truncated: false,
          },
        },
        {
          type: 'skill-link',
          name: 'big',
          skillId: 'big@agent',
          path: 'agent://skills/big/SKILL.md',
          origin: 'Agent',
          snapshot: {
            kind: 'skipped',
            path: 'agent://skills/big/SKILL.md',
            reason: 'text exceeds 50000 bytes',
          },
        },
      ],
    })

    expect(projected).toEqual([
      {
        type: 'skill-link',
        name: 'review',
        skillId: 'review@agent',
        path: 'agent://skills/review/SKILL.md',
        origin: 'Agent',
      },
      {
        type: 'skill-link',
        name: 'big',
        skillId: 'big@agent',
        path: 'agent://skills/big/SKILL.md',
        origin: 'Agent',
        skippedReason: 'text exceeds 50000 bytes',
      },
    ])
  })
})
