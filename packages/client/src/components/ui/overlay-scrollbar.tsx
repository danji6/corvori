import { cn } from '@/lib/utils'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'

const MIN_THUMB = 32

type Geometry = {
  scrollY: number
  scrollHeight: number
  viewport: number
  trackHeight: number
}

type ElementScrollRefs = {
  viewportRef: RefObject<HTMLDivElement | null>
  contentRef: RefObject<HTMLDivElement | null>
}

type OverlayScrollbarProps = {
  element?: ElementScrollRefs
  onNavigate?: () => void
  className?: string
}

export function OverlayScrollbar({
  element,
  onNavigate,
  className,
}: OverlayScrollbarProps) {
  const { viewportRef, contentRef } = element ?? {}

  const getScroller = useCallback(
    () => (viewportRef ? viewportRef.current : window),
    [viewportRef],
  )

  const trackRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const { scrollable, viewport, geoRef } = useScrollGeometry(
    trackRef,
    thumbRef,
    getScroller,
    contentRef,
  )
  const [dragging, setDragging] = useState(false)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => () => {
    dragCleanupRef.current?.()
  }, []) // prettier-ignore

  const beginDrag = useCallback(
    (
      event: React.PointerEvent,
      scroller: Window | HTMLDivElement,
      startScroll: number,
    ) => {
      event.preventDefault()
      onNavigate?.()

      dragCleanupRef.current?.()

      const { maxScroll, travel } = computeThumb(geoRef.current)
      const el = event.currentTarget as HTMLElement
      const pointerId = event.pointerId
      const startY = event.clientY
      const perPx = travel > 0 ? maxScroll / travel : 0

      setDragging(true)
      el.setPointerCapture(pointerId)

      const cleanup = () => {
        dragCleanupRef.current = null
        setDragging(false)
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onEnd)
        window.removeEventListener('pointercancel', onEnd)
        window.removeEventListener('blur', cleanup)
        el.removeEventListener('lostpointercapture', cleanup)
        if (el.hasPointerCapture(pointerId)) {
          el.releasePointerCapture(pointerId)
        }
      }

      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return
        e.preventDefault()
        scroller.scrollTo({ top: startScroll + (e.clientY - startY) * perPx })
      }

      const onEnd = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return
        cleanup()
      }

      dragCleanupRef.current = cleanup
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onEnd)
      window.addEventListener('pointercancel', onEnd)
      window.addEventListener('blur', cleanup)
      el.addEventListener('lostpointercapture', cleanup)
    },
    [geoRef, onNavigate],
  )

  const onThumbPointerDown = useCallback(
    (event: React.PointerEvent) => {
      if (event.pointerType === 'touch') return
      event.stopPropagation()
      const scroller = getScroller()
      if (scroller) beginDrag(event, scroller, readScrollTop(scroller))
    },
    [beginDrag, getScroller],
  )

  const onTrackPointerDown = useCallback(
    (event: React.PointerEvent) => {
      if (event.pointerType === 'touch') return
      const track = trackRef.current
      const scroller = getScroller()
      const { thumbHeight, travel } = computeThumb(geoRef.current)
      if (!track || !scroller || travel <= 0) return
      const clickY = event.clientY - track.getBoundingClientRect().top
      const target = Math.min(Math.max(clickY - thumbHeight / 2, 0), travel)
      // A stream may have grown since the last animation frame.
      const { scrollHeight, viewport: viewportSize } = readScrollRange(scroller)
      const scrollTop = (target / travel) * (scrollHeight - viewportSize)

      scroller.scrollTo({ top: scrollTop })
      beginDrag(event, scroller, scrollTop)
    },
    [beginDrag, geoRef, getScroller],
  )

  const top = viewportRef ? '0px' : 'var(--bar-height, 0px)'
  const viewportHeight = viewportRef ? `${viewport}px` : `calc(100dvh - ${top})`

  return (
    <div
      data-slot='overlay-scrollbar-layer'
      className='pointer-events-none sticky z-20 h-0 shrink-0'
      style={{ top }}
    >
      <div
        ref={trackRef}
        data-slot='overlay-scrollbar'
        aria-hidden='true'
        onPointerDown={onTrackPointerDown}
        className={cn(
          'group/scrollbar absolute top-1 right-0.5 w-2.5 select-none pointer-coarse:hidden',
          scrollable ? 'pointer-events-auto' : 'pointer-events-none',
          className,
        )}
        style={{ height: `max(0px, ${viewportHeight} - var(--spacing) * 2)` }}
      >
        <div
          ref={thumbRef}
          data-slot='overlay-scrollbar-thumb'
          onPointerDown={onThumbPointerDown}
          className={cn(
            'bg-primary absolute right-0 w-1 rounded-full opacity-0 motion-safe:transition-[opacity,width] motion-safe:duration-150',
            scrollable && 'group-hover/scrollbar:w-2 group-hover/scrollbar:opacity-100',
            scrollable && dragging && 'w-2 opacity-100',
          )}
        />
      </div>
    </div>
  )
}

