import { cn } from '@/lib/utils'
import { useCallback, useLayoutEffect, useRef } from 'react'

import { SubagentsWidget } from './subagents-widget'
import { TerminalsWidget } from './terminals-widget'
import { TodosWidget } from './todos-widget'

const WIDGET = 'bg-background/80 pointer-events-auto h-9 px-3 backdrop-blur-md'

export function DockWidgets({
  ref,
  className,
  review,
  toolbar,
}: {
  ref?: React.Ref<HTMLDivElement>
  className?: string
  review?: React.ReactNode
  toolbar?: React.ReactNode
}) {
  const elRef = useRef<HTMLDivElement>(null)
  const assignRef = useCallback(
    (node: HTMLDivElement | null) => {
      elRef.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    },
    [ref],
  )

  // Reflect emptiness on the dock without an ancestor :has() selector.
  useLayoutEffect(() => {
    const el = elRef.current
    const dock = el?.closest<HTMLElement>('[data-slot="chat-dock"]')
    if (!el || !dock) return

    const sync = () => {
      const empty = el.childNodes.length === 0 && !el.classList.contains('hidden')
      if (empty) dock.dataset.widgetsEmpty = ''
      else delete dock.dataset.widgetsEmpty
    }

    sync()
    const observer = new MutationObserver(sync)
    observer.observe(el, {
      childList: true,
      attributes: true,
      attributeFilter: ['class'],
    })
    return () => {
      observer.disconnect()
      delete dock.dataset.widgetsEmpty
    }
  }, [])

  // Reserve a row even when there are no widgets.
  return (
    <div
      ref={assignRef}
      data-slot='dock-widgets'
      className={cn(
        'pointer-events-none mb-(--dock-widgets-gap) flex items-center gap-2 px-1',
        review
          ? 'min-h-(--dock-widgets-height) flex-wrap'
          : 'h-(--dock-widgets-height)',
        className,
      )}
    >
      {review}
      <TerminalsWidget className={WIDGET} />
      <TodosWidget className={WIDGET} />
      <SubagentsWidget className={WIDGET} />
      {toolbar}
    </div>
  )
}
