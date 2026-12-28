import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const HOVER_OPEN_DELAY = 150
const HOVER_CLOSE_DELAY = 200

const OPEN_POPUP_SELECTOR = '[data-popup-open]:not([data-slot="tooltip-trigger"])'

/** Returns true when a portaled menu, select, or popover opened from the panel is active. */
function hasOpenPopup(panel: HTMLElement | null): boolean {
  return Boolean(panel?.querySelector(OPEN_POPUP_SELECTOR))
}

/** Returns true when keyboard focus is inside a text input within the panel. */
function isTextInputFocused(panel: HTMLElement | null): boolean {
  const active = document.activeElement
  if (!panel || !(active instanceof HTMLElement) || !panel.contains(active)) {
    return false
  }
  const tag = active.tagName
  return (
    tag === 'INPUT'
    || tag === 'TEXTAREA'
    || tag === 'SELECT'
    || active.isContentEditable
  )
}

/** Returns true when an event target belongs to the element's DOM subtree (ignoring portals). */
function isInsideElement(
  element: Element | null,
  target: EventTarget | null,
): boolean {
  return Boolean(element && target instanceof Node && element.contains(target))
}

/** Returns true when a viewport point falls within an element's bounding box (with optional margin). */
function isPointInElement(
  element: Element | null,
  x: number,
  y: number,
  tolerance = 0,
): boolean {
  if (!element) return false
  const rect = element.getBoundingClientRect()
  return (
    x >= rect.left - tolerance
    && x <= rect.right + tolerance
    && y >= rect.top - tolerance
    && y <= rect.bottom + tolerance
  )
}

type UseSidebarHoverOptions = {
  enabled: boolean
  isOpen: boolean
  surfaceRef: RefObject<HTMLDivElement | null>
}

export type SidebarHoverTriggerHandlers = {
  onPointerEnter: (event: React.PointerEvent) => void
  onPointerLeave: (event: React.PointerEvent) => void
  onPointerDown: (event: React.PointerEvent) => void
}

export type SidebarHoverPanelHandlers = {
  onPointerOver: (event: React.PointerEvent) => void
  onPointerOut: (event: React.PointerEvent) => void
  onPointerDown: (event: React.PointerEvent) => void
  onBlurCapture: () => void
}

type ShrinkLatch = 'idle' | 'shrinking' | 'latched'
type Point = { x: number; y: number }

export type SidebarHoverControl = {
  isFloating: boolean
  cancel: (suppressIfTriggerHovered?: boolean) => void
  dismiss: () => void
  latchShrink: () => void
  finishShrink: () => void
  triggerHandlers: SidebarHoverTriggerHandlers
  panelHandlers: SidebarHoverPanelHandlers
}

