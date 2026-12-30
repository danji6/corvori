import { fullscreenGrow } from '@/components/ui'
import { EditorContextMenu } from '@/components/ui/editor-context-menu'
import { usePlaceholder } from '@/hooks/chat/composer-placeholder'
import { useCodeCompletion } from '@/hooks/code-completion'
import { type ComposerEditorRuntime, composerEditorRuntime } from '@/lib/chat/composer-editor-runtime'
import { isCovered } from '@/lib/focus-return'
import { InterpreterHighlight } from '@/lib/tiptap/decorations/interpreter'
import { MentionDecoration } from '@/lib/tiptap/decorations/mention'
import { ParticipantMentionDecoration, setEditorParticipantCandidates } from '@/lib/tiptap/decorations/participant-mention'
import { ShellHighlight } from '@/lib/tiptap/decorations/shell'
import { setEditorSkillRefs, SkillMentionDecoration } from '@/lib/tiptap/decorations/skill-mention'
import { handleInterpreterEnter, InterpreterInput } from '@/lib/tiptap/extensions/interpreter-input'
import { SnippetStops } from '@/lib/tiptap/extensions/snippet-stops'
import { editorKit, markdownEditorProps } from '@/lib/tiptap/kit'
import { cn } from '@/lib/utils'
import type { ParticipantMentionCandidate } from '@cv/core/mentions/participants'
import type { Slice } from '@tiptap/pm/model'
import { Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'
import { EditorContent, useEditor } from '@tiptap/react'
import { useEffect, useMemo } from 'react'

import { promptCompletionDocument, sessionCompletionSource } from '../prompts/session-completions'

export type ComposerEditorProps = {
  placeholder?: string
  autoFocus?: boolean
  interpreter?: boolean
  editorClassName?: string
  skillRefs?: ReadonlySet<string>
  participantCandidates?: readonly ParticipantMentionCandidate[]
  onReady?: (editor: Editor, runtime: ComposerEditorRuntime) => void
  /** ProseMirror keydown hook. Return true to stop default handling. */
  handleKeyDown?: (
    view: EditorView,
    event: KeyboardEvent,
    handleInterpreterEnter: () => boolean,
  ) => boolean
  /** ProseMirror paste hook. Return true to suppress default paste. */
  handlePaste?: (
    view: EditorView,
    event: ClipboardEvent,
    slice: Slice,
  ) => boolean
}

export function ComposerEditor({
  placeholder,
  autoFocus = true,
  interpreter = false,
  editorClassName,
  skillRefs,
  participantCandidates,
  onReady,
  handleKeyDown,
  handlePaste,
}: ComposerEditorProps) {
  const { extension: placeholderExtension, setEditor: setPlaceholderEditor } =
    usePlaceholder(placeholder)

  const extensions = useMemo(
    () => editorKit({
      debounce: 60,
      extraExtensions: [
        MentionDecoration,
        ParticipantMentionDecoration,
        SkillMentionDecoration,
        ShellHighlight,
        placeholderExtension,
        ...(interpreter ? [SnippetStops, InterpreterInput, InterpreterHighlight] : []),
      ],
    }),
    [interpreter, placeholderExtension],
  )

  const editor = useEditor({
    extensions,
    immediatelyRender: false,
    onSelectionUpdate: ({ editor, transaction }) => {
      if (!transaction.getMeta('pointer')) scheduleComposerStart(editor.view)
    },
    editorProps: markdownEditorProps({
      attributes: {
        class: cn(
          'min-h-9 group-data-fullscreen/fullscreen:min-h-full',
          editorClassName,
        ),
      },
      handleKeyDown: (view, event) => {
        if (
          handleKeyDown?.(
            view,
            event,
            () => Boolean(editor && handleInterpreterEnter(editor, event)),
          )
        ) {
          return true
        }
        // Home can leave the selection unchanged after manual scrolling.
        if (event.key !== 'Home') return false
        if (
          (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
          && !view.composing
        ) {
          const { doc, tr } = view.state
          view.dispatch(tr.setSelection(Selection.atStart(doc)).scrollIntoView())
          scheduleComposerStart(view)
          return true
        }
        scheduleComposerStart(view)
        return false
      },
      handlePaste,
    }),
  })

  useEffect(() => {
    setPlaceholderEditor(editor)
    return () => setPlaceholderEditor(null)
  }, [editor, setPlaceholderEditor])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !skillRefs) return
    setEditorSkillRefs(editor, skillRefs)
  }, [editor, skillRefs])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !participantCandidates) return
    setEditorParticipantCandidates(editor, participantCandidates)
  }, [editor, participantCandidates])

  useEffect(() => {
    if (!editor) return
    // Focus only if not covered by a modal
    if (autoFocus && !isCovered(editor.view.dom)) {
      editor.view.dom.focus({ preventScroll: true })
      editor.commands.focus('end', { scrollIntoView: false })
    }
    onReady?.(editor, composerEditorRuntime)
    // onReady is intentionally excluded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  const completionPopup = useCodeCompletion(
    interpreter ? editor : null,
    sessionCompletionSource,
    { document: promptCompletionDocument },
  )

  return (
    <div data-slot='editor-container' className={fullscreenGrow}>
      <EditorContextMenu editor={editor}>
        <EditorContent className={fullscreenGrow} editor={editor} />
      </EditorContextMenu>
      {completionPopup}
    </div>
  )
}

/** Reveals the top inset after the browser has scrolled the caret into view. */
function scheduleComposerStart(view: EditorView) {
  const { doc, selection } = view.state
  if (!(selection instanceof TextSelection) || !selection.empty) return
  const start = Selection.atStart(doc)
  if (!selection.$head.sameParent(start.$head)) return

  requestAnimationFrame(() => {
    if (view.isDestroyed || !view.hasFocus() || view.composing) return
    if (!view.state.selection.eq(selection)) return
    const viewport = view.dom.closest<HTMLElement>(
      '[data-slot="composer-scroll-viewport"]',
    )
    if (!viewport?.scrollTop) return
    if (selection.head === start.head || view.endOfTextblock('up')) {
      viewport.scrollTop = 0
    }
  })
}
