import { codeEditorVariants } from '@/components/ui/code-editor'
import type { EditorLineTarget } from '@/lib/tiptap/decorations/target-lines'
import { cn } from '@/lib/utils'
import type { JSONContent } from '@tiptap/core'
import { lazy, Suspense } from 'react'

export type MarkdownSnapshot = {
  markdown: string
  doc: JSONContent
}

export type MarkdownEditorHandle = {
  /** Replaces the document content without adding to undo history. */
  write: (
    content: string | JSONContent,
    options?: { emitUpdate?: boolean },
  ) => void
  /** Reads the current serialized markdown and collapsed ProseMirror JSON. */
  read: () => MarkdownSnapshot | undefined
  /** Moves keyboard focus into the editor. */
  focus: () => void
}

export type MarkdownEditorVariant = 'default' | 'outline' | 'plain'

export type MarkdownEditorProps = {
  /** Markdown the editor opens with, or a document to reopen. */
  initialContent: string | JSONContent
  /** Receives updated markdown and a lazy reader for the collapsed ProseMirror JSON. */
  onChange?: (markdown: string, readDoc: () => JSONContent) => void
  /**
   * Receives `initialContent` as the editor itself serializes it, always
   * before the first `onChange`.
   */
  onBaseline?: (markdown: string) => void
  /** Called on Ctrl/Cmd+S. */
  onSave?: () => void
  /** Allows editing when true; renders read-only when false. */
  editable?: boolean
  /** Optional 1-based line or range to highlight and scroll into view. */
  target?: EditorLineTarget
  /** Stable id identifying this editor while in fullscreen. */
  fullscreenId?: string
  /** Extra controls rendered inside the fullscreen toolbar. */
  toolbar?: React.ReactNode
  /** Surface styling; `plain` sits flush inside panels without an outer border. */
  variant?: MarkdownEditorVariant
  placeholder?: string
  className?: string
  editorClassName?: string
  ref?: React.Ref<MarkdownEditorHandle>
}

const MarkdownEditorView = lazy(() =>
  import('./markdown-editor-view').then((mod) => ({
    default: mod.MarkdownEditorView,
  }))
)

export function markdownSurfaceClass(variant: MarkdownEditorVariant) {
  if (variant === 'plain') {
    return 'bg-m3-surface-container-lowest relative flex max-h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
  }
  return codeEditorVariants({ variant })
}

/** Lazy boundary for the reusable TipTap markdown editor. */
export function MarkdownEditor(props: MarkdownEditorProps) {
  const variant = props.variant ?? 'default'
  return (
    <Suspense
      fallback={
        <div
          aria-busy='true'
          data-slot='editor-container'
          className={cn(markdownSurfaceClass(variant), props.className)}
        />
      }
    >
      <MarkdownEditorView {...props} />
    </Suspense>
  )
}
