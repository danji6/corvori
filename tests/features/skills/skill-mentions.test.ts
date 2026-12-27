/// <reference types="bun-types" />
import { ambiguousSkillNames, filterSkillMentions } from '@/lib/chat/skill-mentions'
import { FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import { findSkillMentions, getActiveSkillMention, parseSkillMentions, skillMentionToken } from '@cv/core/mentions/skills'
import { clampSkillSnapshot, isCompleteSkillSnapshot, skillBlock, stripSkillFrontmatter } from '@cv/core/skills/snapshot'
import type { ComposerSkillEntry } from '@cv/core/skills/types'
import { describe, expect, test } from 'bun:test'

describe('parseSkillMentions & findSkillMentions', () => {
  test('extracts bare and qualified skill references in order', () => {
    expect(
      parseSkillMentions(
        'Use $review, $deploy@agent, $lint@project:src-1, and $audit@toolkit:rea.',
      ),
    ).toEqual(['review', 'deploy@agent', 'lint@project:src-1', 'audit@toolkit:rea'])
  })

  test('supports quoted qualified references with spaces in toolkit names', () => {
    expect(
      parseSkillMentions('Run $"review@toolkit:my toolkit" on this PR'),
    ).toEqual(['review@toolkit:my toolkit'])
  })

  test('dedupes repeated references and trims surrounding punctuation', () => {
    expect(parseSkillMentions('($review) then $review! and ($deploy).')).toEqual([
      'review',
      'deploy',
    ])
  })

  test('ignores escaped, shell, currency, uppercase, math, and filename tokens', () => {
    expect(
      parseSkillMentions(
        '\\$review $ ls $100 $9.99 $10k $HOME $USER $x$ $$review$$ foo$review $review.ts $review_extra',
      ),
    ).toEqual([])
  })

  test('returns exact offsets for inline decoration', () => {
    const text = 'Run ($review) and $deploy@agent!'
    const matches = findSkillMentions(text)
    expect(matches.map((m) => text.slice(m.start, m.end))).toEqual([
      '$review',
      '$deploy@agent',
    ])
  })
})

describe('getActiveSkillMention', () => {
  test('opens on bare `$` and partial queries', () => {
    expect(getActiveSkillMention('use $', 5)).toEqual({
      query: '',
      start: 4,
      end: 5,
    })
    expect(getActiveSkillMention('use $rev', 8)).toEqual({
      query: 'rev',
      start: 4,
      end: 8,
    })
    expect(getActiveSkillMention('use $rev@pro', 12)).toEqual({
      query: 'rev@pro',
      start: 4,
      end: 12,
    })
  })

  test('does not trigger on shell prefix, escaped `$`, double `$$`, or currency', () => {
    expect(getActiveSkillMention('$ ls', 4)).toBeNull()
    expect(getActiveSkillMention('$ ', 2)).toBeNull()
    expect(getActiveSkillMention('\\$rev', 5)).toBeNull()
    expect(getActiveSkillMention('$$rev', 5)).toBeNull()
    expect(getActiveSkillMention('costs $100', 10)).toBeNull()
    expect(getActiveSkillMention('costs $9.99', 11)).toBeNull()
    expect(getActiveSkillMention('costs $10k', 10)).toBeNull()
  })
})

describe('skillMentionToken & filterSkillMentions', () => {
  const skills: ComposerSkillEntry[] = [
    {
      skillId: 'review@agent',
      name: 'review',
      description: 'Personal code review checklist',
      origin: 'Agent',
      path: 'agent://skills/review/SKILL.md',
    },
    {
      skillId: 'review@project:src-1',
      name: 'review',
      description: 'Repo-specific review rules',
      origin: 'Project: app',
      path: '.agents/skills/review/SKILL.md',
    },
    {
      skillId: 'deploy@toolkit:my toolkit',
      name: 'deploy',
      description: 'Release workflow',
      origin: 'Toolkit: My Toolkit',
      path: '/toolkits/my/SKILL.md',
    },
  ]

  test('qualifies colliding names and quotes spaced toolkit IDs', () => {
    const ambiguous = ambiguousSkillNames(skills)
    expect([...ambiguous]).toEqual(['review'])
    expect(skillMentionToken(skills[0]!, ambiguous.has('review'))).toBe(
      '$review@agent',
    )
    expect(skillMentionToken(skills[2]!, false)).toBe('$deploy')
    expect(skillMentionToken(skills[2]!, true)).toBe(
      '$"deploy@toolkit:my toolkit"',
    )
  })

  test('ranks exact/prefix name matches before description matches and supports `@` origin queries', () => {
    expect(filterSkillMentions(skills, 'dep').map((s) => s.skillId)).toEqual([
      'deploy@toolkit:my toolkit',
    ])
    expect(
      filterSkillMentions(skills, 'review@proj').map((s) => s.skillId),
    ).toEqual(['review@project:src-1'])
    expect(
      filterSkillMentions(skills, 'checklist').map((s) => s.skillId),
    ).toEqual(['review@agent'])
  })
})

describe('skill snapshots & blocks', () => {
  test('strips YAML frontmatter (including UTF-8 BOM) while keeping body intact', () => {
    const raw =
      '\uFEFF---\nname: review\ndescription: Code review\n---\n\n# Steps\n1. Check diff.\n'
    expect(stripSkillFrontmatter(raw)).toBe('# Steps\n1. Check diff.')
    expect(stripSkillFrontmatter('# Plain body\n')).toBe('# Plain body')
  })

  test('formats `<skill>` block with escaped attributes', () => {
    expect(
      skillBlock({
        path: 'agent://skills/review/SKILL.md',
        name: 'review',
        skillId: 'review@agent',
        content: 'Follow the checklist.',
      }),
    ).toBe(
      '<skill path="agent://skills/review/SKILL.md" name="review" skill_id="review@agent">\n'
        + 'Follow the checklist.\n'
        + '</skill>',
    )
  })

  test('clamps oversized snapshots and validates completeness', () => {
    const huge = 'a'.repeat(FILE_TEXT_MAX_BYTES + 20)
    const clamped = clampSkillSnapshot({
      kind: 'text',
      path: 'agent://skills/big/SKILL.md',
      content: huge,
      truncated: false,
    })
    expect(clamped.kind).toBe('text')
    if (clamped.kind === 'text') {
      expect(clamped.content.length).toBe(FILE_TEXT_MAX_BYTES)
      expect(clamped.truncated).toBe(true)
      expect(isCompleteSkillSnapshot(clamped)).toBe(false)
    }
  })
})
