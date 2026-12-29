import { ChevronDownIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { useActiveModelSettings } from '@/hooks/chat/model-settings'
import { useAgentPicker } from '@/hooks/chat/participants'
import { useActiveSession, useActiveSessionId } from '@/hooks/chat/session'
import { cn } from '@/lib/utils'
import { useRef } from 'react'

import { type AgentItem, AgentItemLabel } from './agent-combobox'
import { AgentModelPicker } from './agent-model-picker'

type ChatAgentPickerProps = {
  className?: string
  fallbackAgent?: AgentItem
}

export function ChatAgentPicker({ className, fallbackAgent }: ChatAgentPickerProps) {
  const agentPicker = useAgentPicker()
  const activeSessionId = useActiveSessionId()
  const session = useActiveSession()
  const modelSettings = useActiveModelSettings()
  const triggerRef = useRef<HTMLButtonElement>(null)

  const { selectedId, options, linkedIds, loading: agentsLoading } = agentPicker
  const selectedAgent = options.find((option) => option.id === selectedId)
    ?? (fallbackAgent?.id === selectedId ? fallbackAgent : undefined)

  return (
    <AgentModelPicker
      agent={{
        options,
        linkedIds,
        selectedId,
        selectedAgent,
        inSession: agentPicker.inSession,
        loading: agentsLoading,
        allowDeselect: true,
        onSelect: agentPicker.select,
      }}
      modelSettings={modelSettings}
      sessionId={session?._id}
      resetKey={activeSessionId}
      triggerRef={triggerRef}
      trigger={
        <RippleButton
          aria-label='Select agent'
          className={cn('text-muted-foreground min-w-0 shrink justify-start', className)}
          ref={triggerRef}
          variant='stealth'
        >
          <AgentItemLabel agent={selectedAgent} />
          <ChevronDownIcon />
        </RippleButton>
      }
    />
  )
}
