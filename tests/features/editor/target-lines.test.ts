/// <reference types="bun-types" />
import { setEditorTargetLines, TargetLines } from '@/lib/tiptap/decorations/target-lines'
import { Markdown } from '@/lib/tiptap/extensions/markdown'
import { Table } from '@tiptap/extension-table'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { TableRow } from '@tiptap/extension-table-row'
import { Editor } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { afterEach, describe, expect, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()

let editor: Editor | undefined

function open(markdown: string): Editor {
  editor = new Editor({
    extensions: [
      StarterKit,
      Markdown,
      Table,
      TableRow,
      TableCell,
      TableHeader,
      TargetLines,
    ],
    content: markdown,
    contentType: 'markdown',
  })
  return editor
}

function highlightedTexts(ed: Editor): string[] {
  return Array.from(
    ed.view.dom.querySelectorAll<HTMLElement>('[data-highlighted="true"]'),
  ).map((el) => el.textContent ?? '')
}

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

const SAMPLE = [
  '# Title', // 1
  '', // 2
  'First paragraph', // 3
  'Second paragraph', // 4
  '', // 5
  '- Alpha', // 6
  '- Beta', // 7
  '', // 8
  '```ts', // 9
  'const a = 1', // 10
  'const b = 2', // 11
  '```', // 12
  '', // 13
  '| Col | Val |', // 14
  '| --- | --- |', // 15
  '| one | 1 |', // 16
  '| two | 2 |', // 17
].join('\n')

describe('TipTap TargetLines decoration', () => {
  test('highlights single line and line ranges across paragraphs and headings', () => {
    const ed = open(SAMPLE)

    setEditorTargetLines(ed, { start: 1, end: 1 })
    expect(highlightedTexts(ed)).toEqual(['Title'])

    setEditorTargetLines(ed, { start: 3, end: 4 })
    expect(highlightedTexts(ed)).toEqual(['First paragraph', 'Second paragraph'])

    setEditorTargetLines(ed, null)
    expect(highlightedTexts(ed)).toEqual([])
  })

  test('highlights individual list items, code lines, and table rows', () => {
    const ed = open(SAMPLE)

    setEditorTargetLines(ed, { start: 7, end: 7 })
    expect(highlightedTexts(ed)).toEqual(['Beta'])

    setEditorTargetLines(ed, { start: 10, end: 10 })
    expect(highlightedTexts(ed)).toEqual(['const a = 1'])

    setEditorTargetLines(ed, { start: 17, end: 17 })
    expect(highlightedTexts(ed)).toEqual(['two2'])
  })

  test('falls back on blank separators and clears out-of-range targets', () => {
    const ed = open(SAMPLE)

    setEditorTargetLines(ed, { start: 2, end: 2 })
    expect(highlightedTexts(ed)).toEqual(['First paragraph'])

    setEditorTargetLines(ed, { start: 500, end: 500 })
    expect(highlightedTexts(ed)).toEqual([])
  })
})