function computeThumb(geo: Geometry) {
  const maxScroll = Math.max(0, geo.scrollHeight - geo.viewport)
  const scrollable = maxScroll > 1 && geo.trackHeight > 0
  const thumbHeight = scrollable
    ? Math.min(
      geo.trackHeight,
      Math.max(
        MIN_THUMB,
        geo.trackHeight * (geo.viewport / geo.scrollHeight),
      ),
    )
    : 0
  const travel = geo.trackHeight - thumbHeight
  const thumbTop = maxScroll > 0 ? (geo.scrollY / maxScroll) * travel : 0
  return { maxScroll, scrollable, thumbHeight, travel, thumbTop }
}

type ThumbStyleCache = { height: number; top: number }

function applyThumbStyle(
  thumb: HTMLDivElement | null,
  geo: Geometry,
  cache: ThumbStyleCache,
) {
  if (!thumb) return
  const { thumbHeight, thumbTop } = computeThumb(geo)
  if (thumbHeight !== cache.height) {
    cache.height = thumbHeight
    thumb.style.height = `${thumbHeight}px`
  }
  if (thumbTop !== cache.top) {
    cache.top = thumbTop
    thumb.style.transform = `translateY(${thumbTop}px)`
  }
}

function readScrollTop(scroller: Window | HTMLDivElement) {
  return scroller instanceof HTMLElement ? scroller.scrollTop : scroller.scrollY
}

function readScrollRange(scroller: Window | HTMLDivElement) {
  const view = scroller instanceof HTMLElement ? scroller : document.documentElement
  return {
    scrollHeight: view.scrollHeight,
    viewport: scroller instanceof HTMLElement ? view.clientHeight : window.innerHeight,
  }
}

function useScrollGeometry(
  trackRef: RefObject<HTMLDivElement | null>,
  thumbRef: RefObject<HTMLDivElement | null>,
  getScroller: () => Window | HTMLDivElement | null,
  contentRef: ElementScrollRefs['contentRef'] | undefined,
) {
  const geoRef = useRef<Geometry>({
    scrollY: 0,
    scrollHeight: 0,
    viewport: 0,
    trackHeight: 0,
  })
  const [layout, setLayout] = useState({ scrollable: false, viewport: 0 })

  useEffect(() => {
    const scroller = getScroller()
    if (!scroller) return
    const viewport = scroller instanceof HTMLElement ? scroller : null
    const thumbCache: ThumbStyleCache = { height: -1, top: -1 }
    let raf = 0
    const measure = () => {
      raf = 0
      const next: Geometry = {
        scrollY: readScrollTop(scroller),
        ...readScrollRange(scroller),
        trackHeight: trackRef.current?.clientHeight ?? 0,
      }
      geoRef.current = next
      applyThumbStyle(thumbRef.current, next, thumbCache)
      const { scrollable } = computeThumb(next)
      const trackedViewport = viewport ? next.viewport : 0
      setLayout((prev) =>
        prev.scrollable === scrollable && prev.viewport === trackedViewport
          ? prev
          : { scrollable, viewport: trackedViewport }
      )
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure)
    }

    measure()

    scroller.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)

    const observer = new ResizeObserver(schedule)
    const content = contentRef ? contentRef.current : document.body
    if (content) observer.observe(content)
    if (viewport) observer.observe(viewport)
    if (trackRef.current) observer.observe(trackRef.current)

    return () => {
      scroller.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      observer.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [contentRef, getScroller, thumbRef, trackRef])

  return { ...layout, geoRef }
}
