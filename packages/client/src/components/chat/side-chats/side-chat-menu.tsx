import { ContextMenu } from '@/components/ui/context-menu'
import { ExternalLinkIcon, PencilIcon, TrashIcon } from '@/components/ui/icons'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ReactNode } from 'react'

import { useSideChats } from './side-chat-context'

type SideChatMenuProps = {
  sessionId: Id<'sessions'>
  children: ReactNode
}

export function SideChatMenu({ sessionId, children }: SideChatMenuProps) {
  const { promoteSideChat, openSideChatDialog } = useSideChats()

  return (
    <ContextMenu>
      <ContextMenu.Trigger>{children}</ContextMenu.Trigger>
      <ContextMenu.Content>
        <ContextMenu.Item
          onSelect={() => openSideChatDialog({ kind: 'rename', sessionId })}
        >
          <PencilIcon />
          Rename…
        </ContextMenu.Item>
        <ContextMenu.Item onSelect={() => void promoteSideChat(sessionId)}>
          <ExternalLinkIcon />
          Promote to full session
        </ContextMenu.Item>
        <ContextMenu.Separator />
        <ContextMenu.Item
          variant='destructive'
          onSelect={() => openSideChatDialog({ kind: 'delete', sessionId })}
        >
          <TrashIcon />
          Delete side chat
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu>
  )
}
