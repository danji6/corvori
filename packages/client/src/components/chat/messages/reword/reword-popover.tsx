import { AgentItemLabel } from '@/components/chat/sessions/agent-combobox'
import { AgentModelPicker } from '@/components/chat/sessions/agent-model-picker'
import { ChevronDownIcon, SparklesIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { Textarea } from '@/components/ui/textarea'
import { useAccountId } from '@/hooks/account-scope'
import { useMathMode } from '@/hooks/chat/resolved-settings'
import { useActiveSession } from '@/hooks/chat/session'
import { rememberRewordPrompt } from '@/lib/chat/reword-store'
import { getTitlebarHeight } from '@/lib/desktop-titlebar'
import { toastError } from '@/lib/notifications'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { MAX_PROMPT_CONTENT_CHARS } from '@cv/core/limits'
import { useAction, useMutation } from 'convex/react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { useMessageHighlightMenu } from '../message-highlight-context'
import { useMessageList } from '../message-list/message-list-context'
import { RewordContextControls } from './context-controls'
import { RewordPromptPicker } from './prompt-picker'
import { startRewordFeedback } from './replacement-feedback'
import { RewordUndoBar } from './reword-undo-bar'
import { type EditorRewordSelection, editorSelectionRange, editorSelectionRect, type MessageRewordSelection, type RewordSelection } from './selection'
import { useRewordSettings } from './use-reword-settings'

type RewordPopoverProps = {
  target: RewordSelection
  onClose: () => void
}

type AppliedMessageState = {
  mode: 'message'
  previousTarget: MessageRewordSelection
  rewrittenMarkdown: string
  rewrittenFragment: string
  range?: Range
  rect: DOMRect
  prompt: string
}

type AppliedEditorState = {
  mode: 'editor'
  previousTarget: EditorRewordSelection
  appliedRange: { from: number; to: number }
  rewrittenFragment: string
  range?: Range
  rect: DOMRect
  prompt: string
}

type AppliedRewordState = AppliedMessageState | AppliedEditorState

const REWORD_POPOVER_ROOM = 340

/** Reserves room below the anchor so changes in popup height don't move it. */
function getRewordAnchorRect(rect: DOMRect) {
  const viewport = window.visualViewport
  const top = viewport?.offsetTop ?? 0
  const bottom = top + (viewport?.height ?? window.innerHeight)
  const minY = Math.max(top, getTitlebarHeight()) + 8
  const y = Math.max(minY, Math.min(rect.bottom, bottom - REWORD_POPOVER_ROOM))
  return new DOMRect(rect.x, y, rect.width)
}

export function RewordPopover({ target, onClose }: RewordPopoverProps) {
  const session = useActiveSession()
  if (!session) return null
  return <RewordFlow initialTarget={target} onClose={onClose} sessionId={session._id} />
}

function RewordFlow({
  initialTarget,
  onClose,
  sessionId,
}: {
  initialTarget: RewordSelection
  onClose: () => void
  sessionId: Id<'sessions'>
}) {
  const userId = useAccountId()
  const settings = useRewordSettings(sessionId)
  const generate = useAction(api.actions.messages.reword)
  const edit = useMutation(api.chat.editMessagePart)
  const math = useMathMode()
  const list = useMessageList()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pickerTriggerRef = useRef<HTMLButtonElement>(null)
  const operationRef = useRef<{ cancel?: () => void }>(undefined)

  const [target, setTarget] = useState<RewordSelection>(initialTarget)
  const [prompt, setPrompt] = useState('')
  const [pending, setPending] = useState<'generate' | 'undo'>()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [applied, setApplied] = useState<AppliedRewordState>()

  const anchor = useMemo(() => ({
    getBoundingClientRect: () => getRewordAnchorRect(target.rect),
  }), [target.rect])

  const activeRange = applied ? applied.range : target.range
  const textHighlight = useMemo(
    () =>
      activeRange
        ? {
          range: activeRange,
          ...(target.mode === 'editor' && { allowEditable: true as const }),
        }
        : EMPTY_HIGHLIGHT,
    [activeRange, target.mode],
  )
  const setHighlightOpen = useMessageHighlightMenu(textHighlight)

  useEffect(() => {
    setHighlightOpen(Boolean(activeRange))
  }, [setHighlightOpen, activeRange])

  useEffect(() => () => {
    operationRef.current?.cancel?.()
    operationRef.current = undefined
  }, [])

  function finishAndClose() {
    onClose()
    if (target.mode === 'editor' && !target.editor.isDestroyed) {
      target.editor.view.focus()
    }
  }

  function cancelAndClose() {
    operationRef.current?.cancel?.()
    operationRef.current = undefined
    rememberRewordPrompt(userId, prompt)
    finishAndClose()
  }

  async function submit() {
    if (pending || !settings.modelId) return
    rememberRewordPrompt(userId, prompt)
    const operation: { cancel?: () => void } = {}
    operationRef.current = operation
    setPending('generate')
    try {
      const rewritten = await generate({
        sessionId,
        messageId: target.messageId,
        version: target.version,
        part: target.part,
        selection: target.selection,
        prompt,
        agentId: settings.agentId,
        modelId: settings.modelId,
        effort: settings.effort,
        context: settings.context,
        ...(target.mode === 'editor' && { draftText: target.original }),
      })
      if (operationRef.current !== operation) return

      if (target.mode === 'editor') {
        const { replaceEditorRewordSelection } = await import('./replace')
        if (operationRef.current !== operation) return
        const range = replaceEditorRewordSelection(
          target.editor,
          target.from,
          target.to,
          rewritten,
        )
        if (!range) {
          toastError(undefined, 'Could not locate the selection in the editor.')
          return
        }
        const appliedDomRange = editorSelectionRange(target.editor, range.from, range.to)
        setApplied({
          mode: 'editor',
          previousTarget: target,
          appliedRange: range,
          rewrittenFragment: rewritten,
          range: appliedDomRange,
          rect: editorSelectionRect(target.editor, range.from, range.to),
          prompt,
        })
        return
      }

      const { replaceRewordSelection } = await import('./replace')
      if (operationRef.current !== operation) return
      const text = replaceRewordSelection(target, rewritten, math)
      if (!text) {
        toastError(undefined, 'Could not locate the selection to replace.')
        return
      }
      const feedback = startRewordFeedback(target, rewritten, list)
      operation.cancel = feedback.cancel
      const result = await edit({
        sessionId,
        messageId: target.messageId,
        ...target.part,
        text,
        rewriteSource: { version: target.version, text: target.original },
      })
      const effectiveMessageId = result.messageId
      feedback.setMessageId(effectiveMessageId)
      if (operationRef.current !== operation) return
      const range = await feedback.finish()
      if (operationRef.current !== operation) return
      setApplied({
        mode: 'message',
        previousTarget: { ...target, messageId: effectiveMessageId },
        rewrittenMarkdown: text,
        rewrittenFragment: rewritten,
        range,
        rect: range?.getBoundingClientRect() ?? target.rect,
        prompt,
      })
    } catch (error) {
      if (operationRef.current === operation) {
        toastError(error, 'Could not reword the selection')
      }
    } finally {
      operation.cancel?.()
      if (operationRef.current === operation) {
        operationRef.current = undefined
        setPending(undefined)
      }
    }
  }

  async function undoApplied() {
    if (!applied || pending) return
    if (applied.mode === 'editor') {
      const { previousTarget, appliedRange } = applied
      const { editor } = previousTarget
      const undone = editor.commands.undo()
      if (!undone) {
        const { replaceEditorRewordSelection } = await import('./replace')
        replaceEditorRewordSelection(
          editor,
          appliedRange.from,
          appliedRange.to,
          previousTarget.selection,
        )
      }
      const { from, to } = editor.state.selection
      setTarget({
        ...previousTarget,
        from,
        to,
        range: editorSelectionRange(editor, from, to),
        original: serializeDocumentToMarkdown(editor),
        rect: editorSelectionRect(editor, from, to),
      })
      setPrompt(applied.prompt)
      setApplied(undefined)
      return
    }

    const operation: { cancel?: () => void } = {}
    operationRef.current = operation
    setPending('undo')
    try {
      const { previousTarget, rewrittenMarkdown, rewrittenFragment, range } = applied
      const feedbackTarget: MessageRewordSelection = {
        ...previousTarget,
        body: bodyForRange(range, previousTarget.body),
        selection: rewrittenFragment,
        original: rewrittenMarkdown,
        range: range ?? previousTarget.range,
        rect: applied.rect,
      }
      const feedback = startRewordFeedback(feedbackTarget, previousTarget.selection, list)
      operation.cancel = feedback.cancel
      const result = await edit({
        sessionId,
        messageId: previousTarget.messageId,
        ...previousTarget.part,
        text: previousTarget.original,
        rewriteSource: { version: previousTarget.version, text: rewrittenMarkdown },
      })
      const effectiveMessageId = result.messageId
      feedback.setMessageId(effectiveMessageId)
      if (operationRef.current !== operation) return
      const restoredRange = await feedback.finish()
      if (operationRef.current !== operation) return
      setTarget({
        ...previousTarget,
        messageId: effectiveMessageId,
        body: bodyForRange(restoredRange, previousTarget.body),
        range: restoredRange ?? previousTarget.range,
        rect: restoredRange?.getBoundingClientRect() ?? previousTarget.rect,
      })
      setPrompt(applied.prompt)
      setApplied(undefined)
    } catch (error) {
      if (operationRef.current === operation) {
        toastError(error, 'Could not undo the rewrite')
      }
    } finally {
      operation.cancel?.()
      if (operationRef.current === operation) {
        operationRef.current = undefined
        setPending(undefined)
      }
    }
  }

  function rewordAgain() {
    if (!applied) return
    if (applied.mode === 'editor') {
      const { previousTarget, appliedRange, rewrittenFragment, range, rect } = applied
      setTarget({
        ...previousTarget,
        from: appliedRange.from,
        to: appliedRange.to,
        range: range
          ?? editorSelectionRange(previousTarget.editor, appliedRange.from,
            appliedRange.to),
        selection: rewrittenFragment,
        original: serializeDocumentToMarkdown(previousTarget.editor),
        rect,
      })
    } else {
      const { previousTarget, rewrittenMarkdown, rewrittenFragment, range, rect } =
        applied
      setTarget({
        ...previousTarget,
        body: bodyForRange(range, previousTarget.body),
        original: rewrittenMarkdown,
        selection: rewrittenFragment,
        range: range ?? previousTarget.range,
        rect,
      })
    }
    setPrompt(applied.prompt)
    setApplied(undefined)
  }

  if (applied) {
    return (
      <RewordUndoBar
        rect={applied.rect}
        undoing={pending === 'undo'}
        onUndo={() => void undoApplied()}
        onRewordAgain={rewordAgain}
        onDone={finishAndClose}
      />
    )
  }

  return (
    <Popover
      open
      onOpenChange={(open, details) => {
        if (open) return
        const accidental = details.reason === 'outside-press'
          || details.reason === 'focus-out'
        if (accidental && (pickerOpen || prompt.trim() || pending === 'generate')) {
          details.cancel()
          return
        }
        cancelAndClose()
      }}
    >
      <Popover.Content
        anchor={anchor}
        align='end'
        collisionAvoidance={{ side: 'none', align: 'shift' }}
        initialFocus={inputRef}
        className='max-h-(--available-height) w-96 gap-2.5 overflow-hidden px-3.5 py-3'
      >
        <div className='flex shrink-0 items-center justify-between'>
          <Popover.Title className='flex items-center gap-2 text-base'>
            <SparklesIcon className='text-m3-primary size-4' />
            Reword
          </Popover.Title>
          <RewordPromptPicker
            onPick={(value) => {
              setPrompt(value)
              inputRef.current?.focus()
            }}
          />
        </div>

        <div className='min-h-0 space-y-2.5 overflow-y-auto overscroll-contain'>
          <Textarea
            ref={inputRef}
            aria-label='Prompt'
            value={prompt}
            rows={2}
            className='max-h-40'
            maxLength={MAX_PROMPT_CONTENT_CHARS}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void submit()
              }
            }}
            placeholder='How should the selected text change?'
          />

          <AgentModelPicker
            agent={{
              options: settings.agentPicker.options,
              linkedIds: settings.agentPicker.linkedIds,
              selectedId: settings.agentId,
              selectedAgent: settings.selectedAgent,
              headerAgent: settings.headerAgent,
              inSession: settings.agentPicker.inSession,
              loading: settings.agentPicker.loading,
              allowDeselect: false,
              onSelect: settings.pickAgent,
            }}
            modelSettings={settings.pickerModelSettings}
            sessionId={sessionId}
            resetKey={sessionId}
            triggerRef={pickerTriggerRef}
            ariaLabel='Reword agent and model picker'
            side='bottom'
            align='start'
            onOpenChange={setPickerOpen}
            trigger={
              <RippleButton
                ref={pickerTriggerRef}
                type='button'
                variant='input'
                aria-label='Select reword agent and model'
                className={cn(
                  'w-full justify-between gap-2 py-0 has-[>svg]:pr-3',
                  settings.headerAgent
                    ? 'has-[>svg]:pl-1.25'
                    : 'has-[>svg]:pl-3.5',
                )}
              >
                <AgentItemLabel
                  agent={settings.headerAgent}
                  placeholder='Select agent'
                  className='size-7'
                />
                <ChevronDownIcon className='text-muted-foreground size-3.5 shrink-0' />
              </RippleButton>
            }
          />

          <RewordContextControls
            context={settings.context}
            update={(patch, commit) =>
              settings.update({ context: { ...settings.context, ...patch } }, commit)}
          />
        </div>

        <div className='mt-2 flex shrink-0 justify-end gap-1.5'>
          <RippleButton
            type='button'
            size='sm'
            variant='stealth'
            onClick={cancelAndClose}
          >
            Cancel
          </RippleButton>
          <RippleButton
            type='button'
            size='sm'
            disabled={!!pending || !settings.modelId}
            onClick={() => void submit()}
          >
            {pending === 'generate' ? 'Rewording…' : 'Reword'}
          </RippleButton>
        </div>
      </Popover.Content>
    </Popover>
  )
}

function bodyForRange(range: Range | undefined, fallback: Element): Element {
  const container = range?.commonAncestorContainer
  const element = container instanceof Element ? container : container?.parentElement
  return element?.closest('[data-quote-part] .chat-markdown') ?? fallback
}

const EMPTY_HIGHLIGHT = { messageIds: new Set<string>() }
