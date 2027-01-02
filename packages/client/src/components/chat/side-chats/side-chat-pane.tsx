import { SessionScopeProvider, useActiveAgentQuery, useActiveSession } from '@/hooks/chat'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useMemo } from 'react'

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
  const { sideChats } = useSideChats()

  const sideChatItem = useMemo(
    () => sideChats.find((item) => item._id === sessionId),
    [sideChats, sessionId],
  )
  const branchPosition = session?.sideChat?.branchPosition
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

  return (
    <div
      data-slot='side-chat-pane'
      className='bg-background flex min-h-0 flex-1 flex-col overflow-hidden'
    >
      <ChatSession
        key={sessionId}
        sessionId={sessionId}
        surface='side'
        branchPosition={branchPosition}
        transcriptReady={transcriptReady}
        pendingMessage={null}
        onPendingStarted={() => {}}
        activeAgentName={activeAgent?.name}
        activeAgentDisplay={activeAgentDisplay}
      />
    </div>
  )
}
