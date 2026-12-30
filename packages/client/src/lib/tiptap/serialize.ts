import { formatMarkdown, trimLineEnds } from '@/lib/markdown/format'
import { collapseSourceDocument } from '@/lib/tiptap/source-normalize'
import type { JSONContent } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'
import { closeHistory, undoDepth } from '@tiptap/pm/history'
import type { Fragment, Node, Slice } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'

/** Renders a hard break as a newline. */
export const leafText = (node: Node) => node.type.name === 'hardBreak' ? '\n' : ''

const isParagraph = (node: Node) => node.type.name === 'paragraph'
const isHeading = (node: Node) => node.type.name === 'heading'
const isBlank = (node: Node) => isParagraph(node) && node.content.size === 0

const blockMarkdownCache = new WeakMap<MarkdownManager, WeakMap<Node, string>>()

/** Caches single-block Markdown serialization by immutable ProseMirror node. */
function serializeBlock(manager: MarkdownManager, node: Node): string {
  let byNode = blockMarkdownCache.get(manager)
  if (!byNode) {
    byNode = new WeakMap()
    blockMarkdownCache.set(manager, byNode)
  }
  const cached = byNode.get(node)
  if (cached !== undefined) return cached
  const serialized = manager.serialize({ type: 'doc', content: [node.toJSON()] })
  byNode.set(node, serialized)
  return serialized
}

/** Preserves explicit blank lines and separates other blocks as Markdown. */
function renderDocument(editor: Editor, content: Fragment): string {
  const manager = editor.markdown!
  let markdown = ''
  let previous: Node | undefined
  let blanks = 0
  content.forEach((node) => {
    if (isBlank(node)) {
      blanks++
      return
    }
    const block = serializeBlock(manager, node)
    if (!previous) {
      if (blanks) markdown += '\n'.repeat(blanks)
    } else if (isHeading(previous) || isHeading(node)) {
      markdown += '\n'.repeat(blanks + 2)
    } else if (blanks) {
      markdown += '\n'.repeat(blanks + 1)
    } else {
      markdown += blockSeparator(previous, node, block)
    }
    markdown += block
    previous = node
    blanks = 0
  })
  if (blanks) markdown += '\n'.repeat(previous ? blanks : blanks - 1)
  return markdown
}

function blockSeparator(before: Node, after: Node, markdown: string): string {
  if (!isParagraph(before)) return '\n\n'
  if (isParagraph(after) || canInterruptParagraph(after, markdown)) return '\n'
  return '\n\n'
}

/** Requires a nonempty first item and a starting number of 1 for ordered lists. */
function canInterruptParagraph(node: Node, markdown: string): boolean {
  const { name } = node.type
  const isList = name === 'bulletList' || name === 'orderedList'
  return isList && /^(?:[-+*]|1[.)])[ \t]+\S/.test(markdown)
}

/** Serializes the current document or a snapshot of it for storage. */
export function serializeDocumentToMarkdown(editor: Editor, doc?: Node): string {
  return formatMarkdown(renderDocument(editor, (doc ?? editor.state.doc).content))
}

/**
 * Serializes a copied selection the way the editor stores its content, so that
 * pasting it anywhere else keeps its markdown and any literal html. Unlike a
 * stored document, the selection keeps the whitespace at its edges.
 */
export function serializeSliceToMarkdown(
  editor: Editor,
  slice: Slice,
): string {
  const { content } = slice
  if (isWithinCode(slice)) {
    return content.textBetween(0, content.size, '\n', leafText)
  }

  const doc = asDocument(editor, content)
  return trimLineEnds(renderDocument(editor, doc.content))
}

/** Whether the selection sits inside a single code block. */
function isWithinCode(slice: Slice): boolean {
  return (
    slice.content.childCount === 1
    && slice.openStart > 0
    && slice.openEnd > 0
    && !!slice.content.firstChild?.type.spec.code
  )
}

/** A copied fragment wrapped back into a document, ready to serialize. */
function asDocument(editor: Editor, content: Fragment): Node {
  const { schema } = editor
  const paragraph = schema.nodes.paragraph
  // A selection within one text block holds inline content on its own
  const wrapped = content.firstChild?.isInline && paragraph
    ? paragraph.create(null, content)
    : content
  return schema.topNodeType.create(null, wrapped)
}

/** Parses markdown into a document for the editor's schema. */
export function parseEditorMarkdown(
  editor: Editor,
  markdown: string,
): JSONContent {
  return editor.markdown!.parse(markdown)
}

export type SetEditorContentOptions = {
  emitUpdate?: boolean
  addToHistory?: boolean
}

/** Replaces the editor document, optionally keeping the change out of undo history. */
export function setEditorContent(
  editor: Editor,
  content: string | JSONContent,
  { emitUpdate = true, addToHistory = true }: SetEditorContentOptions = {},
): void {
  const chain = editor.chain()
  if (!addToHistory) chain.setMeta('addToHistory', false)
  chain.setContent(content, { emitUpdate }).run()
}

/** Replaces the editor content with the given markdown. */
export function setEditorMarkdown(
  editor: Editor,
  markdown: string,
  options?: SetEditorContentOptions,
): void {
  const content = markdown ? parseEditorMarkdown(editor, markdown) : ''
  setEditorContent(editor, content, options)
}

/**
 * Syncs an external value into an unfocused editor without polluting an empty
 * undo stack, while keeping resets undoable once the user has already edited.
 */
export function syncEditorContent(
  editor: Editor,
  content: string | JSONContent,
): void {
  const hasHistory = undoDepth(editor.state) > 0
  if (hasHistory) editor.view.dispatch(closeHistory(editor.state.tr))
  setEditorContent(editor, content, {
    emitUpdate: false,
    addToHistory: hasHistory,
  })
}

/** Captures the same document shape regardless of where the caret is. */
export function readMarkdownDocument(editor: Editor, doc = editor.state.doc): Node {
  return editor.markdown ? collapseSourceDocument(doc, editor.markdown) : doc
}
