import { EditorScrollArea } from '@/components/ui/editor-scroll-area'
import { FullscreenEditor, fullscreenFill } from '@/components/ui/fullscreen-editor'
import { useMathMode } from '@/hooks/chat'
import { useEditorBaseline } from '@/hooks/editor-baseline'
import type { MathMode } from '@/lib/chat'
import { normalizeMathDelimiters } from '@/lib/markdown/helpers'
import { setEditorMathMode } from '@/lib/tiptap/decorations'
import { setEditorTargetLines, TargetLines } from '@/lib/tiptap/decorations/target-lines'
import { editorKit, markdownEditorProps } from '@/lib/tiptap/kit'
import { normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import { readMarkdownDocument, serializeDocumentToMarkdown, setEditorContent, setEditorMarkdown } from '@/lib/tiptap/serialize'
import { cn } from '@/lib/utils'
import type { JSONContent } from '@tiptap/core'
import { useEditor } from '@tiptap/react'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react'

import { type MarkdownEditorProps, markdownSurfaceClass } from './markdown-editor'

/** Reusable TipTap markdown editor with math, tables, and optional fullscreen. */
export function MarkdownEditorView({
  initialContent,
  onChange,
  onBaseline,
  onSave,
  editable = true,
  target,
  fullscreenId,
  toolbar,
  variant = 'default',
  placeholder,
  className,
  editorClassName,
  ref,
}: MarkdownEditorProps) {
  const mathMode = useMathMode()
  const baseline = useEditorBaseline(onBaseline)
  
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const targetRef = useRef(target)
  useLayoutEffect(() => {
    onChangeRef.current = onChange
    onSaveRef.current = onSave
    targetRef.current = target
  })

  const sharedProps = markdownEditorProps({
    attributes: {
      class: cn('min-h-full', editorClassName),
    },
  })

  const editor = useEditor({
    extensions: editorKit({
      math: mathMode,
      tables: true,
      placeholder,
      extraExtensions: [TargetLines],
    }),
    content: forEditor(initialContent, mathMode),
    contentType: 'markdown',
    editable,
    immediatelyRender: false,
    onTransaction({ editor: e, transaction }) {
      baseline(e, transaction.before)
    },
    onCreate({ editor: e }) {
      baseline(e)
    },
    onUpdate({ editor: e }) {
      const { doc } = e.state
      onChangeRef.current?.(
        serializeDocumentToMarkdown(e, doc),
        () => readMarkdownDocument(e, doc).toJSON(),
      )
    },
    editorProps: {
      ...sharedProps,
      handleKeyDown(view, event) {
        const save = event.key.toLowerCase() === 's' && !event.shiftKey
          && (event.metaKey || event.ctrlKey)
        if (!save || !onSaveRef.current) {
          return sharedProps.handleKeyDown?.(view, event) ?? false
        }
        event.preventDefault()
        onSaveRef.current()
        return true
      },
    },
  })

  useImperativeHandle(
    ref,
    () => ({
      write: (content, options) => {
        if (!editor) return
        const next = forEditor(content, mathMode)
        const config = {
          addToHistory: false,
          emitUpdate: options?.emitUpdate ?? true,
        }
        if (typeof next === 'string') {
          setEditorMarkdown(editor, next, config)
        } else {
          setEditorContent(editor, next, config)
        }
        if (targetRef.current?.start) {
          setEditorTargetLines(editor, targetRef.current)
        }
      },
      read: () => {
        if (!editor) return undefined
        const { doc } = editor.state
        return {
          markdown: serializeDocumentToMarkdown(editor, doc),
          doc: readMarkdownDocument(editor, doc).toJSON(),
        }
      },
      focus: () => {
        editor?.commands.focus()
      },
    }),
    [editor, mathMode],
  )

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable)
  }, [editor, editable])

  useEffect(() => {
    if (editor) setEditorMathMode(editor, mathMode)
  }, [editor, mathMode])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const next = target?.start ? target : null
    setEditorTargetLines(editor, next)
    if (!next) return
    const frame = requestAnimationFrame(() => {
      if (editor.isDestroyed) return
      editor.view.dom
        .querySelector<HTMLElement>('[data-highlighted="true"]')
        ?.scrollIntoView({ block: 'center', behavior: 'instant' })
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, target])

  const surface = (
    <div
      data-slot='editor-container'
      className={cn(
        markdownSurfaceClass(variant),
        !editable && 'cursor-default',
        className,
        fullscreenId && fullscreenFill,
      )}
    >
      <EditorScrollArea
        editor={editor}
        toolbar={fullscreenId
          ? <FullscreenEditor.Toolbar>{toolbar}</FullscreenEditor.Toolbar>
          : toolbar}
      />
    </div>
  )

  if (!fullscreenId) return surface
  return <FullscreenEditor id={fullscreenId}>{surface}</FullscreenEditor>
}

function forEditor(
  content: string | JSONContent,
  mathMode: MathMode,
): string | JSONContent {
  return typeof content !== 'string' || mathMode === 'off'
    ? typeof content === 'string' ? content : normalizeParagraphLines(content)
    : normalizeMathDelimiters(content)
}
