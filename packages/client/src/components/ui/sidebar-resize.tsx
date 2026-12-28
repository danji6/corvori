import { cn } from '@/lib/utils'
import { type RefObject, useRef, useState } from 'react'

export type SidebarResize = { initial?: number; save: (width: number) => void }

export function useSidebarResize(
  side: 'left' | 'right',
  sidebarRef: RefObject<HTMLDivElement | null>,
  resize?: SidebarResize,
  maxWidth?: number,
) {
  const [pixels = resize?.initial, setPixels] = useState<number>()
  const [dragging, setDragging] = useState(false)
  const latestRef = useRef<number | undefined>(undefined)
  const limit = (w: number) =>
    Math.round(Math.max(320, Math.min(w, maxWidth ?? window.innerWidth - 560)))

  const handle = resize && (
    <button
      type='button'
      aria-label='Resize sidebar'
      role='separator'
      aria-orientation='vertical'
      aria-valuemin={320}
      aria-valuemax={limit(Infinity)}
      aria-valuenow={limit(pixels ?? 320)}
      className={cn(
        'hover:bg-primary/30 focus-visible:bg-primary/40 absolute inset-y-0 z-30 w-1.5 cursor-col-resize touch-none',
        side === 'right' ? 'left-0' : 'right-0',
      )}
      onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId)
        latestRef.current = undefined
        setDragging(true)
      }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const box = sidebarRef.current!.getBoundingClientRect()
        const next = limit(
          side === 'right' ? box.right - event.clientX : event.clientX - box.left,
        )
        latestRef.current = next
        setPixels(next)
      }}
      onLostPointerCapture={() => {
        setDragging(false)
        const finalWidth = latestRef.current ?? pixels
        latestRef.current = undefined
        if (finalWidth) resize.save(finalWidth)
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const delta = (event.key === 'ArrowLeft') === (side === 'right') ? 32 : -32
        const next = limit(sidebarRef.current!.offsetWidth + delta)
        setPixels(next)
        resize.save(next)
      }}
    />
  )
  return { pixels, dragging, handle }
}
