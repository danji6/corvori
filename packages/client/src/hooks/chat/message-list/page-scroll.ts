import { resolveScrollViewport, type ScrollDeps } from '@/components/chat/messages/message-list/deps'
import type { WindowSlide } from '@/hooks/chat/message-list/window-slide'
import { useCallback } from 'react'

/** Page Up/Down scrolling that pulls in the next window at the edges. */
export function usePageScroll(deps: ScrollDeps, slide: WindowSlide) {
  const { scroller, metaRef } = deps
  const viewport = resolveScrollViewport(deps)
  const { pauseFollow } = scroller
  const { loadOlder, loadNewer, pendingPageRef } = slide

  const scrollByPage = useCallback((direction: 1 | -1) => {
    if (!viewport.getContainer()) return
    const clientHeight = viewport.getClientHeight()
    const scrollTop = viewport.getScrollTop()
    const max = Math.max(0, viewport.getScrollHeight() - clientHeight)
    const atTop = direction === -1 && scrollTop <= 1
    const atBottom = direction === 1 && scrollTop >= max - 1
    const m = metaRef.current

    // At a window edge, pull in the next page and keep scrolling into it
    if (atTop && m.canLoadOlder) {
      if (!m.isLoadingOlder && loadOlder()) pendingPageRef.current = direction
      return
    }
    if (atBottom && m.canLoadNewer) {
      if (!m.isLoadingNewer && loadNewer()) pendingPageRef.current = direction
      return
    }

    pauseFollow(direction)
    viewport.scrollBy({ top: clientHeight * 0.9 * direction })
  }, [
    pauseFollow,
    loadOlder,
    loadNewer,
    metaRef,
    viewport,
    pendingPageRef,
  ])

  return { scrollByPage }
}
