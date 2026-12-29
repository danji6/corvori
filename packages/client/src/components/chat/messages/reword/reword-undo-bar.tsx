import { SparklesIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { getTitlebarHeight } from '@/lib/desktop-titlebar'
import { useMemo } from 'react'

type RewordUndoBarProps = {
  rect: DOMRect
  undoing: boolean
  onUndo: () => void
  onRewordAgain: () => void
  onDone: () => void
}

const UNDO_BAR_ROOM = 56

function getUndoBarAnchorRect(rect: DOMRect) {
  const viewport = window.visualViewport
  const top = viewport?.offsetTop ?? 0
  const bottom = top + (viewport?.height ?? window.innerHeight)
  const minY = Math.max(top, getTitlebarHeight()) + 8
  const y = Math.max(minY, Math.min(rect.bottom, bottom - UNDO_BAR_ROOM))
  return new DOMRect(rect.x, y, rect.width)
}

/** Compact floating bar anchored to an in-place rewrite with Undo and retry actions. */
export function RewordUndoBar({
  rect,
  undoing,
  onUndo,
  onRewordAgain,
  onDone,
}: RewordUndoBarProps) {
  const anchor = useMemo(() => ({
    getBoundingClientRect: () => getUndoBarAnchorRect(rect),
  }), [rect])

  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open && !undoing) onDone()
      }}
    >
      <Popover.Content
        anchor={anchor}
        align='start'
        sideOffset={6}
        collisionAvoidance={{ side: 'flip', align: 'shift' }}
        aria-label='Reword result'
        className='w-auto flex-row items-center gap-1 rounded-full px-2.5 py-1.5'
      >
        <span className='text-muted-foreground flex items-center gap-1.5 pr-1 text-xs'>
          <SparklesIcon className='text-m3-primary size-3.5 shrink-0' />
          Reworded
        </span>
        <RippleButton
          size='sm'
          variant='stealth'
          disabled={undoing}
          onClick={onUndo}
        >
          {undoing ? 'Undoing…' : 'Undo'}
        </RippleButton>
        <RippleButton
          size='sm'
          variant='stealth'
          disabled={undoing}
          onClick={onRewordAgain}
        >
          Reword again
        </RippleButton>
        <RippleButton
          size='sm'
          disabled={undoing}
          onClick={onDone}
        >
          Done
        </RippleButton>
      </Popover.Content>
    </Popover>
  )
}
