import { RippleButton, Sidebar } from '@/components/ui'
import { PlusIcon } from '@/components/ui/icons'
import { useActiveSession, useIsSessionOwner } from '@/hooks/chat'

import { useOptionalSideChats } from '../side-chats/side-chat-context'
import { SideChatList } from '../side-chats/side-chat-list'
import { ImportedAuthors } from './imported-authors'
import { SessionAgentList } from './session-agent-list'
import { SessionConfig } from './session-config'
import { SessionMemberList } from './session-member-list'
import { SessionPermissionsSection } from './session-permissions-section'
import { SessionPlanSection } from './session-plan-section'

export function SessionPanel() {
  const session = useActiveSession()
  const isOwner = useIsSessionOwner()
  const sideChats = useOptionalSideChats()

  if (!session) {
    return (
      <p className='text-muted-foreground mt-4 px-4 text-center text-sm'>
        Open a session to manage it.
      </p>
    )
  }

  return (
    <>
      <Sidebar.Section label='Agents'>
        <SessionAgentList />
      </Sidebar.Section>
      <Sidebar.Section label='Members'>
        <SessionMemberList />
      </Sidebar.Section>
      {isOwner && !session.parent && sideChats && (
        <Sidebar.Section label='Side chats'>
          <div className='flex flex-col gap-1.5 px-2 pt-1 pb-2'>
            <RippleButton
              type='button'
              variant='input'
              size='sm'
              disabled={sideChats.isCreating}
              onClick={() => void sideChats.startSideChat()}
              className='w-full justify-start'
            >
              <PlusIcon className='size-4' />
              {sideChats.isCreating ? 'Opening side chat…' : 'New side chat'}
            </RippleButton>
            <SideChatList
              items={sideChats.sideChats}
              compact
              emptyMessage='No side chats yet. Use /btw or branch a message to start one.'
            />
          </div>
        </Sidebar.Section>
      )}
      <ImportedAuthors sessionId={session._id} canEdit={isOwner} />
      <SessionPlanSection />
      <SessionPermissionsSection key={session._id} sessionId={session._id} />
      {isOwner && <SessionConfig />}
    </>
  )
}
