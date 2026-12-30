import { ConfirmDialog, TooltipButton } from '@/components/ui'
import { ExternalLinkIcon, MessagesSquareIcon, TrashIcon } from '@/components/ui/icons'
import { SessionScopeProvider, useActiveAgentQuery, useActiveSession } from '@/hooks/chat'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useMemo, useState } from 'react'

import { ChatSession } from '../chat-session'
import type { AgentItem } from '../sessions/agent-combobox'
import { useSideChats } from './side-chat-context'

export function SideChatPane({ sessionId }: { sessionId: Id<'sessions'> }) {
  return (
    <SessionScopeProvider sessionId={sessionId}>
      <SideChatPaneContent sessionId={sessionId} />
    </SessionScopeProvider>
  )
}

function SideChatPaneContent({ sessionId }: { sessionId: Id<'sessions'> }) {
  const session = useActiveSession()
  const activeAgent = useActiveAgentQuery()
  const { sideChats, promoteSideChat, deleteSideChat } = useSideChats()
  const [confirmDelete, setConfirmDelete] = useState(false)

  const sideChatItem = useMemo(
    () => sideChats.find((item) => item._id === sessionId),
    [sideChats, sessionId],
  )
  const afterPosition = session?.sideChat?.branchPosition
    ?? sideChatItem?.branchPosition
  const transcriptReady = Boolean(session || sideChatItem)

  const activeAgentDisplay = useMemo<AgentItem | undefined>(
    () =>
      activeAgent
        ? {
          id: activeAgent._id,
          name: activeAgent.name,
          avatarId: activeAgent.avatarId,
        }
        : undefined,
    [activeAgent],
  )

  const title = session?.title || session?.firstMessagePreview || 'Side chat'

  return (
    <div
      data-slot='side-chat-pane'
      className='flex min-h-0 flex-1 flex-col overflow-hidden'
    >
      <header className='border-border/60 flex h-10 shrink-0 items-center gap-2 border-b px-3'>
        <MessagesSquareIcon className='text-muted-foreground size-3.5 shrink-0' />
        <span className='min-w-0 flex-1 truncate text-xs font-medium' title={title}>
          {title}
        </span>
        <div className='flex shrink-0 items-center gap-0.5'>
          <TooltipButton
            variant='stealth'
            size='icon-sm'
            tooltip='Promote to full session'
            aria-label='Promote to full session'
            onClick={() => void promoteSideChat(sessionId)}
            className='text-muted-foreground hover:text-foreground size-7'
          >
            <ExternalLinkIcon className='size-3.5' />
          </TooltipButton>
          <TooltipButton
            variant='stealth'
            size='icon-sm'
            tooltip='Delete side chat'
            aria-label='Delete side chat'
            onClick={() => setConfirmDelete(true)}
            className='text-muted-foreground hover:text-destructive size-7'
          >
            <TrashIcon className='size-3.5' />
          </TooltipButton>
        </div>
      </header>
      <ChatSession
        key={sessionId}
        sessionId={sessionId}
        surface='side'
        afterPosition={afterPosition}
        transcriptReady={transcriptReady}
        pendingMessage={null}
        onPendingStarted={() => {}}
        activeAgentName={activeAgent?.name}
        activeAgentDisplay={activeAgentDisplay}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title='Delete side chat?'
        description='This permanently deletes this side chat and its messages. Your main session will not be affected.'
        confirmText='Delete'
        variant='destructive'
        onConfirm={() => {
          setConfirmDelete(false)
          void deleteSideChat(sessionId)
        }}
      />
    </div>
  )
}
