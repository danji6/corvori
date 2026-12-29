import { Combobox, RippleButton } from '@/components/ui'
import { CornerDownRightIcon } from '@/components/ui/icons'
import { useChatMessage, useLinkedAgents } from '@/hooks/chat'
import { useYieldRequest } from '@/hooks/chat/yield'
import { useCountdown } from '@/hooks/countdown'
import type { SourceMessagePart } from '@/lib/chat/combine'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { YieldToolInput, YieldToolOutput } from '@cv/core/types'
import type { MentionYieldPart } from '@cv/core/utils/yield'
import { useMemo, useState } from 'react'

import { AgentCombobox, type AgentItem } from '../../sessions/agent-combobox'
import type { ToolRendererProps } from './tool-part-block'
import { ToolShell } from './tool-shell'

/** Renders a hand-off request with its confirmation, or how it was settled. */
export function YieldBlock(props: ToolRendererProps) {
  const { part } = props
  const messageId = (part as SourceMessagePart).sourceMessageId ?? props.messageId
  const { request, actions } = useYieldRequest(part.toolCallId)

  if (request && actions && part.state === 'input-available') {
    return (
      <YieldConfirmation
        messageId={messageId}
        requestedName={(part.input as YieldToolInput | undefined)?.name}
        targetAgentId={request.targetAgentId}
        fireAt={request.fireAt}
        actions={actions}
      />
    )
  }

  const output = part.state === 'output-available'
    ? (part.output as YieldToolOutput | undefined)
    : undefined

  return (
    <ToolShell
      data-slot='yield-block'
      {...props}
      label={
        <span className='font-medium'>
          {settledLabel(output)}
        </span>
      }
    >
      {output?.accepted === false && (
        <p className='text-muted-foreground text-xs'>{output.reason}</p>
      )}
    </ToolShell>
  )
}

/** Renders an agent `@mention` hand-off confirmation or its settled status. */
export function MentionYieldBlock({
  part,
  messageId,
}: {
  part: MentionYieldPart
  messageId: string
}) {
  const { request, actions } = useYieldRequest(part.yieldId)

  if (request && actions && part.state === 'pending') {
    return (
      <div className='mt-2'>
        <YieldConfirmation
          messageId={messageId}
          requestedName={part.targetName}
          targetAgentId={request.targetAgentId}
          fireAt={request.fireAt}
          actions={actions}
        />
      </div>
    )
  }

  const label = part.state === 'accepted'
    ? `Handed the turn to ${part.agent ?? part.targetName}`
    : part.state === 'declined'
    ? 'Hand-off cancelled'
    : `Handing the turn to ${part.targetName}`

  return (
    <div
      data-slot='mention-yield-block'
      className='text-muted-foreground mt-2 flex flex-col gap-0.5 text-xs'
    >
      <span className='inline-flex items-center gap-1.5 font-medium'>
        <CornerDownRightIcon className='size-3.5 shrink-0' aria-hidden='true' />
        {label}
      </span>
      {part.state === 'declined' && part.reason && (
        <p className='text-muted-foreground/80 pl-5'>{part.reason}</p>
      )}
    </div>
  )
}

function settledLabel(output: YieldToolOutput | undefined) {
  if (!output) return 'Hand off turn'
  return output.accepted
    ? `Handed the turn to ${output.agent}`
    : 'Hand-off cancelled'
}

function handoffStatus(remaining: number | undefined) {
  if (remaining === undefined) return 'Waiting for confirmation'
  if (remaining === 0) return 'Proceeding automatically…'
  return `Proceeding automatically in ${Math.ceil(remaining / 1000)}s`
}

type YieldConfirmationProps = {
  messageId: string
  requestedName?: string
  targetAgentId: Id<'agents'>
  /** Unset once someone stopped the countdown. */
  fireAt?: number
  actions: NonNullable<ReturnType<typeof useYieldRequest>['actions']>
}

/** The one-off confirmation any member can confirm, change, or cancel. */
function YieldConfirmation({
  messageId,
  requestedName,
  targetAgentId,
  fireAt,
  actions,
}: YieldConfirmationProps) {
  const { agentId, messageMeta } = useChatMessage(messageId)
  const linked = useLinkedAgents()
  const remaining = useCountdown(fireAt)
  const [pickerOpen, setPickerOpen] = useState(false)

  const candidates = useMemo<AgentItem[]>(
    () =>
      linked
        .filter((agent) => agent._id !== agentId)
        .map(({ _id, name, avatarId }) => ({ id: _id, name, avatarId })),
    [linked, agentId],
  )
  const target = candidates.find((agent) => agent.id === targetAgentId)
  const requester = messageMeta?.senderName ?? 'The agent'

  const openPicker = (open: boolean) => {
    setPickerOpen(open)
    if (open && fireAt) void actions.pause()
  }

  return (
    <div
      data-slot='yield-block'
      className='flex flex-col flex-wrap gap-3 text-sm'
    >
      <div className='flex flex-col gap-2'>
        <span className='flex min-w-0 flex-wrap'>
          {requester} is requesting {target?.name ?? requestedName} to respond next…
        </span>
        <span className='text-muted-foreground text-xs'>
          {handoffStatus(fireAt === undefined ? undefined : remaining)}
        </span>
      </div>
      <div className='flex flex-wrap items-center gap-2'>
        <RippleButton size='sm' onClick={() => void actions.accept()}>
          Confirm
        </RippleButton>
        <AgentCombobox
          agents={candidates}
          open={pickerOpen}
          onOpenChange={openPicker}
          onValueChange={(next) => void actions.accept(next as Id<'agents'>)}
          emptyLabel='No other agents in this session.'
          trigger={
            <Combobox.Trigger variant='input' size='sm' className='w-fit'>
              Change
            </Combobox.Trigger>
          }
        />
        <RippleButton
          variant='stealth'
          size='sm'
          onClick={() => void actions.cancel()}
        >
          Cancel
        </RippleButton>
      </div>
    </div>
  )
}
