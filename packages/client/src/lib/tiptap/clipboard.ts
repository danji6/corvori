import { pasteFromClipboard, writeClipboardText } from '@/lib/clipboard'
import { clearSelectedDocument } from '@/lib/editor-clear'
import { toast } from '@/lib/notifications'
import { closeHistory } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'

type EditorClipboardOptions = {
  /** Keep the single wrapping block when clearing or selecting a single-block doc. */
  preserveBlock?: boolean
}

/** Copy (or cut) the current TipTap selection to the clipboard. */
export async function copyEditorSelection(
  editor: Editor,
  cut: boolean,
  options?: EditorClipboardOptions,
) {
  const { doc, selection } = editor.state
  if (selection.empty) return

  editor.view.focus()
  const { dom, text } = editor.view.serializeForClipboard(selection.content())
  try {
    await writeClipboardText(text, options?.preserveBlock ? undefined : dom.innerHTML)
  } catch {
    toast.error('Could not copy to the clipboard')
    return
  }

  if (cut && !editor.isDestroyed && editor.state.doc === doc) {
    if (!editor.state.selection.eq(selection)) return
    editor.view.dispatch(closeHistory(editor.state.tr))
    if (!clearSelectedDocument(editor.view, options)) {
      editor.commands.deleteSelection()
    }
  }
}

/** Paste clipboard contents through the editor's existing paste pipeline. */
export async function pasteIntoEditor(
  editor: Editor,
  options?: EditorClipboardOptions,
) {
  const { doc, selection } = editor.state
  editor.view.focus()

  const pasted = await pasteFromClipboard(({ text, html }) => {
    if (editor.isDestroyed || editor.state.doc !== doc) return
    if (!editor.state.selection.eq(selection) || !editor.view.hasFocus()) return

    editor.view.dispatch(closeHistory(editor.state.tr))
    // Narrow an AllSelection inside a single-block editor so paste stays plain text.
    const size = doc.content.size
    if (
      options?.preserveBlock
      && selection.from === 0
      && selection.to === size
      && size >= 2
    ) {
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(doc, 1, size - 1)),
      )
    }

    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    if (html && !options?.preserveBlock) clipboardData.setData('text/html', html)
    const event = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData,
    })
    // Firefox can omit the data provided to a synthetic clipboard event.
    if (!event.clipboardData?.types.length) {
      Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    }
    editor.view.dom.dispatchEvent(event)
  })
  if (!pasted) toast.info('Press Ctrl+V or ⌘V to paste')
}

/** Select all editable content in the editor. */
export function selectAllInEditor(
  editor: Editor,
  options?: EditorClipboardOptions,
) {
  editor.view.focus()
  const size = editor.state.doc.content.size
  if (options?.preserveBlock && size >= 2) {
    editor.commands.setTextSelection({ from: 1, to: size - 1 })
    return
  }
  editor.commands.selectAll()
}
