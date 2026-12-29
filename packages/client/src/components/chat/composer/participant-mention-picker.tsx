import { Command } from '@/components/ui/command'
import { BotIcon, UserIcon } from '@/components/ui/icons'
import type { SessionParticipant } from '@/lib/chat/types'

import { SessionAvatar } from '../sessions/session-avatar'

export type ParticipantMentionPickerProps = {
  matches: SessionParticipant[]
  selectedIndex: number
  onSelectedIndexChange: (index: number) => void
  onSelect: (entry: SessionParticipant) => void
}

function participantKey(entry: SessionParticipant): string {
  return `${entry.kind}:${entry.id}`
}

export function ParticipantMentionPicker({
  matches,
  selectedIndex,
  onSelectedIndexChange,
  onSelect,
}: ParticipantMentionPickerProps) {
  if (matches.length === 0) return null

  const selectedValue = participantKey(matches[selectedIndex] ?? matches[0]!)

  return (
    <div
      data-slot='participant-mention-picker'
      className='bg-m3-surface-container-low absolute right-0 bottom-full left-0 mb-1 max-h-72 overflow-hidden rounded-xl border shadow-lg'
    >
      <Command
        shouldFilter={false}
        value={selectedValue}
        onValueChange={(value) => {
          const index = matches.findIndex(
            (entry) => participantKey(entry) === value,
          )
          if (index >= 0) onSelectedIndexChange(index)
        }}
      >
        <Command.CommandList>
          {matches.map((entry) => {
            const key = participantKey(entry)
            return (
              <Command.CommandItem
                key={key}
                value={key}
                onSelect={() => onSelect(entry)}
                className='flex items-center gap-2.5 rounded-lg px-3 py-2'
              >
                <SessionAvatar
                  avatarId={entry.avatarId}
                  size='xs'
                  noHover
                  fallbackIcon={entry.kind === 'agent' ? <BotIcon /> : <UserIcon />}
                />
                <span className='min-w-0 flex-1 truncate text-sm font-medium'>
                  {entry.name}
                </span>
                <span className='bg-m3-surface-container text-muted-foreground rounded shrink-0 px-1.5 py-0.5 text-[11px]'>
                  {entry.kind === 'agent' ? 'Agent' : 'Member'}
                </span>
              </Command.CommandItem>
            )
          })}
        </Command.CommandList>
      </Command>
    </div>
  )
}
