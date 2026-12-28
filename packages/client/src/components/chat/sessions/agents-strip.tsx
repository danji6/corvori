import { prefetchAgentSettingsDialog } from '@/components/chat/entities/agent/agent-settings'
import { Button, ContextMenu, QuickTooltip } from '@/components/ui'
import { PencilIcon, ReplyIcon, Unlink2Icon } from '@/components/ui/icons'
import { useAccountId } from '@/hooks/account-scope'
import { useActiveSession, useLinkedAgents, useOpenAgentEditor } from '@/hooks/chat'
import { useActivateAgent, useContinueAgent, useUnlinkAgent } from '@/hooks/chat/participants'
import { setEditingAgentId } from '@/lib/chat/agent-editor-store'
import { cn } from '@/lib/utils'

import { SessionAvatar } from './session-avatar'

export function AgentsStrip({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  const userId = useAccountId()
  const session = useActiveSession()
  const linked = useLinkedAgents()
  const activate = useActivateAgent()
  const continueAgent = useContinueAgent()
  const unlink = useUnlinkAgent()
  const openAgentEditor = useOpenAgentEditor()

  return (
    <div className={cn('isolate flex flex-col', className)} {...props}>
      {linked.map((agent, index) => {
        const active = session?.activeAgentId === agent._id
        return (
          <ContextMenu key={agent._id}>
            <ContextMenu.Trigger>
              <QuickTooltip text={agent.name} side='left' longPress={false}>
                <Button
                  variant='plain'
                  size={null}
                  aria-label={`${active ? 'Deactivate' : 'Activate'} ${agent.name}`}
                  className={cn(
                    'group relative size-11 rounded-full transition-transform duration-150 hover:z-20 focus-visible:z-20',
                    index > 0 && '-mt-2.5',
                    active && 'z-10',
                  )}
                  onClick={() => void activate(agent._id)}
                >
                  <SessionAvatar
                    avatarId={agent.avatarId}
                    className={cn(
                      'bg-m3-surface-container ring-background size-11 border-2 border-transparent ring-2 *:transition-opacity *:duration-150',
                      active
                        ? 'border-ring/80 shadow-md'
                        : 'shadow-sm *:opacity-60 group-hover:*:opacity-100 group-focus-visible:*:opacity-85',
                    )}
                  />
                </Button>
              </QuickTooltip>
            </ContextMenu.Trigger>
            <ContextMenu.Content>
              <ContextMenu.Item onSelect={() => void continueAgent(agent._id)}>
                <ReplyIcon />
                Continue
              </ContextMenu.Item>
              <ContextMenu.Item
                onPreviewChange={(active) => {
                  if (active) prefetchAgentSettingsDialog()
                }}
                onSelect={() => {
                  setEditingAgentId(userId, agent._id)
                  openAgentEditor()
                }}
              >
                <PencilIcon />
                Edit
              </ContextMenu.Item>
              <ContextMenu.Item onSelect={() => void unlink(agent._id)}>
                <Unlink2Icon />
                Unlink
              </ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu>
        )
      })}
    </div>
  )
}
