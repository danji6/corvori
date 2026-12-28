import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'

export type SidebarSide = 'left' | 'right'

/** Viewport breakpoint below which sidebars use full-height mobile drawers and hide the collapsed rail. */
export const SIDEBAR_MOBILE_BREAKPOINT = 'md' as const
export const SIDEBAR_MOBILE_WIDTH = 768

/** Minimum horizontal space reserved for `<main>` when docking desktop sidebars. */
export const SIDEBAR_MIN_MAIN_WIDTH = 560

/** Minimum expanded width for a desktop sidebar panel. */
export const SIDEBAR_MIN_EXPANDED_WIDTH = 320

const FLOATING_OUTER_INSET_PX = 8
const FLOATING_CLEARANCE_PX = 16
const SPACING_PX = 4

export function oppositeSide(side: SidebarSide): SidebarSide {
  return side === 'left' ? 'right' : 'left'
}

export function spacingToPx(units: number): number {
  return units * SPACING_PX
}

export type SideMetrics = {
  open: boolean
  minExpandedPx: number
  collapsedPx: number
  openedAt: number
}

export type SideCallbacks = {
  collapse: (persist: boolean) => void
  restore: () => void
}

export type SideRegistration = SideMetrics & SideCallbacks & {
  initiallySuppressed?: boolean
}

export type ShellBudget = {
  canDock: boolean
  canDockBoth: boolean
  /** Width reserved by the opposite sidebar (docked or collapsed) plus `<main>`'s minimum. */
  dockedReservedPx: number
  maxExpandedPx: number
  /** Width reserved outside a floating/overlay sidebar (opposite rail plus outer margins). */
  floatingReservedPx: number
  maxFloatingPx: number
}

export type SidebarShellContextValue = {
  shellWidth: number
  register: (side: SidebarSide, entry: SideRegistration) => void
  unregister: (side: SidebarSide) => void
  notifyOpen: (side: SidebarSide) => void
  notifyClose: (side: SidebarSide) => void
  getBudget: (side: SidebarSide, minExpandedPx: number) => ShellBudget
}

const SidebarShellContext = createContext<SidebarShellContextValue | null>(null)

function readInitialWidth(): number {
  return typeof window !== 'undefined' ? window.innerWidth : 1280
}

/** Computes docking eligibility and maximum expanded width for one sidebar side. */
export function computeSideBudget(
  shellWidth: number,
  minExpandedPx: number,
  other?: SideMetrics,
): ShellBudget {
  const effectiveMin = Math.max(SIDEBAR_MIN_EXPANDED_WIDTH, minExpandedPx)
  const otherCollapsed = other?.collapsedPx ?? 0
  const otherMinExpanded = Math.max(
    SIDEBAR_MIN_EXPANDED_WIDTH,
    other?.minExpandedPx ?? SIDEBAR_MIN_EXPANDED_WIDTH,
  )
  const canDock = shellWidth >= SIDEBAR_MOBILE_WIDTH
    && shellWidth >= effectiveMin + otherCollapsed + SIDEBAR_MIN_MAIN_WIDTH
  const canDockBoth = shellWidth >= SIDEBAR_MOBILE_WIDTH
    && shellWidth >= effectiveMin + otherMinExpanded + SIDEBAR_MIN_MAIN_WIDTH
  const otherDocked = Boolean(other?.open && canDockBoth)
  const otherOccupied = otherDocked ? otherMinExpanded : otherCollapsed
  const dockedReservedPx = otherOccupied + SIDEBAR_MIN_MAIN_WIDTH
  const maxExpandedPx = Math.max(effectiveMin, shellWidth - dockedReservedPx)
  const floatingReservedPx = otherCollapsed
    + FLOATING_OUTER_INSET_PX
    + FLOATING_CLEARANCE_PX
  const maxFloatingPx = Math.max(effectiveMin, shellWidth - floatingReservedPx)
  return {
    canDock,
    canDockBoth,
    dockedReservedPx,
    maxExpandedPx,
    floatingReservedPx,
    maxFloatingPx,
  }
}

function sameMetrics(a: SideMetrics | undefined, b: SideMetrics): boolean {
  return Boolean(
    a
      && a.open === b.open
      && a.minExpandedPx === b.minExpandedPx
      && a.collapsedPx === b.collapsedPx,
  )
}

