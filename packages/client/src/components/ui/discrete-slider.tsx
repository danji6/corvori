import { cn } from '@/lib/utils'
import { Slider } from '@base-ui/react/slider'
import { useId } from 'react'

type Side = 'before' | 'after'
type Stop<Value> = { value: Value; label: string; valueText: string }
type Endpoint<Value> = { label: string; value: Value }

type DiscreteRangeSliderProps<Value> = {
  stops: readonly Stop<Value>[]
  before: Endpoint<Value>
  after: Endpoint<Value>
  onValueChange: (side: Side, value: Value) => void
  onValueCommitted?: (side: Side, value: Value) => void
}

/** Puts two independently snapped sliders on a shared track with a fixed center. */
export function DiscreteRangeSlider<Value>({
  stops,
  before,
  after,
  onValueChange,
  onValueCommitted,
}: DiscreteRangeSliderProps<Value>) {
  const beforeLabelId = useId()
  const afterLabelId = useId()
  if (stops.length < 2) return null

  const beforeStop = stops.find((stop) => stop.value === before.value) ?? stops[0]
  const afterStop = stops.find((stop) => stop.value === after.value) ?? stops[0]
  const originValue = stops[0].value

  return (
    <div className='flex flex-col gap-0.5'>
      <div className='text-muted-foreground grid grid-cols-2 text-xs leading-tight'>
        <span id={beforeLabelId} className='px-0.5'>{before.label}</span>
        <span id={afterLabelId} className='px-0.5 text-right'>{after.label}</span>
      </div>

      <div className='relative grid grid-cols-2' data-slot='discrete-range-slider'>
        <div
          aria-hidden='true'
          className='bg-m3-surface-container-highest pointer-events-none absolute inset-x-2 top-1/2 h-1 -translate-y-1/2 rounded-full'
        />
        <div
          aria-hidden='true'
          className='bg-m3-outline pointer-events-none absolute top-1/2 left-1/2 z-10 h-4 w-px -translate-y-1/2'
        />
        <SliderHalf
          side='before'
          labelId={beforeLabelId}
          stops={[...stops].reverse()}
          endpoint={before}
          onValueChange={onValueChange}
          onValueCommitted={onValueCommitted}
        />
        <SliderHalf
          side='after'
          labelId={afterLabelId}
          stops={stops}
          endpoint={after}
          onValueChange={onValueChange}
          onValueCommitted={onValueCommitted}
        />
      </div>

      <div
        aria-hidden='true'
        className='grid grid-cols-3 text-xs leading-tight tabular-nums'
      >
        <span
          className={cn(
            'px-0.5 whitespace-nowrap',
            beforeStop.value === originValue
              ? 'text-muted-foreground'
              : 'text-foreground',
          )}
        >
          {beforeStop.valueText}
        </span>
        <span className='text-muted-foreground text-center'>{stops[0].label}</span>
        <span
          className={cn(
            'px-0.5 text-right whitespace-nowrap',
            afterStop.value === originValue ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {afterStop.valueText}
        </span>
      </div>
    </div>
  )
}

type SliderHalfProps<Value> =
  & Pick<DiscreteRangeSliderProps<Value>, 'stops' | 'onValueChange' | 'onValueCommitted'>
  & { side: Side; labelId: string; endpoint: Endpoint<Value> }

function SliderHalf<Value>({
  side,
  labelId,
  stops,
  endpoint,
  onValueChange,
  onValueCommitted,
}: SliderHalfProps<Value>) {
  const before = side === 'before'
  const last = stops.length - 1
  const home = before ? last : 0
  const found = stops.findIndex((stop) => stop.value === endpoint.value)
  const index = found < 0 ? home : found
  const fill = index === home
    ? '0'
    : `calc(${100 * Math.abs(index - home) / last}% + 0.5rem)`

  return (
    <Slider.Root
      min={0}
      max={last}
      step={1}
      largeStep={1}
      value={index}
      onValueChange={(next) => onValueChange(side, stops[next].value)}
      onValueCommitted={(next) => onValueCommitted?.(side, stops[next].value)}
      className='relative min-w-0'
    >
      <Slider.Control className='flex h-7 touch-none items-center px-2'>
        <Slider.Track
          data-slot='discrete-slider-track'
          data-side={side}
          className='relative h-1 w-full'
        >
          <div
            aria-hidden='true'
            className={cn(
              'bg-m3-primary absolute h-full rounded-full',
              before ? '-right-2' : '-left-2',
            )}
            style={{ width: fill }}
          />
          <div
            aria-hidden='true'
            className='absolute inset-0 flex items-center justify-between'
          >
            {stops.map((stop) => (
              <span key={stop.label} className='bg-m3-outline size-0.5 rounded-full' />
            ))}
          </div>
          <Slider.Thumb
            aria-labelledby={labelId}
            getAriaValueText={(_, next) => stops[next].valueText}
            className='border-m3-primary bg-popover focus-visible:outline-ring size-3.5 rounded-full border-2 focus-visible:outline-2 focus-visible:outline-offset-2'
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  )
}
