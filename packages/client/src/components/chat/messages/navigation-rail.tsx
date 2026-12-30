import './navigation-rail.css'

import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { useElementHeight } from '@/hooks/measure'
import { cn } from '@/lib/utils'
import { type CSSProperties, type KeyboardEvent, memo, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'

type Destination = {
  key: string
  label: string
  preview: ReactNode
}

type RailProps = {
  side: 'left' | 'right'
  variant?: 'lines' | 'dots'
  label: string
  count: number
  active: number
  previewClassName?: string
  destination: (index: number) => Destination
  jump: (index: number) => void
}

const MIN_LINE_STEP = 9
const MIN_DOT_STEP = 12
const MAX_STEP = 16
const OVERSCAN = 8

/** Fit whole lines with equal space around the initial selection. */
function railGeometry(height: number, count: number, variant: RailProps['variant']) {
  const spacing = Math.min(MAX_STEP, height / count)
  if (variant === 'dots') {
    const step = Math.max(MIN_DOT_STEP, spacing)
    return { step, size: Math.ceil(height / step), viewportHeight: undefined }
  }

  const step = Math.max(MIN_LINE_STEP, Math.floor(spacing))
  const capacity = Math.max(1, Math.floor(height / step))
  if (capacity >= count) return { step, size: count, viewportHeight: undefined }
  const size = capacity - (capacity % 2 === 0 ? 1 : 0)
  return { step, size, viewportHeight: size * step }
}

/** Shorten the edge fades as the active line approaches them. */
function railStyle(height: number | undefined, row: number, step: number) {
  if (!height) return
  const top = row * step
  if (top < 0 || top >= height) return { height }
  return {
    height,
    '--active-top': `${top}px`,
    '--active-bottom': `${height - top - step}px`,
  } as CSSProperties
}

/** Keep the tab stop mounted even when browsing a distant part of the rail. */
function visibleIndices(count: number, active: number, first: number, size: number) {
  const start = Math.max(0, first - OVERSCAN)
  const end = Math.min(count, first + size + OVERSCAN)
  const indices: number[] = []
  if (active < start) indices.push(active)
  for (let i = start; i < end; i++) indices.push(i)
  if (active >= end) indices.push(active)
  return indices
}

function useRailViewport({ active, count, jump, variant }: RailProps) {
  const [container, height] = useElementHeight<HTMLDivElement>()
  const viewport = useRef<HTMLDivElement>(null)
  const previousHeight = useRef<number | undefined>(undefined)
  const pending = useRef<{ index: number; focus: boolean } | null>(null)
  const [first, setFirst] = useState(0)
  const { step, size, viewportHeight } = railGeometry(height, count, variant)
  const indices = visibleIndices(count, active, first, size)

  function select(index: number, focus = false) {
    pending.current = index === active ? null : { index, focus }
    jump(index)
  }

  function navigate(event: KeyboardEvent) {
    const targets: Record<string, number | undefined> = {
      ArrowUp: active - 1,
      ArrowDown: active + 1,
      Home: 0,
      End: count - 1,
    }
    const next = targets[event.key]
    if (typeof next !== 'number') return
    event.preventDefault()
    event.stopPropagation()
    if (next < 0 || next >= count || next === active) return
    select(next, true)
  }

  useEffect(() => {
    const view = viewport.current
    if (!view) return
    const selection = pending.current?.index === active ? pending.current : null
    pending.current = null
    const resized = previousHeight.current !== viewportHeight
    previousHeight.current = viewportHeight

    if (viewportHeight) {
      const top = active * step
      const clickedLine = selection?.focus === false
      // Center on layout changes only. During scrolling, move just enough to follow.
      if (resized) {
        view.scrollTop = top - Math.floor(size / 2) * step
      } else if (!clickedLine) {
        const bottom = top + step
        if (top < view.scrollTop) view.scrollTop = top
        else if (bottom > view.scrollTop + viewportHeight) {
          view.scrollTop = bottom - viewportHeight
        }
      }
      setFirst(Math.floor(view.scrollTop / step))
    } else {
      setFirst(0)
    }

    if (selection?.focus) {
      view.querySelector<HTMLElement>('[aria-current]')?.focus({ preventScroll: true })
    }
  }, [active, height, step, size, viewportHeight, count])

  return {
    container,
    viewport,
    indices,
    navigate,
    select,
    step,
    setFirst,
    style: railStyle(viewportHeight, active - first, step),
    moreAbove: !!viewportHeight && first > 0,
    moreBelow: !!viewportHeight && first + size < count,
  }
}

/** Returns 1..3 when index is an immediate neighbor of target. */
function nearDistance(index: number, target: number | null) {
  if (target === null) return undefined
  const distance = Math.abs(index - target)
  return distance >= 1 && distance <= 3 ? distance : undefined
}

/** Picks the smaller defined neighbor distance for overlapping gradients. */
function nearestDistance(a: number | undefined, b: number | undefined) {
  if (a === undefined) return b
  if (b === undefined) return a
  return Math.min(a, b)
}

type MarkProps = {
  tooltip: ReturnType<typeof Tooltip.createHandle<Destination>>
  item: Destination
  index: number
  active: boolean
  opacityNear: number | undefined
  hoverNear: number | undefined
  step: number
  jump: RailProps['jump']
  onHighlight: (index: number) => void
}

function RailMark({
  tooltip,
  item,
  index,
  active,
  opacityNear,
  hoverNear,
  step,
  jump,
  onHighlight,
}: MarkProps) {
  return (
    <Tooltip.Trigger
      handle={tooltip}
      payload={item}
      delay={200}
      render={
        <Button
          variant={null}
          size={null}
          className='absolute left-0 w-full rounded-none'
          style={{ height: step, top: index * step }}
          aria-label={item.label}
          aria-current={active || undefined}
          data-opacity-near={opacityNear}
          data-hover-near={hoverNear}
          tabIndex={active ? 0 : -1}
          onMouseEnter={() => onHighlight(index)}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible')) onHighlight(index)
          }}
          onClick={() => jump(index)}
        />
      }
    >
      <span aria-hidden className='bg-primary' />
    </Tooltip.Trigger>
  )
}

