import { formatDuration } from '@/lib/utils'

import { type HeaderThought, thoughtKey } from './header-thoughts'
import { NavigationRail } from './navigation-rail'

const PREVIEW_LIMIT = 100
const PREVIEW_SCAN_LIMIT = PREVIEW_LIMIT * 2

type TimelineProps = {
  thoughts: readonly HeaderThought[]
  active: number
  jump: (index: number) => void
}

function formatThoughtExcerpt(text: string) {
  const trimmed = text.trimStart()
  const collapsed = trimmed
    .slice(0, PREVIEW_SCAN_LIMIT)
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) return ''
  const truncated = collapsed.length > PREVIEW_LIMIT
    || trimmed.length > PREVIEW_SCAN_LIMIT
  return truncated
    ? `${collapsed.slice(0, PREVIEW_LIMIT).trimEnd()}…`
    : collapsed
}

export function ReasoningTimeline({ thoughts, active, jump }: TimelineProps) {
  function destination(index: number) {
    const thought = thoughts[index]!
    const { state, duration, text } = thought.part
    const time = state === 'streaming'
      ? 'Thinking…'
      : duration
      ? formatDuration(duration)
      : ''
    const label = [`Thought ${index + 1}`, time].filter(Boolean).join(' · ')
    const excerpt = formatThoughtExcerpt(text)
    return {
      key: thoughtKey(thought),
      label,
      preview: excerpt ? `${label} · ${excerpt}` : label,
    }
  }

  return (
    <div
      data-slot='reasoning-timeline'
      className='relative -ml-(--message-background-padding-inline) mr-2 w-[calc(var(--message-background-padding-inline)+6px)] shrink-0'
    >
      <NavigationRail
        side='left'
        variant='dots'
        label='Jump to thought'
        count={thoughts.length}
        active={active}
        jump={jump}
        destination={destination}
      />
    </div>
  )
}