/** Coordinates width budgeting and auto-collapse across left and right sidebars. */
export function SidebarShellProvider({
  shellRef,
  children,
}: {
  shellRef: React.RefObject<HTMLDivElement | null>
  children: React.ReactNode
}) {
  const [shellWidth, setShellWidth] = useState(readInitialWidth)
  const [sides, setSides] = useState<Partial<Record<SidebarSide, SideMetrics>>>({})
  const sidesRef = useRef(sides)
  const callbacksRef = useRef<Partial<Record<SidebarSide, SideCallbacks>>>({})
  const suppressedRef = useRef<Set<SidebarSide>>(new Set())
  const prevWidthRef = useRef(shellWidth)
  const openSeqRef = useRef(0)

  useLayoutEffect(() => {
    const el = shellRef.current
    if (!el) return
    const update = () => {
      const next = Math.round(el.getBoundingClientRect().width)
      if (next > 0) setShellWidth((current) => (current === next ? current : next))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [shellRef])

  useLayoutEffect(() => {
    sidesRef.current = sides
    const prevWidth = prevWidthRef.current
    prevWidthRef.current = shellWidth
    const callbacks = callbacksRef.current

    let leftOpen = Boolean(sides.left?.open)
    let rightOpen = Boolean(sides.right?.open)

    // Suppress docked sidebars when shrinking past their single-dock threshold.
    for (const side of ['left', 'right'] as const) {
      const isOpen = side === 'left' ? leftOpen : rightOpen
      const entry = sides[side]
      if (!entry || !isOpen) continue
      const other = sides[oppositeSide(side)]
      const wasDockable = computeSideBudget(prevWidth, entry.minExpandedPx, other).canDock
      const isDockable = computeSideBudget(shellWidth, entry.minExpandedPx, other).canDock
      if (wasDockable && !isDockable) {
        suppressedRef.current.add(side)
        if (side === 'left') leftOpen = false
        else rightOpen = false
        callbacks[side]?.collapse(false)
      }
    }

    // If both are open but cannot both dock, temporarily suppress the secondary side.
    if (leftOpen && rightOpen && sides.left && sides.right) {
      const { canDockBoth } = computeSideBudget(
        shellWidth,
        sides.left.minExpandedPx,
        sides.right,
      )
      if (!canDockBoth) {
        const victim: SidebarSide = sides.right.openedAt > sides.left.openedAt
          ? 'left'
          : 'right'
        suppressedRef.current.add(victim)
        if (victim === 'left') leftOpen = false
        else rightOpen = false
        callbacks[victim]?.collapse(false)
      }
    }

    // Restore resize-suppressed sidebars once the shell widens enough to dock them.
    for (const side of ['left', 'right'] as const) {
      if (!suppressedRef.current.has(side)) continue
      const entry = sides[side]
      if (!entry) {
        suppressedRef.current.delete(side)
        continue
      }
      const other = sides[oppositeSide(side)]
      const otherOpen = side === 'left' ? rightOpen : leftOpen
      const budget = computeSideBudget(shellWidth, entry.minExpandedPx, other)
      const fits = otherOpen ? budget.canDockBoth : budget.canDock
      if (fits) {
        suppressedRef.current.delete(side)
        if (side === 'left') leftOpen = true
        else rightOpen = true
        callbacks[side]?.restore()
      }
    }
  }, [shellWidth, sides])

  const register = useCallback((side: SidebarSide, entry: SideRegistration) => {
    const isNew = !callbacksRef.current[side]
    callbacksRef.current[side] = {
      collapse: entry.collapse,
      restore: entry.restore,
    }
    if (isNew && entry.initiallySuppressed) {
      suppressedRef.current.add(side)
    }
    setSides((current) => {
      const existing = current[side]
      const next: SideMetrics = {
        open: entry.open,
        minExpandedPx: entry.minExpandedPx,
        collapsedPx: entry.collapsedPx,
        openedAt: existing?.openedAt ?? entry.openedAt,
      }
      if (sameMetrics(existing, next)) return current
      return { ...current, [side]: next }
    })
  }, [])

  const unregister = useCallback((side: SidebarSide) => {
    delete callbacksRef.current[side]
    suppressedRef.current.delete(side)
    setSides((current) => {
      if (!current[side]) return current
      const next = { ...current }
      delete next[side]
      return next
    })
  }, [])

  const notifyOpen = useCallback((side: SidebarSide) => {
    suppressedRef.current.clear()
    openSeqRef.current += 1
    const openedAt = openSeqRef.current
    const otherKey = oppositeSide(side)
    const current = sidesRef.current
    const entry = current[side]
    const other = current[otherKey]

    let collapsedOther = false
    if (other?.open) {
      const budget = computeSideBudget(
        prevWidthRef.current,
        entry?.minExpandedPx ?? SIDEBAR_MIN_EXPANDED_WIDTH,
        other,
      )
      if (!budget.canDockBoth) {
        collapsedOther = true
        callbacksRef.current[otherKey]?.collapse(true)
      }
    }

    setSides((prev) => {
      const prevEntry = prev[side]
      if (!prevEntry) return prev
      const next: Partial<Record<SidebarSide, SideMetrics>> = {
        ...prev,
        [side]: { ...prevEntry, open: true, openedAt },
      }
      if (collapsedOther && prev[otherKey]) {
        next[otherKey] = { ...prev[otherKey], open: false }
      }
      return next
    })
  }, [])

  const notifyClose = useCallback((side: SidebarSide) => {
    suppressedRef.current.clear()
    setSides((prev) => {
      const prevEntry = prev[side]
      if (!prevEntry || !prevEntry.open) return prev
      return {
        ...prev,
        [side]: { ...prevEntry, open: false },
      }
    })
  }, [])

  const getBudget = useCallback(
    (side: SidebarSide, minExpandedPx: number) =>
      computeSideBudget(shellWidth, minExpandedPx, sides[oppositeSide(side)]),
    [shellWidth, sides],
  )

  const value = useMemo<SidebarShellContextValue>(
    () => ({
      shellWidth,
      register,
      unregister,
      notifyOpen,
      notifyClose,
      getBudget,
    }),
    [shellWidth, register, unregister, notifyOpen, notifyClose, getBudget],
  )

  return (
    <SidebarShellContext.Provider value={value}>
      {children}
    </SidebarShellContext.Provider>
  )
}

export function useSidebarShell(): SidebarShellContextValue | null {
  return useContext(SidebarShellContext)
}