/** A vertical tab stop with fixed hit targets and independently scrolling marks. */
export const NavigationRail = memo(function NavigationRail(props: RailProps) {
  const { side, label, count, active, destination } = props
  const rail = useRailViewport(props)
  const { container, viewport, indices, navigate, step, setFirst } = rail
  const [highlighted, setHighlighted] = useState<number | null>(null)
  const tooltip = useMemo(() => Tooltip.createHandle<Destination>(), [])

  return (
    <div
      ref={container}
      className='pointer-events-none absolute inset-0 flex items-center'
    >
      <div
        ref={viewport}
        role='toolbar'
        aria-label={label}
        aria-orientation='vertical'
        data-side={side}
        data-variant={props.variant ?? 'lines'}
        data-more-above={rail.moreAbove || undefined}
        data-more-below={rail.moreBelow || undefined}
        style={rail.style}
        className='navigation-rail no-scrollbar pointer-events-auto max-h-full w-full overflow-y-auto overscroll-contain select-none'
        onKeyDown={navigate}
        onMouseLeave={() => setHighlighted(null)}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setHighlighted(null)
          }
        }}
        onWheel={event => event.stopPropagation()}
        onScroll={event => setFirst(Math.floor(event.currentTarget.scrollTop / step))}
      >
        <div className='relative' style={{ height: count * step }}>
          {indices.map(index => {
            const item = destination(index)
            const hoverNear = nearDistance(index, highlighted)
            const activeNear = nearDistance(index, active)
            return (
              <RailMark
                key={item.key}
                tooltip={tooltip}
                item={item}
                index={index}
                active={index === active}
                opacityNear={nearestDistance(activeNear, hoverNear)}
                hoverNear={hoverNear}
                step={step}
                jump={rail.select}
                onHighlight={setHighlighted}
              />
            )
          })}
        </div>
      </div>
      <Tooltip handle={tooltip}>
        {({ payload }) => (
          <Tooltip.Content
            side={side === 'left' ? 'right' : 'left'}
            className={cn('max-w-72 wrap-anywhere', props.previewClassName)}
          >
            {payload?.preview}
          </Tooltip.Content>
        )}
      </Tooltip>
    </div>
  )
})
