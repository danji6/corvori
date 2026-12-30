import { MessagesSquareIcon, PanelRightIcon } from '@/components/ui/icons'
import type { SideChatMessagePart } from '@/lib/chat/parts'
import { sessionPath } from '@/lib/chat/paths'
import { useLocation } from 'wouter'

import { SmoothText } from '../messages/smooth-text'
import { useOptionalSideChats } from './side-chat-context'

const fontStyle = {
  fontFamily: 'var(--chat-font-family)',
  fontSize: 'var(--chat-font-size)',
}

export function SideChatMessageBlock({ part }: { part: SideChatMessagePart }) {
  const [, navigate] = useLocation()
  const sideChats = useOptionalSideChats()
  const liveSideChat = sideChats?.sideChats.find((item) => item._id === part.sessionId)
  const label = liveSideChat?.title || part.title || 'Side chat'

  function handleOpen() {
    if (liveSideChat && sideChats) {
      sideChats.openSideChat(part.sessionId)
      return
    }
    navigate(sessionPath(part.sessionId))
  }

  return (
    <div
      data-slot='side-chat-message-block'
      className='flex w-full min-w-0 flex-col gap-1.5'
    >
      <button
        type='button'
        onClick={handleOpen}
        title={`Open ${label}`}
        className='bg-m3-surface-container-high/80 hover:bg-m3-surface-container-highest text-muted-foreground hover:text-foreground inline-flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors'
      >
        <MessagesSquareIcon className='size-3 shrink-0' />
        <span className='truncate'>From side chat · {label}</span>
        <PanelRightIcon className='size-3 shrink-0 opacity-75' />
      </button>
      <div
        className='min-w-0 select-text'
        style={fontStyle}
      >
        <SmoothText part={{ type: 'text', text: part.text, state: 'done' }} />
      </div>
    </div>
  )
}
