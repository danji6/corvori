import type { PendingMessage } from '@/lib/chat'
import { useComposerDraft } from '@/lib/chat/composer-draft-store'
import type { ComposerEditorRuntime } from '@/lib/chat/composer-editor-runtime'
import { listenForComposerInsertion } from '@/lib/chat/composer-insert'
import { registerFocusReturn } from '@/lib/focus-return'
import { type ActiveMention, getActiveMention } from '@cv/core/mentions/parse'
import { type ActiveParticipantMention, getActiveParticipantMention } from '@cv/core/mentions/participants'
import { type ActiveSkillMention, getActiveSkillMention } from '@cv/core/mentions/skills'
import type { Node, Slice } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'
import type { MouseEvent, Ref, RefObject } from 'react'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'

const INTERACTIVE = 'a,button,img,input,select,textarea,[contenteditable]'

/** Stops at the first non-whitespace character instead of flattening the whole doc. */
function hasNonWhitespaceText(doc: Node): boolean {
  let found = false
  doc.descendants((node) => {
    if (found) return false
    if (node.isText && node.text && /\S/.test(node.text)) {
      found = true
      return false
    }
  })
  return found
}

/** Reads slash-command text only when the document starts with `/`. */
function readCommandText(doc: Node): string | null {
  const first = doc.firstChild
  if (!first) return null
  if (first.isTextblock && !first.textContent.startsWith('/')) return null
  const text = doc.textBetween(0, doc.content.size, '\n')
  return text.startsWith('/') ? text : null
}

/** Checks only the active textblock prefix for an in-progress `%path` mention. */
function readActiveMention(doc: Node, pos: number): ActiveMention | null {
  const $pos = doc.resolve(pos)
  if (!$pos.parent.isTextblock) return null
  const before = $pos.parent.textBetween(0, $pos.parentOffset, '\n', '\n')
  if (!before.includes('%')) return null
  const match = getActiveMention(before, before.length)
  if (!match) return null
  const offset = $pos.start()
  return {
    query: match.query,
    start: offset + match.start,
    end: offset + match.end,
  }
}

/** Checks only the active textblock prefix for an in-progress `@participant` mention. */
function readActiveParticipantMention(
  doc: Node,
  pos: number,
): ActiveParticipantMention | null {
  const $pos = doc.resolve(pos)
  if (!$pos.parent.isTextblock) return null
  const before = $pos.parent.textBetween(0, $pos.parentOffset, '\n', '\n')
  if (!before.includes('@')) return null
  const match = getActiveParticipantMention(before, before.length)
  if (!match) return null
  const offset = $pos.start()
  return {
    query: match.query,
    start: offset + match.start,
    end: offset + match.end,
  }
}

function sameActiveMention(
  a: ActiveMention | null,
  b: ActiveMention | null,
): boolean {
  return (
    a === b
    || (a !== null
      && b !== null
      && a.start === b.start
      && a.end === b.end
      && a.query === b.query)
  )
}

/** Checks only the active textblock prefix for an in-progress `$skill` mention. */
function readActiveSkillMention(
  doc: Node,
  pos: number,
): ActiveSkillMention | null {
  const $pos = doc.resolve(pos)
  if (!$pos.parent.isTextblock) return null
  const before = $pos.parent.textBetween(0, $pos.parentOffset, '\n', '\n')
  if (!before.includes('$')) return null
  const match = getActiveSkillMention(before, before.length)
  if (!match) return null
  const offset = $pos.start()
  return {
    query: match.query,
    start: offset + match.start,
    end: offset + match.end,
  }
}

// Only one composer is mounted, so it shares a fixed fullscreen view id.
export const COMPOSER_FULLSCREEN_ID = 'composer'

/** Imperative handle exposed to parents for focusing the composer. */
export type ComposerHandle = {
  focus: (options?: FocusOptions) => void
  /** Inserts a starter only while the composer is empty and restored. */
  insertStarter: (markdown: string) => void
  openAttachments: () => void
  prepareDraftMove: () => ((destination: string) => Promise<void>) | null
}

type UseComposerEditorOptions = {
  draftKey?: string
  editorRef: RefObject<Editor | null>
  inputRef?: Ref<ComposerHandle>
  onRestoreMessage: (message: PendingMessage) => void
  onTyping?: () => void
  canInsertStarter?: boolean
  onAddFiles?: () => void
  prepareAttachmentMove?: () => ((destination: string) => Promise<void>) | null
}

