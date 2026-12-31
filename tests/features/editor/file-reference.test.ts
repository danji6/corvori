import { missingLines } from '@/lib/viewer-pages'
import { lineLabel, parseFileTarget } from '@cv/core/workspace/viewer'
import { expect, test } from 'bun:test'

test('absolute destinations keep literal paths separate from line targets', () => {
  expect(parseFileTarget('/repo/a%20b.ts')).toEqual({ path: '/repo/a b.ts' })
  expect(parseFileTarget('C:/repo/a.ts:42')).toEqual({
    path: 'C:/repo/a.ts',
    start: 42,
    end: 42,
  })
  expect(parseFileTarget('/repo/a%3A42')).toEqual({ path: '/repo/a:42' })
  const target = parseFileTarget('/repo/a:b.ts:275-290')!
  expect(target).toEqual({ path: '/repo/a:b.ts', start: 275, end: 290 })
  expect(lineLabel(target)).toBe('lines 275–290')
  expect(missingLines(target, undefined)).toBeUndefined()
  expect(missingLines(target, 290)).toBeUndefined()
  expect(missingLines(target, 280)).toContain('280')
  expect(missingLines(target, 274)).toContain('no longer')
})

test('ordinary URLs and invalid ranges never become file targets', () => {
  for (const href of [
    'https://example.com/a:42',
    '//cdn/file',
    '#section',
    'attachment:x/y',
    'app.ts:42',
    '/a:0',
    '/a:4-1',
    '/a:1-',
    '/a:-2',
    '/a:99999999999999999999',
    '/bad%00path',
  ]) expect(parseFileTarget(href)).toBeUndefined()
})
