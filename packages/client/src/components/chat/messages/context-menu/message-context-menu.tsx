import type { ContextMenuOpenTarget } from '@/components/ui'
import { ContextMenu } from '@/components/ui'
import { ArrowReloadHorizontalIcon, ReplyIcon, SparklesIcon } from '@/components/ui/icons'
import { readTerminalSelection } from '@/components/ui/terminal'
import { useMessageStore, useRetryMessage } from '@/hooks/chat'
import type { MessageRecord } from '@/lib/chat'
import { isHiddenMessage } from '@/lib/chat/messages'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { ReplySelection } from '@cv/convex/validators/messages'
import type { UIMessage } from 'ai'
import { lazy, Suspense, useCallback, useMemo, useRef, useState } from 'react'

import { prefetchRichTextEditor } from '../editor/editable-text'
import { useMessageEdit } from '../editor/message-edit-context'
import { captureMessageEditSelection, captureMessageTextRange, messageEditSelectionOptions, type MessageEditSelectionSnapshot } from '../message-edit-selection'
import type { HighlightSelection } from '../message-highlight-context'
import { captureQuoteSelection } from '../message-quote-selection'
import { useReplyAction } from '../reply-action'
import { captureRewordSelection, type RewordSelection } from '../reword/selection'
import { useConfirmDeletion } from './delete-confirmations'
import { createWholeMessageSelection, resolveDeletionTarget, withWholeMessage } from './deletion-target'
import { MESSAGE_MENU_TRIGGER_CLASS } from './forward-message-menu'
import { CopyMenu, DeleteMenu, EditMenu } from './message-menu-items'
import { getMessageContextMenuState, type GroupScope, textBlockHighlight } from './message-menu-state'
import { type MessageTarget, resolveMessageTarget, TargetActions } from './target-actions'
import { useMenuHighlight } from './use-menu-highlight'
import { resolveWorkDeletion } from './work-deletion'

const RewordPopover = lazy(() =>
  import('../reword/reword-popover').then(({ RewordPopover }) => ({
    default: RewordPopover,
  }))
)

export type MessageContextMenuProps = {
  message: UIMessage
  record?: MessageRecord
  row: MessageRow
  canMutate: boolean
  children: React.ReactElement
}

export type PointerSelection = ContextMenuOpenTarget & { range?: Range }

type MenuSelection = {
  editSelection: MessageEditSelectionSnapshot
  scope: GroupScope | null
  target: MessageTarget | null
  context: ReturnType<typeof resolveDeletionTarget>
  highlight: HighlightSelection
  selectedText?: string
  quote?: ReplySelection
  reword?: RewordSelection
}

function getSelectedText(): string | undefined {
  return document.getSelection()?.toString() || undefined
}

