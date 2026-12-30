import { DropdownMenu, TooltipButton } from '@/components/ui'
import { CopyButton } from '@/components/ui/copy-button'
import { ArrowReloadHorizontalIcon, GitBranchIcon, MessagesSquareIcon } from '@/components/ui/icons'
import { useMessageStore, useRetryMessage } from '@/hooks/chat'
import { extractTextFromMessage } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { cn } from '@/lib/utils'
import type { UIMessage } from 'ai'
import { useSyncExternalStore } from 'react'

import { useBranchActions } from './branch-confirmation'
import { useMessage } from './message-context'

const ACTION_BUTTON_CLASS =
  'text-muted-foreground/80 hover:text-foreground size-6 cursor-pointer [&_svg]:size-3.5!'

export type MessageFooterActionsProps = {
  message: UIMessage
  senderGroupId?: string
  className?: string
}

/** Collects copyable text for a standalone message or its sender group. */
function copyableFooterText(
  message: UIMessage,
  senderGroupId: string | undefined,
  rows: readonly MessageRow[],
  getMessage: (id: string) => UIMessage | null,
  fallbackText?: string,
) {
  if (!senderGroupId) return fallbackText ?? extractTextFromMessage(message)

  const seen = new Set<string>()
  const parts: string[] = []
  for (const row of rows) {
    if (row.kind === 'hidden' || row.kind === 'note-group') continue
    if (row.senderGroupId !== senderGroupId && row.messageId !== senderGroupId) {
      continue
    }
    if (seen.has(row.messageId)) continue
    seen.add(row.messageId)
    const entry = row.messageId === message.id
      ? message
      : getMessage(row.messageId)
    const text = entry ? extractTextFromMessage(entry) : ''
    if (text) parts.push(text)
  }
  return parts.join('\n\n')
}

/** Resolves the last visible message in a sender group for branch cutoffs. */
function branchTargetMessageId(
  message: UIMessage,
  senderGroupId: string | undefined,
  rows: readonly MessageRow[],
) {
  if (!senderGroupId) return message.id

  let targetId = message.id
  for (const row of rows) {
    if (
      row.kind === 'hidden'
      || row.kind === 'note-group'
      || row.kind === 'footer'
    ) continue
    if (row.senderGroupId !== senderGroupId && row.messageId !== senderGroupId) {
      continue
    }
    targetId = row.messageId
  }
  return targetId
}

/** Renders icon-only quick actions in a message footer. */
export function MessageFooterActions({
  message,
  senderGroupId,
  className,
}: MessageFooterActionsProps) {
  const messageCtx = useMessage()
  const store = useMessageStore()
  const rows = useSyncExternalStore(store.subscribe, store.getRows)
  const retryMessage = useRetryMessage()
  const branchActions = useBranchActions()

  const copyText = copyableFooterText(
    message,
    senderGroupId,
    rows,
    store.getMessage,
    messageCtx?.content,
  )
  const canRetry = Boolean(messageCtx?.canMutate && message.role === 'assistant')
  const canBranch = Boolean(messageCtx?.canBranch)
  const branchMessageId = branchTargetMessageId(message, senderGroupId, rows)

  return (
    <div
      data-slot='message-footer-actions'
      className={cn('-mr-1.25 flex shrink-0 items-center gap-0.5', className)}
    >
      {copyText && (
        <CopyButton
          value={copyText}
          variant='stealth'
          tooltip='Copy message'
          aria-label='Copy message'
          className={ACTION_BUTTON_CLASS}
        />
      )}
      {canRetry && (
        <TooltipButton
          variant='stealth'
          tooltip='Retry message'
          className={ACTION_BUTTON_CLASS}
          onClick={() => retryMessage(message.id)}
        >
          <ArrowReloadHorizontalIcon />
        </TooltipButton>
      )}
      {canBranch && branchActions && (
        branchActions.branchAsSideChat
          ? (
            <DropdownMenu>
              <DropdownMenu.Trigger
                render={
                  <TooltipButton
                    variant='stealth'
                    tooltip='Branch'
                    className={ACTION_BUTTON_CLASS}
                  >
                    <GitBranchIcon />
                  </TooltipButton>
                }
              />
              <DropdownMenu.Content align='end' side='top' className='min-w-44'>
                <DropdownMenu.Item
                  onClick={() => branchActions.branchAsSideChat?.(branchMessageId)}
                >
                  <MessagesSquareIcon />
                  As side chat
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onClick={() => branchActions.branchAsSession(branchMessageId)}
                >
                  <GitBranchIcon />
                  As new session
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu>
          )
          : (
            <TooltipButton
              variant='stealth'
              tooltip='Branch session'
              className={ACTION_BUTTON_CLASS}
              onClick={() => branchActions.branchAsSession(branchMessageId)}
            >
              <GitBranchIcon />
            </TooltipButton>
          )
      )}
    </div>
  )
}
