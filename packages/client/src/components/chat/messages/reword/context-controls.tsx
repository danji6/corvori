import { DiscreteRangeSlider } from '@/components/ui/discrete-slider'
import { REWORD_CONTEXT_STOPS, type RewordContext } from '@cv/core/reword'

const CONTEXT_STOPS = REWORD_CONTEXT_STOPS.map((value) => {
  const label = value === 'full' ? 'Full' : value === 0 ? '0' : `${value / 1024}k`
  return { value, label, valueText: value === 'full' ? label : `${label} tokens` }
})

type RewordContextControlsProps = {
  context: RewordContext
  update: (patch: Partial<RewordContext>, commit?: boolean) => void
}

export function RewordContextControls({ context, update }: RewordContextControlsProps) {
  return (
    <div role='group' aria-label='Context' className='min-w-0'>
      <DiscreteRangeSlider
        stops={CONTEXT_STOPS}
        before={{ label: 'Earlier messages', value: context.before }}
        after={{ label: 'Later messages', value: context.after }}
        onValueChange={(side, value) => update({ [side]: value }, false)}
        onValueCommitted={(side, value) => update({ [side]: value })}
      />
    </div>
  )
}