export function MessageContextMenu({
  message,
  record,
  row,
  canMutate,
  children,
}: MessageContextMenuProps) {
  const store = useMessageStore()
  const [selection, setSelection] = useState<MenuSelection | null>(null)
  const [reword, setReword] = useState<RewordSelection>()
  const pointerSelection = useRef<PointerSelection | null>(null)
  const editingMessageId = useMessageEdit()?.editingMessageId
  const isEditingThisMessage = editingMessageId === message.id

  const {
    onOpenChange: handleOpenChange,
    preview: previewHighlight,
    sync: syncMenuHighlight,
  } = useMenuHighlight(selection?.highlight ?? null)

  function preserveSelection(event: React.MouseEvent) {
    pointerSelection.current = null
    if (event.button !== 2 || event.shiftKey) return
    const target = event.target instanceof Element && event.target !== event.currentTarget
      ? event.target
      : null
    // WebKit can change the selection before dispatching contextmenu.
    pointerSelection.current = {
      x: event.clientX,
      y: event.clientY,
      target,
      range: captureMessageTextRange(message.id),
    }
    if (getSelectedText()) event.preventDefault()
  }

  function handleOpen({ x, y, target }: ContextMenuOpenTarget) {
    const press = pointerSelection.current
    pointerSelection.current = null
    const samePress = press && press.x === x && press.y === y && press.target === target
    const terminalSelection = readTerminalSelection(target)
    let range: Range | undefined
    if (!terminalSelection) {
      range = samePress ? press.range : captureMessageTextRange(message.id)
    }
    const nextTarget = resolveMessageTarget(target)
    // Preload the editor in case the user intends to edit the message
    if (canMutate) prefetchRichTextEditor()

    const slices = segmentGroupsFor(message, record)
    const scope = target && row.kind === 'group'
      ? { segmentIndex: row.segmentIndex, groupIndex: row.groupIndex }
      : null

    const context = row.kind === 'work'
      ? withWholeMessage(
        resolveWorkDeletion(row, store),
        createWholeMessageSelection(message.id, record),
      )
      : resolveDeletionTarget({
        message,
        row,
        record,
        slices,
        scope,
        tile: nextTarget?.attachment,
      })
    const highlight = range ? { range } : context.highlight

    setSelection({
      editSelection: captureMessageEditSelection(message.id, x, y),
      scope,
      target: nextTarget,
      context,
      highlight,
      selectedText: terminalSelection || range?.toString() || getSelectedText(),
      quote: range && record
        ? captureQuoteSelection(message.id, record.selectedVersion, range)
        : undefined,
      reword: canMutate && !editingMessageId && !isHiddenMessage(record)
        ? captureRewordSelection({ messageId: message.id, record, slices, range })
        : undefined,
    })
    syncMenuHighlight(highlight)
  }

  if (isEditingThisMessage) return children

  return (
    <ContextMenu onOpen={handleOpen} onOpenChange={handleOpenChange}>
      <ContextMenu.Trigger
        className={row.kind === 'context-reset'
          ? undefined
          : MESSAGE_MENU_TRIGGER_CLASS}
        onMouseDown={preserveSelection}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Content>
        {selection && (
          <MessageMenuActions
            message={message}
            record={record}
            canMutate={canMutate}
            selection={selection}
            previewHighlight={previewHighlight}
            onReword={setReword}
          />
        )}
      </ContextMenu.Content>
      {reword && (
        <Suspense fallback={null}>
          <RewordPopover target={reword} onClose={() => setReword(undefined)} />
        </Suspense>
      )}
    </ContextMenu>
  )
}

type MessageMenuActionsProps =
  & Pick<MessageContextMenuProps, 'message' | 'record' | 'canMutate'>
  & {
    selection: MenuSelection
    previewHighlight: ReturnType<typeof useMenuHighlight>['preview']
    onReword: (selection: RewordSelection) => void
  }

