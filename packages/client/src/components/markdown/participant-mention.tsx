import { SessionAvatar } from '@/components/chat/sessions/session-avatar'
import { Popover } from '@/components/ui'
import { BotIcon, CornerDownRightIcon, UserIcon } from '@/components/ui/icons'
import { useSessionParticipants } from '@/hooks/chat/participants'
import type { ParticipantMentionKind } from '@cv/core/mentions/participants'

export type MarkdownParticipantMentionProps = {
  kind?: string
  participantid?: string
  name?: string
  triggersturn?: string
  children?: React.ReactNode
}

/** Renders an inline `@mention` pseudo-button with a participant popover. */
export function MarkdownParticipantMention({
  kind,
  participantid,
  name,
  triggersturn,
  children,
}: MarkdownParticipantMentionProps) {
  const participants = useSessionParticipants()
  const resolvedKind: ParticipantMentionKind = kind === 'agent' ? 'agent' : 'user'
  const live = participantid
    ? participants.find(
      (entry) => entry.id === participantid && entry.kind === resolvedKind,
    )
    : undefined

  const displayName = live?.name ?? name ?? ''
  const willRespondNext = triggersturn === 'true'
  const roleLabel = resolvedKind === 'agent' ? 'Agent' : 'Member'

  return (
    <Popover>
      <Popover.Trigger
        render={
          <button
            type='button'
            data-slot='participant-mention'
            data-kind={resolvedKind}
            data-triggers-turn={willRespondNext ? 'true' : undefined}
            title={willRespondNext ? 'Will respond next' : displayName || undefined}
            className='mention participant-mention bg-m3-primary/10 text-m3-primary hover:bg-m3-primary/20 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md px-1 py-px align-baseline font-medium decoration-1 underline-offset-2 transition-colors'
          >
            {children}
            {willRespondNext && (
              <CornerDownRightIcon
                aria-hidden='true'
                className='size-3.5 shrink-0 opacity-80'
              />
            )}
          </button>
        }
      />
      <Popover.Content
        side='top'
        align='start'
        className='w-auto min-w-44 p-2.5'
      >
        <div className='flex items-center gap-2.5'>
          <SessionAvatar
            avatarId={live?.avatarId}
            size='md'
            noHover
            fallbackIcon={resolvedKind === 'agent' ? <BotIcon /> : <UserIcon />}
          />
          <div className='min-w-0'>
            <div className='truncate text-sm font-medium'>
              {displayName || roleLabel}
            </div>
            <div className='text-muted-foreground text-xs'>{roleLabel}</div>
          </div>
        </div>
      </Popover.Content>
    </Popover>
  )
}
