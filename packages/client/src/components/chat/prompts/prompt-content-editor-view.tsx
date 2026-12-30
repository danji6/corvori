import { codeEditorVariants } from '@/components/ui/code-editor'
import { EditorScrollArea } from '@/components/ui/editor-scroll-area'
import { FullscreenEditor, fullscreenFill } from '@/components/ui/fullscreen-editor'
import { useCodeCompletion } from '@/hooks/code-completion'
import { useEditorBaseline } from '@/hooks/editor-baseline'
import { InterpreterHighlight } from '@/lib/tiptap/decorations'
import { InterpreterInput } from '@/lib/tiptap/extensions/interpreter-input'
import { SnippetStops } from '@/lib/tiptap/extensions/snippet-stops'
import { editorKit, markdownEditorProps } from '@/lib/tiptap/kit'
import { normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import { parseEditorMarkdown, readMarkdownDocument, serializeDocumentToMarkdown, setEditorContent, syncEditorContent } from '@/lib/tiptap/serialize'
import { cn } from '@/lib/utils'
import { useEditor } from '@tiptap/react'
import { useEffect, useImperativeHandle, useRef } from 'react'

import type { PromptContentEditorProps } from './prompt-content-editor'
import { promptCompletionDocument, sessionCompletionSource } from './session-completions'

/** TipTap markdown editor for prompts and reminders. */
export function PromptContentEditorView({
  value,
  onChange,
  doc,
  onBaseline,
  fullscreenId,
  placeholder,
  labelledBy,
  required,
  autoFocus = false,
  className,
  ref,
}: PromptContentEditorProps) {
  const onChangeRef = useRef(onChange)
  const baseline = useEditorBaseline(onBaseline)
  useEffect(() => {
    onChangeRef.current = onChange
  })

  const editor = useEditor({
    extensions: editorKit({
      placeholder,
      debounce: 60,
      extraExtensions: [SnippetStops, InterpreterInput, InterpreterHighlight],
    }),
    content: doc ?? value,
    contentType: 'markdown',
    immediatelyRender: false,
    autofocus: autoFocus ? 'end' : false,
    onTransaction({ editor: e, transaction }) {
      baseline(e, transaction.before)
    },
    onCreate({ editor: e }) {
      baseline(e)
    },
    onUpdate({ editor: e }) {
      onChangeRef.current(serializeDocumentToMarkdown(e))
    },
    editorProps: markdownEditorProps({
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        ...(labelledBy && { 'aria-labelledby': labelledBy }),
        ...(required && { 'aria-required': 'true' }),
        class: cn('min-h-full', className),
      },
    }),
  })

  useImperativeHandle(ref, () => ({
    read: () => editor ? readMarkdownDocument(editor).toJSON() : undefined,
  }), [editor])

  // A document that arrives after the editor did, restored into it
  const opened = useRef(doc)
  const syncedValue = useRef(value)
  useEffect(() => {
    if (!editor || !doc || opened.current === doc) return
    opened.current = doc
    syncedValue.current = value
    setEditorContent(editor, normalizeParagraphLines(doc), {
      emitUpdate: false,
      addToHistory: false,
    })
  }, [editor, doc, value])

  // Resync when the value changes from outside while unfocused
  useEffect(() => {
    if (!editor || value === syncedValue.current) return
    syncedValue.current = value
    if (editor.isFocused) return
    if (value === serializeDocumentToMarkdown(editor)) return
    const parsed = value
      ? normalizeParagraphLines(parseEditorMarkdown(editor, value))
      : ''
    syncEditorContent(editor, parsed)
  }, [editor, value])

  const completionPopup = useCodeCompletion(editor, sessionCompletionSource, {
    document: promptCompletionDocument,
  })

  return (
    <FullscreenEditor id={fullscreenId}>
      <div
        data-slot='editor-container'
        className={cn(
          codeEditorVariants({ variant: 'default' }),
          className,
          fullscreenFill,
        )}
      >
        <EditorScrollArea
          editor={editor}
          toolbar={<FullscreenEditor.Toolbar />}
        />
        {completionPopup}
      </div>
    </FullscreenEditor>
  )
}
