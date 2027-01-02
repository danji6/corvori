import type { MarkdownEditorHandle, MarkdownSnapshot } from '@/components/ui/markdown-editor'
import { MarkdownEditorView } from '@/components/ui/markdown-editor-view'
import type { JSONContent } from '@tiptap/core'

/**
 * What the editor holds, in both the forms it is needed in: markdown to save
 * (potentially different after formatting), and the document to reopen.
 */
export type PlanSnapshot = MarkdownSnapshot

/** Imperative access to the plan editor's document. */
export type PlanEditorHandle = MarkdownEditorHandle

export type PlanEditorProps = {
  /** Markdown the editor opens with, or a document to reopen. */
  initialContent: string | JSONContent
  /** Receives updated markdown and a lazy reader for the collapsed ProseMirror JSON. */
  onChange: (markdown: string, readDoc: () => JSONContent) => void
  /**
   * Receives `initialContent` as the editor itself serializes it, always
   * before the first `onChange` (before the initial format happens).
   */
  onBaseline?: (markdown: string) => void
  /** Called on the save shortcut. */
  onSave?: () => void
  /** Stable id identifying this editor while in fullscreen. */
  fullscreenId: string
  /** Extra controls, rendered in the editor's toolbar. */
  toolbar?: React.ReactNode
  ref?: React.Ref<PlanEditorHandle>
}

/** Markdown editor for session plans. */
export function PlanEditor(props: PlanEditorProps) {
  return <MarkdownEditorView {...props} variant='default' />
}