/** Owns composer editor state, draft restoration, and editor lifecycle effects. */
export function useComposerEditor({
  draftKey,
  editorRef,
  inputRef,
  onRestoreMessage,
  onTyping,
  canInsertStarter = false,
  onAddFiles,
  prepareAttachmentMove,
}: UseComposerEditorOptions) {
  const draft = useComposerDraft(draftKey)

  useEffect(
    () =>
      listenForComposerInsertion((text) => {
        const editor = editorRef.current
        if (!editor?.isEditable) return false
        editor
          .chain()
          .focus()
          .insertContent({
            type: 'paragraph',
            content: [{ type: 'text', text }],
          })
          .run()
        return true
      }),
    [editorRef],
  )

  const [hasText, setHasText] = useState(false)
  const [commandText, setCommandText] = useState<string | null>(null)
  const [editorReady, setEditorReady] = useState(false)
  const [restoredKey, setRestoredKey] = useState<string | undefined>(undefined)
  const [activeMention, setActiveMention] = useState<ActiveMention | null>(null) // dprint-ignore
  const [activeParticipantMention, setActiveParticipantMention] = useState<ActiveParticipantMention | null>(null)
  const [activeSkillMention, setActiveSkillMention] = useState<ActiveSkillMention | null>(null)
  const [isShellMode, setIsShellMode] = useState(false)
  const runtimeRef = useRef<ComposerEditorRuntime | null>(null)
  const suppressTypingRef = useRef(false)
  
  const syncedRef = useRef({
    hasText: false,
    commandText: null as string | null,
    isShellMode: false,
    activeMention: null as ActiveMention | null,
    activeParticipantMention: null as ActiveParticipantMention | null,
    activeSkillMention: null as ActiveSkillMention | null,
  })

  const draftRef = useRef(draft)
  const onRestoreMessageRef = useRef(onRestoreMessage)
  const onTypingRef = useRef(onTyping)

  useLayoutEffect(() => {
    draftRef.current = draft
  }, [draft])

  useEffect(() => {
    onRestoreMessageRef.current = onRestoreMessage
  }, [onRestoreMessage])

  useEffect(() => {
    onTypingRef.current = onTyping
  }, [onTyping])

  const applyContent = useCallback((editor: Editor, content: string) => {
    if (content) suppressTypingRef.current = true
    runtimeRef.current?.setContent(editor, content)
  }, [])

  useImperativeHandle(
    inputRef,
    () => ({
      focus: (options) => editorRef.current?.view.dom.focus(options),
      insertStarter: (markdown) => {
        const editor = editorRef.current
        if (!editor || !canInsertStarter) return
        if (editor.state.doc.textContent.trim()) return
        applyContent(editor, markdown)
        editor.commands.focus('end')
      },
      openAttachments: () => onAddFiles?.(),
      prepareDraftMove: () => {
        const editor = editorRef.current
        const runtime = runtimeRef.current
        const moveAttachments = prepareAttachmentMove?.()
        if (!editor || !runtime || !moveAttachments) return null
        const document = runtime.draftDocument(editor)
        const currentDraft = draft
        return async (destination) => {
          await moveAttachments(destination)
          currentDraft.moveTo(destination, document)
        }
      },
    }),
    [
      applyContent,
      canInsertStarter,
      draft,
      editorRef,
      onAddFiles,
      prepareAttachmentMove,
    ],
  )

  useEffect(
    () => registerFocusReturn(() => editorRef.current?.view.dom ?? null),
    [editorRef],
  )

  const syncMention = useCallback((editor: Editor) => {
    const { doc, selection } = editor.state
    const next = readActiveMention(doc, selection.from)
    if (!sameActiveMention(syncedRef.current.activeMention, next)) {
      syncedRef.current.activeMention = next
      setActiveMention(next)
    }
    const nextParticipant = readActiveParticipantMention(doc, selection.from)
    if (
      !sameActiveMention(
        syncedRef.current.activeParticipantMention,
        nextParticipant,
      )
    ) {
      syncedRef.current.activeParticipantMention = nextParticipant
      setActiveParticipantMention(nextParticipant)
    }
    const nextSkill = readActiveSkillMention(doc, selection.from)
    if (!sameActiveMention(syncedRef.current.activeSkillMention, nextSkill)) {
      syncedRef.current.activeSkillMention = nextSkill
      setActiveSkillMention(nextSkill)
    }
  }, [])

  const syncFromEditor = useCallback(
    (editor: Editor) => {
      const { doc } = editor.state
      const nextHasText = hasNonWhitespaceText(doc)
      if (syncedRef.current.hasText !== nextHasText) {
        syncedRef.current.hasText = nextHasText
        setHasText(nextHasText)
      }
      const nextCommandText = readCommandText(doc)
      if (syncedRef.current.commandText !== nextCommandText) {
        syncedRef.current.commandText = nextCommandText
        setCommandText(nextCommandText)
      }
      const nextShellMode = (runtimeRef.current?.composerShellText(doc) ?? null) !== null
      if (syncedRef.current.isShellMode !== nextShellMode) {
        syncedRef.current.isShellMode = nextShellMode
        setIsShellMode(nextShellMode)
      }
      syncMention(editor)
    },
    [syncMention],
  )

  const restoredKeyRef = useRef<string>(undefined)
  const restoreDraft = useCallback(
    (editor: Editor, currentDraft = draftRef.current) => {
      const previousKey = restoredKeyRef.current
      if (previousKey === draftKey) return
      restoredKeyRef.current = draftKey

      if (!draftKey) {
        if (previousKey !== undefined) {
          suppressTypingRef.current = false
          runtimeRef.current?.resetDocument(editor, undefined)
          syncFromEditor(editor)
        }
        setRestoredKey(undefined)
        return
      }

      const saved = currentDraft.read()
      if (previousKey !== undefined) {
        // Switching sessions replaces the document and clears undo history.
        suppressTypingRef.current = false
        runtimeRef.current?.resetDocument(editor, saved)
        syncFromEditor(editor)
      } else if (saved && editor.isEmpty) {
        suppressTypingRef.current = false
        runtimeRef.current?.resetDocument(editor, saved)
        syncFromEditor(editor)
      }
      setRestoredKey(draftKey)
    },
    [draftKey, syncFromEditor],
  )

  useLayoutEffect(() => {
    const editor = editorRef.current
    if (editor && !editor.isDestroyed) restoreDraft(editor, draft)
  }, [draft, editorRef, restoreDraft])

  const restorePendingMessage = useCallback(
    (message: PendingMessage) => {
      const editor = editorRef.current
      if (!editor || editor.isDestroyed) return false
      applyContent(editor, message.content)
      onRestoreMessageRef.current(message)
      return true
    },
    [applyContent, editorRef],
  )

  const handleEditorReady = useCallback(
    (editor: Editor, runtime: ComposerEditorRuntime) => {
      editorRef.current = editor
      runtimeRef.current = runtime
      editor.on('update', () => {
        const { doc } = editor.state
        syncFromEditor(editor)
        draftRef.current.save(() => runtime.draftDocument(editor, doc))
        if (suppressTypingRef.current) {
          suppressTypingRef.current = false
          return
        }
        if (hasNonWhitespaceText(doc)) {
          onTypingRef.current?.()
        }
      })
      editor.on('selectionUpdate', () => syncMention(editor))
      restoreDraft(editor)
      syncFromEditor(editor)
      setEditorReady(true)
    },
    [editorRef, restoreDraft, syncFromEditor, syncMention],
  )

  const handleSurfaceMouseDown = useCallback(
    (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (!event.currentTarget.contains(target)) return
      if (event.button !== 0 || target.closest(INTERACTIVE)) return
      event.preventDefault()
      const editor = editorRef.current
      if (!editor) return
      editor.view.dom.focus({ preventScroll: true })
      editor.commands.focus(null, { scrollIntoView: false })
    },
    [editorRef],
  )

  const clearEditor = useCallback(() => {
    editorRef.current?.commands.clearContent(true)
    if (syncedRef.current.hasText) {
      syncedRef.current.hasText = false
      setHasText(false)
    }
    if (syncedRef.current.commandText !== null) {
      syncedRef.current.commandText = null
      setCommandText(null)
    }
    if (syncedRef.current.activeMention !== null) {
      syncedRef.current.activeMention = null
      setActiveMention(null)
    }
    if (syncedRef.current.activeParticipantMention !== null) {
      syncedRef.current.activeParticipantMention = null
      setActiveParticipantMention(null)
    }
    if (syncedRef.current.activeSkillMention !== null) {
      syncedRef.current.activeSkillMention = null
      setActiveSkillMention(null)
    }
    if (syncedRef.current.isShellMode) {
      syncedRef.current.isShellMode = false
      setIsShellMode(false)
    }
    draftRef.current.clear()
  }, [editorRef])

  const setEditorText = useCallback(
    (text: string) => {
      editorRef.current?.chain().setContent(text).focus('end').run()
    },
    [editorRef],
  )

  const serializeContent = useCallback(
    (editor: Editor) => runtimeRef.current?.serializeContent(editor) ?? '',
    [],
  )

  const pasteShellText = useCallback(
    (editor: Editor, text: string) =>
      runtimeRef.current?.pasteShellText(editor, text) ?? false,
    [],
  )

  const captureSharePaste = useCallback(
    (editor: Editor, event: ClipboardEvent, slice: Slice) =>
      runtimeRef.current?.captureSharePaste(editor, event, slice) ?? null,
    [],
  )

  const isReady = editorReady && (!draftKey || restoredKey === draftKey)

  return {
    activeMention,
    activeParticipantMention,
    activeSkillMention,
    captureSharePaste,
    clearEditor,
    commandText,
    handleEditorReady,
    handleSurfaceMouseDown,
    hasText,
    isShellMode,
    isReady,
    pasteShellText,
    restorePendingMessage,
    serializeContent,
    setEditorText,
  }
}
