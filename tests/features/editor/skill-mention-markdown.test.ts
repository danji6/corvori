/// <reference types="bun-types" />
import { protectSkillMentions, remarkSkillMention, type SkillMentionInfo } from '@/lib/markdown/remark'
import { describe, expect, test } from 'bun:test'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

const SKILLS: SkillMentionInfo[] = [
  {
    name: 'review',
    skillId: 'review@agent',
    path: 'agent://skills/review/SKILL.md',
    origin: 'Agent',
  },
  {
    name: 'deploy',
    skillId: 'deploy@project:src-1',
    path: '.agents/skills/deploy/SKILL.md',
    origin: 'Project: app',
  },
]

function parseWithMath(source: string, mentions: readonly SkillMentionInfo[] = SKILLS) {
  const shielded = protectSkillMentions(source, mentions)
  const processor = unified()
    .use(remarkParse)
    .use(remarkSkillMention, mentions)
    .use(remarkMath)
  const tree = processor.parse(shielded)
  return processor.runSync(tree) as unknown as {
    children: Array<{
      children: Array<{
        type: string
        value?: string
        children?: Array<{ value: string }>
        data?: { hProperties?: Record<string, string> }
      }>
    }>
  }
}

describe('skill mention markdown & remark-math safety', () => {
  test('prevents remark-math from swallowing multiple $skill mentions in one sentence', () => {
    const tree = parseWithMath('Use $review and $deploy today')
    const nodes = tree.children[0]!.children
    expect(nodes.some((n) => n.type === 'inlineMath')).toBe(false)
    expect(nodes.map((n) => ({
      type: n.type,
      text: n.value ?? n.children?.[0]?.value,
      path: n.data?.hProperties?.path,
    }))).toEqual([
      { type: 'text', text: 'Use ', path: undefined },
      {
        type: 'md-skill-mention',
        text: '$review',
        path: 'agent://skills/review/SKILL.md',
      },
      { type: 'text', text: ' and ', path: undefined },
      {
        type: 'md-skill-mention',
        text: '$deploy',
        path: '.agents/skills/deploy/SKILL.md',
      },
      { type: 'text', text: ' today', path: undefined },
    ])
  })

  test('handles parenthesized and comma-separated skill mentions without math corruption', () => {
    const tree = parseWithMath('Compare ($review), ($deploy)')
    const nodes = tree.children[0]!.children
    expect(nodes.some((n) => n.type === 'inlineMath')).toBe(false)
    expect(
      nodes
        .filter((n) => n.type === 'md-skill-mention')
        .map((n) => n.children?.[0]?.value),
    ).toEqual(['$review', '$deploy'])
  })

  test('preserves legitimate inline math alongside skill mentions', () => {
    const tree = parseWithMath('Compute $x + y$ with $review')
    const nodes = tree.children[0]!.children
    expect(
      nodes.map((n) => ({
        type: n.type,
        text: n.value ?? n.children?.[0]?.value,
      })),
    ).toEqual([
      { type: 'text', text: 'Compute ' },
      { type: 'inlineMath', text: 'x + y' },
      { type: 'text', text: ' with ' },
      { type: 'md-skill-mention', text: '$review' },
    ])
  })

  test('leaves code spans and unrecognized $foo tokens untouched', () => {
    const tree = parseWithMath('Check `$review` and $foo with $review')
    const nodes = tree.children[0]!.children
    expect(nodes.map((n) => n.type)).toEqual([
      'text',
      'inlineCode',
      'text',
      'md-skill-mention',
    ])
    expect(nodes[1]!.value).toBe('$review')
    expect(nodes[2]!.value).toBe(' and $foo with ')
  })
})