/** Dismisses a pinned floating overlay sidebar on Escape or outside pointer-down. */
export function useSidebarOverlayDismiss({
  active,
  surfaceRef,
  onDismiss,
}: {
  active: boolean
  surfaceRef: RefObject<HTMLDivElement | null>
  onDismiss: () => void
}) {
  useEffect(() => {
    if (!active) return

    const handlePointerDown = (event: PointerEvent) => {
      if (isInsideElement(surfaceRef.current, event.target)) return
      if (
        event.target instanceof Element
        && event.target.closest(
          '[data-slot="mobile-nav-toggle"], [data-slot="sidebar-toggle"]',
        )
      ) {
        return
      }
      if (hasOpenPopup(surfaceRef.current)) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      onDismiss()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (hasOpenPopup(surfaceRef.current)) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      onDismiss()
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [active, surfaceRef, onDismiss])
}

/** Manages temporary toggle-hover floating state for collapsed desktop sidebars. */
export function useSidebarHover({
  enabled,
  isOpen,
  surfaceRef,
}: UseSidebarHoverOptions): SidebarHoverControl {
  const [hovered, setHovered] = useState(false)
  const [wasActive, setWasActive] = useState(enabled && !isOpen)
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const triggerElementRef = useRef<Element | null>(null)
  const pointerOnTriggerRef = useRef(false)
  const pointerInPanelRef = useRef(false)
  const pointerDownRef = useRef(false)
  const suppressedRef = useRef(false)
  const shrinkLatchRef = useRef<ShrinkLatch>('idle')
  const lastPointerRef = useRef<Point | null>(null)

  const active = enabled && !isOpen
  if (wasActive !== active) {
    setWasActive(active)
    if (!active && hovered) setHovered(false)
  }

  const isFloating = active && hovered

  const clearTimers = useCallback(() => {
    clearTimeout(openTimerRef.current)
    clearTimeout(closeTimerRef.current)
    openTimerRef.current = undefined
    closeTimerRef.current = undefined
  }, [])

  const cancel = useCallback(
    (suppressIfTriggerHovered = false) => {
      clearTimers()
      pointerInPanelRef.current = false
      pointerDownRef.current = false
      shrinkLatchRef.current = 'idle'
      suppressedRef.current = suppressIfTriggerHovered && pointerOnTriggerRef.current
      setHovered(false)
    },
    [clearTimers],
  )

  const dismiss = useCallback(() => cancel(true), [cancel])

  const isPointerActive = useCallback(
    () => pointerOnTriggerRef.current || pointerInPanelRef.current,
    [],
  )

  const latchShrink = useCallback(() => {
    if (!isFloating) return
    clearTimeout(closeTimerRef.current)
    closeTimerRef.current = undefined
    shrinkLatchRef.current = 'shrinking'
  }, [isFloating])

  const finishShrink = useCallback(() => {
    if (shrinkLatchRef.current !== 'shrinking') return
    const point = lastPointerRef.current
    if (!point) {
      shrinkLatchRef.current = isPointerActive() ? 'idle' : 'latched'
      return
    }
    const inSurface = isPointInElement(surfaceRef.current, point.x, point.y)
    const inTrigger = isPointInElement(triggerElementRef.current, point.x, point.y)
    pointerInPanelRef.current = inSurface
    pointerOnTriggerRef.current = inTrigger
    shrinkLatchRef.current = inSurface || inTrigger ? 'idle' : 'latched'
  }, [isPointerActive, surfaceRef])

  const scheduleOpen = useCallback(() => {
    if (!enabled || isOpen || suppressedRef.current || openTimerRef.current) return
    if (hasOpenPopup(surfaceRef.current)) return
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = undefined
      if (pointerOnTriggerRef.current && !hasOpenPopup(surfaceRef.current)) {
        setHovered(true)
      }
    }, HOVER_OPEN_DELAY)
  }, [enabled, isOpen, surfaceRef])

  const scheduleClose = useCallback(() => {
    clearTimeout(openTimerRef.current)
    openTimerRef.current = undefined
    if (closeTimerRef.current || shrinkLatchRef.current !== 'idle') return
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = undefined
      if (
        isPointerActive()
        || pointerDownRef.current
        || shrinkLatchRef.current !== 'idle'
        || hasOpenPopup(surfaceRef.current)
        || isTextInputFocused(surfaceRef.current)
      ) {
        return
      }
      setHovered(false)
    }, HOVER_CLOSE_DELAY)
  }, [isPointerActive, surfaceRef])

  useEffect(() => {
    if (active) return
    clearTimers()
    pointerInPanelRef.current = false
    pointerDownRef.current = false
    shrinkLatchRef.current = 'idle'
    lastPointerRef.current = null
    suppressedRef.current = false
  }, [active, clearTimers])

  useEffect(() => () => clearTimers(), [clearTimers])

  useEffect(() => {
    if (!isFloating) return

    const handlePointerUp = (event: PointerEvent) => {
      pointerDownRef.current = false
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      // Pointer-captured drags (e.g. resizing the floating panel) can fire pointerout
      // mid-drag; re-check the final pointer position before scheduling hover dismissal.
      if (isPointInElement(surfaceRef.current, event.clientX, event.clientY, 4)) {
        pointerInPanelRef.current = true
        return
      }
      if (isPointInElement(triggerElementRef.current, event.clientX, event.clientY)) {
        pointerOnTriggerRef.current = true
        return
      }
      if (!isPointerActive()) scheduleClose()
    }

    const handlePointerCancel = () => {
      pointerDownRef.current = false
      if (!isPointerActive()) scheduleClose()
    }

    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (isInsideElement(surfaceRef.current, event.target)) return
      if (isInsideElement(triggerElementRef.current, event.target)) return
      if (hasOpenPopup(surfaceRef.current)) return
      cancel()
    }

    const handlePointerMove = (event: PointerEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      if (
        isPointerActive()
        || closeTimerRef.current
        || shrinkLatchRef.current !== 'idle'
      ) {
        return
      }
      if (
        !pointerDownRef.current
        && !hasOpenPopup(surfaceRef.current)
        && !isTextInputFocused(surfaceRef.current)
      ) {
        scheduleClose()
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (hasOpenPopup(surfaceRef.current)) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      cancel(true)
    }

    const handleWindowBlur = () => cancel()

    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    window.addEventListener('blur', handleWindowBlur)
    document.addEventListener('pointerdown', handleOutsidePointerDown)
    document.addEventListener('pointermove', handlePointerMove)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      window.removeEventListener('blur', handleWindowBlur)
      document.removeEventListener('pointerdown', handleOutsidePointerDown)
      document.removeEventListener('pointermove', handlePointerMove)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isFloating, isPointerActive, surfaceRef, cancel, scheduleClose])

  const onTriggerEnter = useCallback(
    (event: React.PointerEvent) => {
      if (event.pointerType === 'touch') return
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      triggerElementRef.current = event.currentTarget
      pointerOnTriggerRef.current = true
      suppressedRef.current = false
      if (shrinkLatchRef.current === 'latched') shrinkLatchRef.current = 'idle'
      if (!enabled || isOpen) return
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = undefined
      if (!isFloating) scheduleOpen()
    },
    [enabled, isOpen, isFloating, scheduleOpen],
  )

  const onTriggerLeave = useCallback(
    (event: React.PointerEvent) => {
      if (event.pointerType === 'touch') return
      pointerOnTriggerRef.current = false
      suppressedRef.current = false
      clearTimeout(openTimerRef.current)
      openTimerRef.current = undefined
      if (isFloating && !pointerInPanelRef.current) scheduleClose()
    },
    [isFloating, scheduleClose],
  )

  const onTriggerDown = useCallback((event: React.PointerEvent) => {
    if (event.pointerType === 'touch') return
    triggerElementRef.current = event.currentTarget
    clearTimeout(openTimerRef.current)
    openTimerRef.current = undefined
  }, [])

  const onPanelOver = useCallback(
    (event: React.PointerEvent) => {
      if (!enabled || isOpen || !isFloating || event.pointerType === 'touch') return
      if (!isInsideElement(surfaceRef.current, event.target)) return
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      pointerInPanelRef.current = true
      if (shrinkLatchRef.current === 'latched') shrinkLatchRef.current = 'idle'
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = undefined
    },
    [enabled, isOpen, isFloating, surfaceRef],
  )

  const onPanelOut = useCallback(
    (event: React.PointerEvent) => {
      if (!enabled || !isFloating || event.pointerType === 'touch') return
      if (isInsideElement(surfaceRef.current, event.relatedTarget)) return
      pointerInPanelRef.current = false
      if (!pointerOnTriggerRef.current) scheduleClose()
    },
    [enabled, isFloating, surfaceRef, scheduleClose],
  )

  const onPanelDown = useCallback(
    (event: React.PointerEvent) => {
      if (!enabled || isOpen || !isFloating || event.pointerType === 'touch') return
      if (!isInsideElement(surfaceRef.current, event.target)) return
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      pointerDownRef.current = true
    },
    [enabled, isOpen, isFloating, surfaceRef],
  )

  const onBlurCapture = useCallback(() => {
    if (!isFloating || isPointerActive()) return
    scheduleClose()
  }, [isFloating, isPointerActive, scheduleClose])

  return {
    isFloating,
    cancel,
    dismiss,
    latchShrink,
    finishShrink,
    triggerHandlers: {
      onPointerEnter: onTriggerEnter,
      onPointerLeave: onTriggerLeave,
      onPointerDown: onTriggerDown,
    },
    panelHandlers: {
      onPointerOver: onPanelOver,
      onPointerOut: onPanelOut,
      onPointerDown: onPanelDown,
      onBlurCapture,
    },
  }
}

/** Latches hover dismissal when a floating sidebar shrinks out from under the pointer. */
export function useFloatingShrinkLatch({
  active,
  desiredWidthPx,
  animatingWidth,
  latchShrink,
  finishShrink,
}: {
  active: boolean
  desiredWidthPx: number
  animatingWidth: boolean
  latchShrink: () => void
  finishShrink: () => void
}) {
  const prevWidthRef = useRef(desiredWidthPx)
  const wasAnimatingRef = useRef(animatingWidth)
  const pendingRef = useRef(false)

  useLayoutEffect(() => {
    if (!active) {
      pendingRef.current = false
      prevWidthRef.current = desiredWidthPx
      wasAnimatingRef.current = animatingWidth
      return
    }

    const shrank = desiredWidthPx < prevWidthRef.current
    prevWidthRef.current = desiredWidthPx

    if (shrank) {
      pendingRef.current = true
      latchShrink()
    }

    const finishedAnimating = wasAnimatingRef.current && !animatingWidth
    wasAnimatingRef.current = animatingWidth

    if (pendingRef.current && (!animatingWidth || finishedAnimating)) {
      pendingRef.current = false
      finishShrink()
    }
  }, [active, desiredWidthPx, animatingWidth, latchShrink, finishShrink])
}
