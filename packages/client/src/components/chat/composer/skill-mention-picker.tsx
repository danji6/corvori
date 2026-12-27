import { Command } from '@/components/ui/command'
import { BookOpenIcon } from '@/components/ui/icons'
import { skillMentionToken } from '@cv/core/mentions/skills'
import type { ComposerSkillEntry } from '@cv/core/skills/types'

export type SkillMentionPickerProps = {
  matches: ComposerSkillEntry[]
  ambiguous: ReadonlySet<string>
  selectedIndex: number
  onSelectedIndexChange: (index: number) => void
  onSelect: (entry: ComposerSkillEntry) => void
}

export function SkillMentionPicker({
  matches,
  ambiguous,
  selectedIndex,
  onSelectedIndexChange,
  onSelect,
}: SkillMentionPickerProps) {
  if (matches.length === 0) return null

  const selectedValue = (matches[selectedIndex] ?? matches[0]!).skillId

  return (
    <div
      data-slot='skill-mention-picker'
      className='bg-m3-surface-container-low absolute right-0 bottom-full left-0 mb-1 max-h-72 overflow-hidden rounded-xl border shadow-lg'
    >
      <Command
        shouldFilter={false}
        value={selectedValue}
        onValueChange={(value) => {
          const index = matches.findIndex((entry) => entry.skillId === value)
          if (index >= 0) onSelectedIndexChange(index)
        }}
      >
        <Command.CommandList>
          {matches.map((entry) => {
            const label = skillMentionToken(entry, ambiguous.has(entry.name))
            return (
              <Command.CommandItem
                key={entry.skillId}
                value={entry.skillId}
                onSelect={() => onSelect(entry)}
                className='flex items-start gap-2.5 rounded-lg px-3 py-2'
              >
                <BookOpenIcon className='text-muted-foreground mt-0.5 size-4 shrink-0' />
                <div className='min-w-0 flex-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate font-mono text-sm font-medium'>
                      {label}
                    </span>
                    <span className='bg-m3-surface-container text-muted-foreground rounded shrink-0 px-1.5 py-0.5 text-[11px]'>
                      {entry.origin}
                    </span>
                  </div>
                  {entry.description && (
                    <p className='text-muted-foreground truncate text-xs'>
                      {entry.description}
                    </p>
                  )}
                </div>
              </Command.CommandItem>
            )
          })}
        </Command.CommandList>
      </Command>
    </div>
  )
}
