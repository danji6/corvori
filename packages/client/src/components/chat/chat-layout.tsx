import { FadingGradient } from '@/components/ui'
import { OverlayScrollbar } from '@/components/ui/overlay-scrollbar'
import { useElementHeight } from '@/hooks/measure'
import { cn } from '@/lib/utils'

export type ChatLayoutProps = {
  /** The main scrollable content with bottom padding compensation. */
  mainContent: (bottomPadding: number, dockHeight: number) => React.ReactNode
  /** Content that sits at the bottom of the layout. */
  dock: React.ReactNode
  /** Space at the bottom of the viewport the dock has to stay clear of. */
  bottomInset?: number
  /** Content above the dock or the footer when the dock is hidden. */
  dockHeader?: (stackHeight: number, footerHeight: number) => React.ReactNode
  /** Content below the dock. */
  dockFooter?: React.ReactNode
  dockWidth?: string
  /** Whether to render a custom scrollbar (window mode). */
  scrollbar?: boolean
  onScrollbarNavigate?: () => void
  /** Window scrolling for main chat, element scrolling for embedded panes. */
  scrollMode?: 'window' | 'element'
}

export function ChatLayout({
  mainContent,
  dock,
  bottomInset = 0,
  dockFooter,
  dockWidth,
  dockHeader,
  scrollbar,
  onScrollbarNavigate,
  scrollMode = 'window',
}: ChatLayoutProps) {
  const [bottomRef, bottomHeight] = useElementHeight<HTMLDivElement>()
  const [footerRef, footerHeight] = useElementHeight<HTMLDivElement>()
  const isElement = scrollMode === 'element'

  return (
    <div
      data-slot='chat-layout'
      className={cn(
        'relative flex flex-1 flex-col',
        isElement ? 'min-h-0 overflow-hidden' : 'min-h-dvh overflow-y-clip',
      )}
    >
      {scrollbar && !isElement && (
        <OverlayScrollbar
          onNavigate={onScrollbarNavigate}
          className='right-(--chat-scrollbar-inset) w-(--chat-scrollbar-width)'
        />
      )}
      {/* Isolate main content so inner z-10 rows stay under the top/bottom fades. */}
      <div
        data-slot='chat-pane'
        className={cn(
          'isolate flex min-w-0 flex-1 flex-col',
          isElement && 'min-h-0 overflow-hidden',
        )}
        style={{ '--chat-dock-width': dockWidth } as React.CSSProperties}
      >
        {mainContent(
          bottomHeight + bottomInset,
          Math.max(0, bottomHeight - footerHeight),
        )}
      </div>
      <div
        className={cn(
          'pointer-events-none inset-x-0 bottom-0 z-10 h-0',
          isElement ? 'absolute' : 'sticky',
        )}
        style={{ bottom: bottomInset }}
      >
        {/* Offsets within the docked stack, which the inset already lifted */}
        {dockHeader?.(bottomHeight, footerHeight)}
        <div
          ref={bottomRef}
          className='pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center'
        >
          {dock}
          <div
            ref={footerRef}
            className='relative -z-10 flex w-full justify-center pb-1'
          >
            <FadingGradient
              data-slot='chat-bottom-fade'
              className='-top-8 -z-10 h-auto rounded-none'
            />
            <div
              className='flex min-h-6 items-center px-1 pt-1.5 pb-0.5'
              style={{ width: dockWidth }}
            >
              {dockFooter}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
