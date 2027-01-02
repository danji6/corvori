import { cn } from '@/lib/utils'
import { lazy, Suspense } from 'react'

export type CodeMirrorLineTarget = {
  start?: number
  end?: number
}

export type CodeMirrorEditorHandle = {
  /** Replaces editor text without invoking `onChange` or adding to history. */
  write: (content: string) => void
  /** Moves keyboard focus into the editor. */
  focus: () => void
  /** Scrolls to and highlights the requested 1-based line range. */
  scrollToTarget: (target?: CodeMirrorLineTarget) => void
}

export type CodeMirrorEditorProps = {
  /** Initial document text. */
  initialContent: string
  /** Filename or path used to resolve syntax highlighting. */
  filename?: string
  /** Called when the user modifies the document. */
  onChange?: (value: string) => void
  /** Called on Ctrl/Cmd+S. */
  onSave?: () => void
  /** Allows editing when true; renders read-only when false. */
  editable?: boolean
  /** Enables soft line wrapping when true. */
  lineWrapping?: boolean
  /** Optional 1-based line or range to highlight and scroll into view. */
  target?: CodeMirrorLineTarget
  /** Stable id identifying this editor while in fullscreen. */
  fullscreenId?: string
  /** Extra controls rendered in the fullscreen toolbar. */
  toolbar?: React.ReactNode
  /** Accessible label for the editor content region. */
  ariaLabel?: string
  className?: string
  ref?: React.Ref<CodeMirrorEditorHandle>
}

const CodeMirrorEditorView = lazy(() =>
  import('./codemirror-editor-view').then((mod) => ({
    default: mod.CodeMirrorEditorView,
  }))
)

/** Lazy boundary for the CodeMirror 6 code and text editor. */
export function CodeMirrorEditor(props: CodeMirrorEditorProps) {
  return (
    <Suspense
      fallback={
        <div
          aria-busy='true'
          data-slot='codemirror-container'
          className={cn(
            'bg-m3-surface-container-lowest flex min-h-0 flex-1',
            props.className,
          )}
        />
      }
    >
      <CodeMirrorEditorView {...props} />
    </Suspense>
  )
}
