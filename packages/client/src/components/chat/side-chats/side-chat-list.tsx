import { ConfirmDialog, RippleButton, TooltipButton } from '@/components/ui'
import { ExternalLinkIcon, MessagesSquareIcon, TrashIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { SideChatListItem } from '@cv/convex/model/session/sideChats'
import { useState } from 'react'

import { useSideChats } from './side-chat-context'

type SideChatListProps = {
  items: SideChatListItem[]
  compact?: boolean
  emptyMessage?: string
}

function sideChatLabel(chat: SideChatListItem) {
  return chat.title || chat.firstMessagePreview || 'Side chat'
}

export function SideChatList({
  items,
  compact = false,
  emptyMessage,
}: SideChatListProps) {
  const { openSideChat, promoteSideChat, deleteSideChat } = useSideChats()
  const [confirmDelete, setConfirmDelete] = useState<SideChatListItem | null>(null)

  if (items.length === 0) {
    if (!emptyMessage) return null
    return <p className='text-muted-foreground px-3 py-2 text-xs'>{emptyMessage}</p>
  }

  return (
    <>
      <div
        data-slot='side-chat-list'
        className={cn('flex flex-col', compact ? 'gap-0.5' : 'gap-1')}
      >
        {items.map((chat) => {
          const label = sideChatLabel(chat)
          const preview = chat.lastMessagePreview && chat.lastMessagePreview !== label
            ? chat.lastMessagePreview
            : undefined

          return (
            <div
              key={chat._id}
              className='group hover:bg-m3-surface-container-high flex items-center gap-1 rounded-xl pr-1 transition-colors'
            >
              <RippleButton
                variant='plain'
                size={null}
                onClick={() => openSideChat(chat._id)}
                className={cn(
                  'h-auto min-w-0 flex-1 items-center justify-start gap-2.5 rounded-xl text-left font-normal',
                  compact ? 'px-2.5 py-2' : 'px-3 py-2.5',
                )}
              >
                <span className='bg-m3-surface-container-high text-primary relative flex size-7 shrink-0 items-center justify-center rounded-lg'>
                  <MessagesSquareIcon className='size-4' />
                  {chat.isStreaming && (
                    <span className='bg-primary ring-m3-surface-container-low absolute -top-0.5 -right-0.5 size-2 animate-pulse rounded-full ring-2' />
                  )}
                </span>
                <span className='flex min-w-0 flex-1 flex-col'>
                  <span className='text-foreground truncate text-sm font-medium'>
                    {label}
                  </span>
                  {preview && (
                    <span className='text-muted-foreground truncate text-xs'>
                      {preview}
                    </span>
                  )}
                </span>
              </RippleButton>
              <div className='flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 md:opacity-0'>
                <TooltipButton
                  variant='stealth'
                  size='icon-sm'
                  tooltip='Promote to full session'
                  aria-label={`Promote ${label} to full session`}
                  onClick={() => void promoteSideChat(chat._id as Id<'sessions'>)}
                  className='text-muted-foreground hover:text-foreground size-7'
                >
                  <ExternalLinkIcon className='size-3.5' />
                </TooltipButton>
                <TooltipButton
                  variant='stealth'
                  size='icon-sm'
                  tooltip='Delete side chat'
                  aria-label={`Delete ${label}`}
                  onClick={() => setConfirmDelete(chat)}
                  className='text-muted-foreground hover:text-destructive size-7'
                >
                  <TrashIcon className='size-3.5' />
                </TooltipButton>
              </div>
            </div>
          )
        })}
      </div>
      <ConfirmDialog
        open={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null)
        }}
        title='Delete side chat?'
        description='This permanently deletes this side chat and its messages. Your main session will not be affected.'
        confirmText='Delete'
        variant='destructive'
        onConfirm={() => {
          if (!confirmDelete) return
          const targetId = confirmDelete._id as Id<'sessions'>
          setConfirmDelete(null)
          void deleteSideChat(targetId)
        }}
      />
    </>
  )
}
