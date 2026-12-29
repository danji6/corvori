import type { MathMode } from '@/lib/chat'
import { normalizeMathDelimiters } from '@/lib/markdown/helpers'
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { Editor } from '@tiptap/core'
import { Fragment, type Mark, type Schema, Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { Editor as ReactEditor } from '@tiptap/react'

import { buildTextPositions } from '../editor/text-positions'
import { normalizeSelectionText } from '../message-edit-selection'
import type { MessageRewordSelection } from './selection'

/** Reuses the message editor's position map with an exact rendered offset. */
export function replaceRewordSelection(
  target: MessageRewordSelection,
  replacement: string,
  math: MathMode,
): string | undefined {
  const editor = new Editor({
    element: null,
    extensions: editorKit({
      math,
      tables: true,
      trailingLines: false,
    }),
    content: math === 'off' ? target.original : normalizeMathDelimiters(target.original),
    contentType: 'markdown',
  })
  try {
    const needle = normalizeSelectionText(target.selection)
    const { docText, posMap } = buildTextPositions(editor)
    if (!needle || !docText.startsWith(needle, target.offset)) return
    const from = posMap[target.offset]
    const to = posMap[target.offset + needle.length - 1] + 1
    const tr = buildReplacementTransaction(editor.state, from, to, replacement)
    return serializeDocumentToMarkdown(editor, tr.doc)
  } finally {
    editor.destroy()
  }
}

/** Replaces a ProseMirror selection in-place while preserving marks and undo history. */
export function replaceEditorRewordSelection(
  editor: ReactEditor,
  from: number,
  to: number,
  replacement: string,
): { from: number; to: number } | undefined {
  const docSize = editor.state.doc.content.size
  if (from < 0 || to > docSize || from > to) return
  const tr = buildReplacementTransaction(editor.state, from, to, replacement)
  const nextTo = tr.mapping.map(to, 1)
  const clampedFrom = Math.min(from, tr.doc.content.size)
  const clampedTo = Math.max(clampedFrom, Math.min(nextTo, tr.doc.content.size))
  tr.setSelection(TextSelection.create(tr.doc, clampedFrom, clampedTo))
  editor.view.dispatch(tr)
  return { from: clampedFrom, to: clampedTo }
}

function buildReplacementTransaction(
  state: Editor['state'],
  from: number,
  to: number,
  replacement: string,
) {
  const { doc, tr, schema } = state
  const start = doc.resolve(from)
  const marks = start.marksAcross(doc.resolve(to)) ?? []
  const inline = start.parent.type.spec.code || !/[\r\n]/.test(replacement)
  const slice = inline
    ? replacement
      ? new Slice(Fragment.from(schema.text(replacement, marks)), 0, 0)
      : Slice.empty
    : rewriteSlice(schema, replacement.split(/\r\n?|\n/), marks)
  return tr.replace(from, to, slice)
}

function rewriteSlice(schema: Schema, paragraphs: string[], marks: readonly Mark[]) {
  const { paragraph } = schema.nodes
  const blocks = paragraphs.map((text) =>
    paragraph.create(null, text ? schema.text(text, marks) : null)
  )
  return new Slice(Fragment.fromArray(blocks), 1, 1)
}
