import { type BlockLineSpan, fragmentBlockSpans } from '@/lib/tiptap/serialize'
import { type Editor, Extension } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export type EditorLineTarget = {
  start?: number
  end?: number
}

type TargetState = {
  target: EditorLineTarget | null
  decorations: DecorationSet
}

const TARGET_LINES_KEY = new PluginKey<TargetState>('targetLines')
const HIGHLIGHT_ATTR = { 'data-highlighted': 'true' }

function overlaps(startA: number, endA: number, startB: number, endB: number) {
  return startA <= endB && endA >= startB
}

function countLines(text: string): number {
  let count = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return count
}

function collectListDecorations(
  manager: MarkdownManager,
  span: BlockLineSpan,
  start: number,
  end: number,
  out: Decoration[],
) {
  const items: Array<{ pos: number; size: number; lines: number }> = []
  let totalItemLines = 0

  span.node.forEach((child, offset) => {
    const serialized = manager.serialize({
      type: 'doc',
      content: [{
        type: span.node.type.name,
        attrs: span.node.attrs,
        content: [child.toJSON()],
      }],
    })
    const lines = countLines(serialized)
    totalItemLines += lines
    items.push({ pos: span.pos + 1 + offset, size: child.nodeSize, lines })
  })

  const spanLines = span.endLine - span.startLine + 1
  const gap = items.length > 1 && spanLines > totalItemLines
    ? Math.round((spanLines - totalItemLines) / (items.length - 1))
    : 0

  let cursor = span.startLine
  let added = false
  for (const item of items) {
    const itemEnd = cursor + item.lines - 1
    if (overlaps(cursor, itemEnd, start, end)) {
      out.push(Decoration.node(item.pos, item.pos + item.size, HIGHLIGHT_ATTR))
      added = true
    }
    cursor = itemEnd + 1 + gap
  }
  if (!added) {
    out.push(
      Decoration.node(span.pos, span.pos + span.node.nodeSize, HIGHLIGHT_ATTR),
    )
  }
}

function collectTableDecorations(
  span: BlockLineSpan,
  start: number,
  end: number,
  out: Decoration[],
) {
  let rowIndex = 0
  let added = false
  span.node.forEach((row, offset) => {
    const rowStart = rowIndex === 0 ? span.startLine : span.startLine + 1 + rowIndex
    const rowEnd = rowIndex === 0 ? span.startLine + 1 : rowStart
    if (overlaps(rowStart, rowEnd, start, end)) {
      const rowPos = span.pos + 1 + offset
      out.push(Decoration.node(rowPos, rowPos + row.nodeSize, HIGHLIGHT_ATTR))
      added = true
    }
    rowIndex++
  })
  if (!added) {
    out.push(
      Decoration.node(span.pos, span.pos + span.node.nodeSize, HIGHLIGHT_ATTR),
    )
  }
}

function collectCodeBlockDecorations(
  span: BlockLineSpan,
  start: number,
  end: number,
  out: Decoration[],
) {
  if (start <= span.startLine && end >= span.endLine) {
    out.push(
      Decoration.node(span.pos, span.pos + span.node.nodeSize, HIGHLIGHT_ATTR),
    )
    return
  }

  const lines = span.node.textContent.split('\n')
  let offset = span.pos + 1
  let added = false
  for (let i = 0; i < lines.length; i++) {
    const lineNo = span.startLine + 1 + i
    const from = offset
    const to = from + lines[i].length
    offset = to + 1
    if (lineNo >= start && lineNo <= end && to > from) {
      out.push(Decoration.inline(from, to, HIGHLIGHT_ATTR))
      added = true
    }
  }
  if (!added) {
    out.push(
      Decoration.node(span.pos, span.pos + span.node.nodeSize, HIGHLIGHT_ATTR),
    )
  }
}

function collectSpanDecorations(
  manager: MarkdownManager,
  span: BlockLineSpan,
  start: number,
  end: number,
  out: Decoration[],
) {
  const { name } = span.node.type
  if (name === 'bulletList' || name === 'orderedList') {
    collectListDecorations(manager, span, start, end, out)
    return
  }
  if (name === 'table') {
    collectTableDecorations(span, start, end, out)
    return
  }
  if (name === 'codeBlock') {
    collectCodeBlockDecorations(span, start, end, out)
    return
  }
  if (name === 'blockquote') {
    const inner = fragmentBlockSpans(
      manager,
      span.node.content,
      span.pos + 1,
      span.startLine,
    )
    const before = out.length
    for (const child of inner.spans) {
      if (overlaps(child.startLine, child.endLine, start, end)) {
        collectSpanDecorations(manager, child, start, end, out)
      }
    }
    if (out.length === before) {
      out.push(
        Decoration.node(span.pos, span.pos + span.node.nodeSize, HIGHLIGHT_ATTR),
      )
    }
    return
  }
  out.push(
    Decoration.node(span.pos, span.pos + span.node.nodeSize, HIGHLIGHT_ATTR),
  )
}

/** Builds ProseMirror decorations highlighting blocks matching a 1-based line range. */
export function buildTargetLineDecorations(
  manager: MarkdownManager | undefined,
  doc: Node,
  target: EditorLineTarget | null,
): DecorationSet {
  if (!manager || !target?.start || target.start < 1) return DecorationSet.empty
  const { spans, totalLines } = fragmentBlockSpans(manager, doc.content)
  if (!spans.length || target.start > totalLines) return DecorationSet.empty

  const start = target.start
  const end = Math.min(totalLines, target.end ?? start)
  if (end < start) return DecorationSet.empty

  const decorations: Decoration[] = []
  for (const span of spans) {
    if (overlaps(span.startLine, span.endLine, start, end)) {
      collectSpanDecorations(manager, span, start, end, decorations)
    }
  }
  // If the target landed on a blank separator line inside the file, highlight the nearest block.
  if (!decorations.length) {
    const nearest = spans.find((span) => span.startLine >= start) ?? spans.at(-1)!
    decorations.push(
      Decoration.node(nearest.pos, nearest.pos + nearest.node.nodeSize, HIGHLIGHT_ATTR),
    )
  }

  return DecorationSet.create(doc, decorations)
}

/** Highlights Markdown blocks matching a 1-based source line or line range. */
export const TargetLines = Extension.create({
  name: 'targetLines',

  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin<TargetState>({
        key: TARGET_LINES_KEY,
        state: {
          init: () => ({ target: null, decorations: DecorationSet.empty }),
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(TARGET_LINES_KEY) as
              | { target: EditorLineTarget | null }
              | undefined
            if (meta) {
              return {
                target: meta.target,
                decorations: buildTargetLineDecorations(
                  editor.markdown,
                  newState.doc,
                  meta.target,
                ),
              }
            }
            if (tr.docChanged && prev.decorations !== DecorationSet.empty) {
              return {
                target: prev.target,
                decorations: prev.decorations.map(tr.mapping, tr.doc),
              }
            }
            return prev
          },
        },
        props: {
          decorations(state) {
            return TARGET_LINES_KEY.getState(state)?.decorations ?? DecorationSet.empty
          },
        },
      }),
    ]
  },
})

/** Updates the highlighted 1-based line range on a TipTap editor with `TargetLines`. */
export function setEditorTargetLines(
  editor: Editor,
  target: EditorLineTarget | null,
): void {
  if (editor.isDestroyed) return
  editor.view.dispatch(
    editor.state.tr.setMeta(TARGET_LINES_KEY, { target }),
  )
}
