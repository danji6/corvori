import { OverlayScrollbar } from '@/components/ui/overlay-scrollbar'
import { cn } from '@/lib/utils'
import { useRef } from 'react'

export type ChatScrollAreaProps = React.ComponentProps<'div'> & {
  scrollRef?: React.RefObject<HTMLDivElement | null>
  scrollerClassName?: string
  bottomPadding?: number
  mode?: 'element' | 'window'
  scrollbar?: boolean
  onScrollbarNavigate?: () => void
}

export function ChatScrollArea({
  scrollRef,
  className,
  scrollerClassName,
  bottomPadding,
  mode = 'element',
  scrollbar = false,
  onScrollbarNavigate,
  children,
  ...rest
}: ChatScrollAreaProps) {
  const localRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const viewportRef = scrollRef ?? localRef

  if (mode === 'window') {
    return (
      <div
        ref={viewportRef}
        className={cn('relative isolate flex w-full flex-col', className)}
        style={{ paddingBottom: bottomPadding }}
        {...rest}
      >
        {children}
      </div>
    )
  }

  return (
    <div
      className={cn('relative isolate flex h-full min-h-0 flex-col', className)}
      {...rest}
    >
      <div
        ref={viewportRef}
        className={cn(
          'flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto',
          scrollbar && 'no-scrollbar',
          scrollerClassName,
        )}
      >
        {scrollbar && (
          <OverlayScrollbar
            element={{ viewportRef, contentRef }}
            onNavigate={onScrollbarNavigate}
          />
        )}
        <div
          ref={contentRef}
          className='flex min-h-full w-full shrink-0 flex-col'
          style={{ paddingBottom: bottomPadding }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