/** Resolve actions and subscribe to their data only while the menu is open. */
function MessageMenuActions({
  message,
  record,
  canMutate,
  selection,
  previewHighlight,
  onReword,
}: MessageMenuActionsProps) {
  const editCtx = useMessageEdit()
  const editingMessageId = editCtx?.editingMessageId
  const retryMessage = useRetryMessage()
  const setConfirm = useConfirmDeletion()
  const slices = segmentGroupsFor(message, record)
  const { scope, reword } = selection
  const reply = useReplyAction(message, record, scope, selection.quote)

  const menu = useMemo(
    () => getMessageContextMenuState(message, slices, record, scope, canMutate),
    [message, slices, record, scope, canMutate],
  )
  const textTargets = useMemo(
    () => (menu.multiGroup ? textBlockHighlight(message.id, slices) : null),
    [menu.multiGroup, message.id, slices],
  )
  const selectionHighlight = 'range' in selection.highlight
    ? selection.context.highlight
    : null
  const messageTextPreview = textTargets ?? selectionHighlight
  const wholeMessageHighlight = useMemo(
    () =>
      selection.context.wholeMessage?.highlight
        ?? { messageIds: new Set([message.id]) },
    [message.id, selection],
  )

  const messageTarget = selection.target
  const hasTargetActions = messageTarget?.source || messageTarget?.link
  const targetPreview = useMemo<HighlightSelection | null>(() => {
    if (messageTarget?.anchor) return { link: messageTarget.anchor }
    if (messageTarget?.attachment) {
      return { attachment: messageTarget.attachment }
    }
    return null
  }, [messageTarget])

  const previewTarget = usePreview(previewHighlight, targetPreview)
  const previewBlock = usePreview(previewHighlight, selectionHighlight)
  const previewMessageText = usePreview(previewHighlight, messageTextPreview)
  const previewWholeMessage = usePreview(previewHighlight, wholeMessageHighlight)

  const hasEdit = Boolean(menu.edit.block || menu.edit.messageText)
  const messageCopyText = selection.selectedText ?? menu.copy.messageText
  const hasCopy = menu.copy.blockText !== undefined || Boolean(messageCopyText)
  const deletion = canMutate && selection.context.deletion
  const wholeMessage = selection.context.wholeMessage?.deletion
  const hasAiActions = Boolean(menu.retry || reword)
  const hasManualActions = Boolean(hasEdit || hasCopy || deletion)
  const hasMessageActions = Boolean(reply || hasAiActions || hasManualActions)

  function startEditBlock() {
    const block = menu.edit.block
    if (!block) return
    editCtx?.startEditing(message.id, block.text, {
      address: block.address,
      ...messageEditSelectionOptions(selection.editSelection, 'block'),
    })
  }

  function startEditMessage() {
    const { messageText } = menu.edit
    if (!messageText) return
    editCtx?.startEditing(message.id, messageText, {
      ...messageEditSelectionOptions(selection.editSelection, 'message'),
    })
  }

  return (
    <>
      {hasTargetActions && messageTarget && (
        <>
          <TargetActions
            target={messageTarget}
            onPreviewTarget={previewTarget}
          />
          {hasMessageActions && <ContextMenu.Separator />}
        </>
      )}
      {reply && (
        <>
          <ContextMenu.Item
            onSelect={reply}
            disabled={Boolean(editingMessageId)}
          >
            <ReplyIcon />
            {selection.quote ? 'Quote' : 'Reply'}
          </ContextMenu.Item>
          {(hasAiActions || hasManualActions) && <ContextMenu.Separator />}
        </>
      )}
      {hasAiActions && (
        <>
          {menu.retry && (
            <ContextMenu.Item
              onPreviewChange={previewWholeMessage}
              onSelect={() => retryMessage(message.id)}
            >
              <ArrowReloadHorizontalIcon />
              Retry Message
            </ContextMenu.Item>
          )}
          {reword && (
            <ContextMenu.Item onSelect={() => onReword(reword)}>
              <SparklesIcon />
              Reword Selection
            </ContextMenu.Item>
          )}
          {hasManualActions && <ContextMenu.Separator />}
        </>
      )}
      <EditMenu
        edit={menu.edit}
        onEditBlock={startEditBlock}
        onEditMessage={startEditMessage}
        onPreviewBlock={previewBlock}
        onPreviewMessage={previewMessageText}
      />
      <CopyMenu
        blockText={menu.copy.blockText}
        messageText={messageCopyText}
        hasSelection={selection.selectedText !== undefined}
        onPreviewBlock={previewBlock}
        onPreviewMessage={previewMessageText}
      />
      {deletion && (
        <DeleteMenu
          deletion={deletion}
          wholeMessage={wholeMessage}
          onDelete={setConfirm}
          onPreviewSelection={previewBlock}
          onPreviewMessage={previewWholeMessage}
        />
      )}
    </>
  )
}

function usePreview(
  preview: MessageMenuActionsProps['previewHighlight'],
  target: HighlightSelection | null,
) {
  const change = useCallback(
    (active: boolean, source?: unknown) => preview(target, active, source),
    [preview, target],
  )
  return target ? change : undefined
}
