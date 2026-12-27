import { composerShellText, pasteComposerShellText, serializeComposerContent, setComposerContent } from '@/lib/chat/composer-content'
import type { SharedAttachment } from '@/lib/chat/types'
import { multilinePasteText } from '@/lib/tiptap/paste'
import { readMarkdownDocument, serializeDocumentToMarkdown, serializeSliceToMarkdown, setEditorMarkdown } from '@/lib/tiptap/serialize'
import { collapseSourceDocument } from '@/lib/tiptap/source-normalize'
import { attachmentShare } from '@cv/core/attachments'
import { SHELL_PREFIX } from '@cv/core/shell/command'
import { markdownHttpLinks, removeMarkdownLinks } from '@cv/core/utils/markdown-links'
import type { JSONContent } from '@tiptap/core'
import type { Node, Slice } from '@tiptap/pm/model'
import { EditorState, Selection, type Transaction } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'

export type CapturedSharePaste = {
  urls: string[]
  apply: (shares: SharedAttachment[]) => void
  dispose: () => void
}

export type ComposerEditorRuntime = {
  composerShellText: (doc: Node) => string | null
  serializeContent: (editor: Editor) => string
  serializeMarkdown: (editor: Editor, doc?: Node) => string
  setContent: (editor: Editor, content: string) => void
  setMarkdown: (editor: Editor, markdown: string) => void
  pasteShellText: (editor: Editor, text: string) => boolean
  draftDocument: (editor: Editor, doc?: Node) => JSONContent | undefined
  resetDocument: (editor: Editor, saved: JSONContent | undefined) => void
  captureSharePaste: (
    editor: Editor,
    event: ClipboardEvent,
    slice: Slice,
  ) => CapturedSharePaste | null
}

/** Captures the draft while keeping intentional blank lines. */
function draftDocument(
  editor: Editor,
  doc = editor.state.doc,
): JSONContent | undefined {
  const first = doc.firstChild
  if (
    doc.childCount === 1
    && first?.type.name === 'paragraph'
    && !first.childCount
  ) {
    return undefined
  }
  return readMarkdownDocument(editor, doc).toJSON()
}

/** Builds a normalized ProseMirror document from a saved composer draft. */
function buildEditorDocument(
  editor: Editor,
  saved: JSONContent | undefined,
): Node {
  if (!saved) return editor.schema.topNodeType.createAndFill()!
  const doc = editor.schema.nodeFromJSON(saved)
  if (!editor.markdown) return doc
  const shellMode = editor.extensionManager.extensions.some(
    (extension) => extension.name === 'shellHighlight',
  )
  const isShell = shellMode
    && doc.firstChild?.textContent.startsWith(SHELL_PREFIX)
  return collapseSourceDocument(doc, editor.markdown, !isShell)
}

/** Replaces the document and resets ProseMirror history and plugin state in place. */
function resetEditorDocument(editor: Editor, saved: JSONContent | undefined) {
  const doc = buildEditorDocument(editor, saved)
  const state = EditorState.create({
    schema: editor.state.schema,
    doc,
    plugins: editor.state.plugins,
  })
  editor.view.updateState(state)
  editor.view.dispatch(
    editor.state.tr
      .setMeta('preventUpdate', true)
      .setMeta('resetDocument', true),
  )
  const viewport = editor.view.dom.closest<HTMLElement>(
    '[data-slot="composer-scroll-viewport"]',
  )
  if (viewport) viewport.scrollTop = 0
}

type PasteRange = { from: number; to: number }

/** Captures pasted attachment share links and tracks their insertion range while resolving. */
function captureSharePaste(
  editor: Editor,
  event: ClipboardEvent,
  slice: Slice,
): CapturedSharePaste | null {
  if (editor.state.selection.$from.parent.type.spec.code) return null

  const clipboard = event.clipboardData
  let text = clipboard?.getData('text/plain') ?? ''
  if (
    !text.includes('#attachment=')
    && clipboard?.getData('text/html').includes('#attachment=')
  ) {
    text = serializeSliceToMarkdown(editor, slice)
  }
  if (!text.includes('#attachment=')) return null

  const links = markdownHttpLinks(text).filter(({ url }) => attachmentShare(url))
  if (links.length === 0) return null

  const multiline = multilinePasteText(editor, event)
  const position = trackPastePosition(editor)

  return {
    urls: [...new Set(links.map(({ url }) => url))],
    dispose: position.dispose,
    apply(shares) {
      if (editor.isDestroyed) return
      const matched = new Set(shares.map((share) => share.shareUrl))
      const removed = links.filter(({ url }) => matched.has(url))
      const range = position.range()
      if (removed.length === 0 && multiline === null) {
        insertClipboardSlice(editor, slice, range)
        return
      }
      const remaining = removed.length
        ? removeMarkdownLinks(text, removed)
        : multiline!
      if (removed.length && !remaining.trim()) return
      editor.commands.insertContentAt(
        range,
        remaining.replace(/\r\n?|\n/g, '\n\n'),
        {
          contentType: 'markdown',
          updateSelection: isCurrentSelection(editor, range),
        },
      )
    },
  }
}

/** Follows the insertion point while a share lookup is in flight. */
function trackPastePosition(editor: Editor) {
  const { doc, selection } = editor.state
  const selected = doc.slice(selection.from, selection.to)
  let { from, to } = selection

  function track({
    transaction,
    appendedTransactions,
  }: {
    transaction: Transaction
    appendedTransactions: Transaction[]
  }) {
    for (const { mapping } of [transaction, ...appendedTransactions]) {
      const end = from === to ? 1 : -1
      from = mapping.map(from, 1)
      to = Math.max(from, mapping.map(to, end))
    }
  }

  editor.on('transaction', track)

  return {
    dispose: () => editor.off('transaction', track),
    range: () => ({
      from,
      to: editor.state.doc.slice(from, to).eq(selected) ? to : from,
    }),
  }
}

function isCurrentSelection(editor: Editor, { from, to }: PasteRange) {
  const { selection } = editor.state
  return selection.from === from && selection.to === to
}

function insertClipboardSlice(
  editor: Editor,
  slice: Slice,
  { from, to }: PasteRange,
) {
  if (slice.size === 0) return
  const tr = editor.state.tr.replaceRange(from, to, slice)
  if (isCurrentSelection(editor, { from, to })) {
    tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(to, 1)), -1))
  }
  editor.view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste'))
}

/** Runtime ProseMirror/TipTap helpers passed up from the lazy {@link ComposerEditor} chunk. */
export const composerEditorRuntime: ComposerEditorRuntime = {
  composerShellText,
  serializeContent: serializeComposerContent,
  serializeMarkdown: serializeDocumentToMarkdown,
  setContent: setComposerContent,
  setMarkdown: setEditorMarkdown,
  pasteShellText: pasteComposerShellText,
  draftDocument,
  resetDocument: resetEditorDocument,
  captureSharePaste,
}
