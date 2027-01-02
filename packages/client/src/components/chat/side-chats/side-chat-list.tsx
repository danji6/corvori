import { MessagesSquareIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { cn } from '@/lib/utils'
import type { SideChatListItem } from '@cv/convex/model/session/sideChats'

import { sideChatLabel, useSideChats } from './side-chat-context'
import { SideChatMenu } from './side-chat-menu'

type SideChatListProps = {
  items: SideChatListItem[]
  compact?: boolean
  emptyMessage?: string
}

export function SideChatList({
  items,
  compact = false,
  emptyMessage,
}: SideChatListProps) {
  if (items.length === 0) {
    if (!emptyMessage) return null
    return <p className='text-muted-foreground px-3 py-2 text-xs'>{emptyMessage}</p>
  }

  return (
    <div
      data-slot='side-chat-list'
      className={cn('flex flex-col', compact ? 'gap-0.5' : 'gap-1')}
    >
      {items.map(chat => <SideChatRow key={chat._id} chat={chat} compact={compact} />)}
    </div>
  )
}

type SideChatRowProps = {
  chat: SideChatListItem
  compact: boolean
}

function SideChatRow({ chat, compact }: SideChatRowProps) {
  const { openSideChat } = useSideChats()
  const label = sideChatLabel(chat)
  const preview = chat.lastMessagePreview

  return (
    <SideChatMenu sessionId={chat._id}>
      <RippleButton
        variant='stealth'
        size={null}
        onClick={() => openSideChat(chat._id)}
        className={cn(
          'h-auto w-full min-w-0 justify-start gap-2.5 rounded-xl text-left font-normal select-none',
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
          {preview && preview !== label && (
            <span className='text-muted-foreground truncate text-xs'>
              {preview}
            </span>
          )}
        </span>
      </RippleButton>
    </SideChatMenu>
  )
}
