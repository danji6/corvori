import { PanelLeftIcon, PanelRightIcon } from '@/components/ui/icons'
import { useBreakpoint } from '@/hooks/breakpoint'
import { cn } from '@/lib/utils'
import { SIDEBAR_COLLAPSED_WIDTH } from '@cv/core/desktop'
import { motion } from 'motion/react'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { CollapsibleRootProps } from './collapsible'
import { Collapsible } from './collapsible'
import { Drawer } from './drawer'
import { OverlayScrollArea } from './overlay-scroll-area'
import { RippleButton, type RippleButtonProps } from './ripple-button'
import { type SidebarHoverPanelHandlers, type SidebarHoverTriggerHandlers, useFloatingShrinkLatch, useSidebarHover, useSidebarOverlayDismiss } from './sidebar-hover'
import { type SidebarResize, useSidebarResize } from './sidebar-resize'
import { type ShellBudget, SIDEBAR_MIN_MAIN_WIDTH, SIDEBAR_MOBILE_BREAKPOINT, SidebarShellProvider, spacingToPx, useSidebarShell } from './sidebar-shell'

type SidebarContextValue = {
  side: 'left' | 'right'
  isMobile: boolean
  /** Permanently expanded (docked on desktop, overlay when tight, or drawer on mobile). */
  isOpen: boolean
  /** Expanded and docked in layout flow, pushing `<main>` aside. */
  isDocked: boolean
  /** Expanded on desktop as a pinned floating overlay when `<main>` cannot spare docked space. */
  isOverlay: boolean
  /** Temporarily expanded on desktop toggle hover without shifting layout. */
  isFloating: boolean
  /** Visually expanded, either permanently or floating on hover. */
  isExpanded: boolean
  width: number
  collapsedWidth: number
  budget?: ShellBudget
  toggle: () => void
  open: () => void
  /** Reveals a collapsed sidebar as a floating overlay on desktop (or drawer on mobile) without pinning. */
  reveal: () => void
  close: () => void
  /** Closes transient states (mobile drawer, overlay, or floating hover), leaving docked sidebars open. */
  dismiss: () => void
  surfaceRef: React.RefObject<HTMLDivElement | null>
  hoverTriggerHandlers: SidebarHoverTriggerHandlers
  panelHoverHandlers: SidebarHoverPanelHandlers
  latchFloatingShrink: () => void
  finishFloatingShrink: () => void
}

type SurfaceMode = 'docked' | 'floating'

type SidebarPanelContextValue = {
  dragging: boolean
  animateWidth: boolean
  onWidthTransitionEnd: (event: React.TransitionEvent) => void
  handle: React.ReactNode
  surfaceMode: SurfaceMode
  dockingFromFloat: boolean
  surfaceClassName?: string
}

type SidebarShellProps = React.ComponentProps<'div'>

type SidebarRootProps = {
  children?: React.ReactNode
  side?: 'left' | 'right'
  width?: number
  collapsedWidth?: number
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  hoverExpand?: boolean
}

type SidebarPanelProps = {
  resize?: SidebarResize
  children: React.ReactNode
  className?: string
}

const SidebarContext = createContext<SidebarContextValue | null>(null)
const SidebarPanelContext = createContext<SidebarPanelContextValue | null>(null)

const FLOATING_OFFSET_PX = 12
const WIDTH_TRANSITION_TIMEOUT_MS = 240
const DEFAULT_FLOATING_RESERVED_PX = 24

const FLOATING_ENTER_TRANSITION = {
  duration: 0.18,
  ease: [0.2, 0, 0, 1],
} as const

const FLOATING_EXIT_TRANSITION = {
  duration: 0.15,
  ease: [0.4, 0, 1, 1],
} as const

const DOCKED_TRANSITION = {
  duration: 0.2,
  ease: 'easeInOut',
} as const

const COLLAPSED_TRANSITION = {
  duration: 0.15,
  ease: 'easeInOut',
} as const

function useSidebar() {
  const ctx = useContext(SidebarContext)
  if (!ctx) throw new Error('Must be used within SidebarRoot')
  return ctx
}

function useOptionalSidebar() {
  return useContext(SidebarContext)
}

/**
 * Compose example:
 *
 *   <Sidebar side="left" width={64}>
 *     <Sidebar.Panel>
 *       <Sidebar.Collapsed>
 *         <Sidebar.Header className="items-center">...</Sidebar.Header>
 *         <Sidebar.Content className="items-center">...</Sidebar.Content>
 *         <Sidebar.Footer className="items-center">...</Sidebar.Footer>
 *       </Sidebar.Collapsed>
 *       <Sidebar.Expanded>
 *         <Sidebar.Header>...</Sidebar.Header>
 *         <Sidebar.Content>
 *           <Sidebar.Section>...</Sidebar.Section>
 *         </Sidebar.Content>
 *         <Sidebar.Footer>...</Sidebar.Footer>
 *       </Sidebar.Expanded>
 *     </Sidebar.Panel>
 *   </Sidebar>
 *
 * Read state anywhere below the root with `useSidebar()`.
 */
function SidebarShell({ className, children, ...props }: SidebarShellProps) {
  const shellRef = useRef<HTMLDivElement>(null)

  return (
    <SidebarShellProvider shellRef={shellRef}>
      <div ref={shellRef} className={cn('flex flex-row', className)} {...props}>
        {children}
      </div>
    </SidebarShellProvider>
  )
}

function SidebarRoot({
  side = 'left',
  defaultCollapsed = true,
  onCollapsedChange,
  hoverExpand = true,
  width = 64,
  collapsedWidth = SIDEBAR_COLLAPSED_WIDTH,
  children,
}: SidebarRootProps) {
  const isMobile = useBreakpoint(SIDEBAR_MOBILE_BREAKPOINT)
  const shell = useSidebarShell()
  const minExpandedPx = spacingToPx(width)
  const collapsedPx = spacingToPx(collapsedWidth)
  const budget = shell?.getBudget(side, minExpandedPx)
  const canDock = !isMobile && (budget?.canDock ?? true)
  const [initiallySuppressed] = useState(
    () => Boolean(shell && !defaultCollapsed && !canDock),
  )
  const [isOpen, setIsOpen] = useState(!defaultCollapsed && !initiallySuppressed)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const hover = useSidebarHover({
    enabled: !isMobile && hoverExpand,
    isOpen,
    surfaceRef,
  })

  const isDocked = !isMobile && isOpen && canDock
  const isOverlay = !isMobile && isOpen && !canDock
  const { cancel: cancelHover, dismiss: dismissHover, float: floatHover } = hover
  const register = shell?.register
  const unregister = shell?.unregister
  const notifyOpen = shell?.notifyOpen
  const notifyClose = shell?.notifyClose

  const open = useCallback(() => {
    cancelHover()
    setIsOpen(true)
    onCollapsedChange?.(false)
    notifyOpen?.(side)
  }, [cancelHover, onCollapsedChange, notifyOpen, side])

  const reveal = useCallback(() => {
    if (isOpen) return
    if (!isMobile && hoverExpand) floatHover()
    else open()
  }, [isOpen, isMobile, hoverExpand, floatHover, open])

  const close = useCallback(() => {
    cancelHover(true)
    setIsOpen(false)
    onCollapsedChange?.(true)
    notifyClose?.(side)
  }, [cancelHover, onCollapsedChange, notifyClose, side])

  const collapseFromShell = useCallback(
    (persist: boolean) => {
      cancelHover(false)
      setIsOpen(false)
      if (persist) onCollapsedChange?.(true)
    },
    [cancelHover, onCollapsedChange],
  )

  const restoreFromShell = useCallback(() => {
    cancelHover(false)
    setIsOpen(true)
  }, [cancelHover])

  const toggle = useCallback(() => {
    if (isOpen) close()
    else open()
  }, [isOpen, close, open])

  const dismiss = useCallback(() => {
    if (isMobile || isOverlay) close()
    else dismissHover()
  }, [isMobile, isOverlay, close, dismissHover])

  useSidebarOverlayDismiss({
    active: isOverlay,
    surfaceRef,
    onDismiss: close,
  })

  useLayoutEffect(() => {
    if (!register) return
    register(side, {
      open: isOpen,
      minExpandedPx,
      collapsedPx,
      openedAt: 0,
      initiallySuppressed,
      collapse: collapseFromShell,
      restore: restoreFromShell,
    })
  }, [
    register,
    side,
    isOpen,
    minExpandedPx,
    collapsedPx,
    initiallySuppressed,
    collapseFromShell,
    restoreFromShell,
  ])

  useLayoutEffect(() => {
    if (!unregister) return
    return () => unregister(side)
  }, [unregister, side])

  return (
    <SidebarContext.Provider
      value={{
        side,
        isMobile,
        isOpen,
        isDocked,
        isOverlay,
        isFloating: hover.isFloating,
        isExpanded: isOpen || hover.isFloating,
        width,
        collapsedWidth,
        budget,
        toggle,
        open,
        reveal,
        close,
        dismiss,
        surfaceRef,
        hoverTriggerHandlers: hover.triggerHandlers,
        panelHoverHandlers: hover.panelHandlers,
        latchFloatingShrink: hover.latchShrink,
        finishFloatingShrink: hover.finishShrink,
      }}
    >
      {children}
    </SidebarContext.Provider>
  )
}

function getSidebarStyle(
  width: number,
  collapsedWidth: number,
  pixels?: number,
  reservedPx?: number,
): React.CSSProperties {
  const maxWidth = `100vw - ${reservedPx ?? SIDEBAR_MIN_MAIN_WIDTH}px`
  return {
    '--sidebar-width': pixels
      ? `clamp(320px, ${pixels}px, ${maxWidth})`
      : `calc(var(--spacing) * ${width})`,
    '--sidebar-collapsed-width': `calc(var(--spacing) * ${collapsedWidth})`,
    '--sidebar-inset': collapsedWidth > 0
      ? 'calc((var(--sidebar-collapsed-width) - var(--spacing) * 9) / 2)'
      : 'calc(var(--spacing) * 2)',
  } as React.CSSProperties
}

/** Enables a width transition only for deliberate open/close or tab-width changes, not window resizes. */
function useWidthTransition(key: string, disabled: boolean) {
  const [state, setState] = useState({ key, animating: false })

  if (disabled && state.animating) {
    setState({ key, animating: false })
  } else if (state.key !== key) {
    setState({ key, animating: !disabled })
  }

  useEffect(() => {
    if (!state.animating) return
    const timer = setTimeout(() => {
      setState((current) =>
        current.animating ? { ...current, animating: false } : current
      )
    }, WIDTH_TRANSITION_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [state.animating, state.key])

  const onTransitionEnd = useCallback((event: React.TransitionEvent) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'width') {
      return
    }
    setState((current) => current.animating ? { ...current, animating: false } : current)
  }, [])

  return { animating: state.animating && !disabled, onTransitionEnd }
}

function useSurfaceState(
  isDocked: boolean,
  isFloatingOrOverlay: boolean,
  isExpanded: boolean,
) {
  const [state, setState] = useState<{
    mode: SurfaceMode
    dockingFromFloat: boolean
    wasExpanded: boolean
    wasFloating: boolean
  }>({
    mode: isDocked ? 'docked' : 'floating',
    dockingFromFloat: false,
    wasExpanded: isExpanded,
    wasFloating: isFloatingOrOverlay,
  })

  if (state.wasExpanded !== isExpanded || state.wasFloating !== isFloatingOrOverlay) {
    setState({
      mode: isDocked ? 'docked' : isFloatingOrOverlay ? 'floating' : state.mode,
      dockingFromFloat: isDocked && state.wasFloating,
      wasExpanded: isExpanded,
      wasFloating: isFloatingOrOverlay,
    })
  }

  return state
}

function SidebarPanelDesktop({
  resize,
  children,
  className,
}: SidebarPanelProps) {
  const {
    side,
    isOpen,
    isDocked,
    isOverlay,
    isFloating,
    isExpanded,
    width,
    collapsedWidth,
    budget,
    surfaceRef,
    latchFloatingShrink,
    finishFloatingShrink,
  } = useSidebar()
  const floatingOrOverlay = isFloating || isOverlay
  const surfaceState = useSurfaceState(isDocked, floatingOrOverlay, isExpanded)
  const isFloatingSurface = surfaceState.mode === 'floating'
  const reservedPx = isFloatingSurface
    ? (budget?.floatingReservedPx ?? DEFAULT_FLOATING_RESERVED_PX)
    : (budget?.dockedReservedPx ?? SIDEBAR_MIN_MAIN_WIDTH)
  const maxResizePx = isFloatingSurface
    ? (budget?.maxFloatingPx
      ?? Math.max(320, window.innerWidth - DEFAULT_FLOATING_RESERVED_PX))
    : budget?.maxExpandedPx
  const { pixels, dragging, handle } = useSidebarResize(
    side,
    surfaceRef,
    resize,
    maxResizePx,
  )
  const widthTransition = useWidthTransition(
    `${isDocked}:${Boolean(resize)}:${reservedPx}`,
    dragging,
  )
  const defaultWidthPx = spacingToPx(width)
  const desiredWidthPx = resize
    ? Math.max(defaultWidthPx, pixels ?? defaultWidthPx)
    : defaultWidthPx

  useFloatingShrinkLatch({
    active: isFloating && !dragging,
    desiredWidthPx,
    animatingWidth: widthTransition.animating,
    latchShrink: latchFloatingShrink,
    finishShrink: finishFloatingShrink,
  })

  return (
    <div
      data-slot='sidebar-panel'
      data-side={side}
      data-collapsed={!isOpen}
      data-docked={isDocked ? '' : undefined}
      data-overlay={isOverlay ? '' : undefined}
      data-floating={isFloating ? '' : undefined}
      data-surface-mode={surfaceState.mode}
      data-expanded={isExpanded ? '' : undefined}
      data-resizing={dragging ? '' : undefined}
      onTransitionEnd={widthTransition.onTransitionEnd}
      style={getSidebarStyle(
        width,
        collapsedWidth,
        resize ? pixels : undefined,
        reservedPx,
      )}
      className={cn(
        'group/sidebar sticky top-0 h-dvh shrink-0 self-start',
        widthTransition.animating
          && 'transition-[width] duration-200 ease-in-out motion-reduce:transition-none',
        isDocked ? 'w-(--sidebar-width)' : 'w-(--sidebar-collapsed-width)',
        floatingOrOverlay ? 'z-42' : 'z-31',
      )}
    >
      <SidebarPanelContext.Provider
        value={{
          dragging,
          animateWidth: widthTransition.animating,
          onWidthTransitionEnd: widthTransition.onTransitionEnd,
          handle,
          surfaceMode: surfaceState.mode,
          dockingFromFloat: surfaceState.dockingFromFloat,
          surfaceClassName: className,
        }}
      >
        {children}
      </SidebarPanelContext.Provider>
    </div>
  )
}

function SidebarPanelMobile({
  isOpen,
  onClose,
  children,
  className,
}: SidebarPanelProps & {
  isOpen: boolean
  onClose: () => void
}) {
  const { side, width, collapsedWidth } = useSidebar()

  return (
    <Drawer.Root
      direction={side}
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
    >
      <Drawer.Content
        data-slot='sidebar-panel'
        data-collapsed={!isOpen}
        style={getSidebarStyle(width, collapsedWidth)}
        className={cn(
          'flex flex-col pt-6',
          side === 'left'
            ? 'data-[vaul-drawer-direction=left]:w-(--sidebar-width) data-[vaul-drawer-direction=left]:max-w-full data-[vaul-drawer-direction=left]:sm:max-w-(--sidebar-width)'
            : 'data-[vaul-drawer-direction=right]:w-(--sidebar-width) data-[vaul-drawer-direction=right]:max-w-full data-[vaul-drawer-direction=right]:sm:max-w-(--sidebar-width)',
          className,
        )}
      >
        {children}
      </Drawer.Content>
    </Drawer.Root>
  )
}

function SidebarPanel({ children, className, resize }: SidebarPanelProps) {
  const { isMobile, isOpen, close } = useSidebar()

  if (isMobile) {
    return (
      <SidebarPanelMobile isOpen={isOpen} onClose={close} className={className}>
        {children}
      </SidebarPanelMobile>
    )
  }

  return (
    <SidebarPanelDesktop resize={resize} className={className}>
      {children}
    </SidebarPanelDesktop>
  )
}

function SidebarExpanded({ children, className }: React.ComponentProps<'div'>) {
  const {
    side,
    isExpanded,
    isMobile,
    surfaceRef,
    panelHoverHandlers,
  } = useSidebar()
  const panel = useContext(SidebarPanelContext)

  if (isMobile) {
    return (
      <div
        data-slot='sidebar-expanded'
        className={cn('flex h-full w-full flex-col overflow-clip', className)}
      >
        {children}
      </div>
    )
  }

  const isFloatingSurface = panel?.surfaceMode === 'floating'
  const docking = Boolean(panel?.dockingFromFloat && !panel.dragging)
  const animateFloatingWidth = Boolean(
    isFloatingSurface && !docking && panel?.animateWidth,
  )
  const hiddenX = side === 'left' ? -FLOATING_OFFSET_PX : FLOATING_OFFSET_PX
  const animateX = isFloatingSurface && !isExpanded ? hiddenX : 0
  const transition = isFloatingSurface
    ? isExpanded ? FLOATING_ENTER_TRANSITION : FLOATING_EXIT_TRANSITION
    : DOCKED_TRANSITION

  return (
    <motion.div
      ref={surfaceRef}
      data-slot='sidebar-surface'
      inert={!isExpanded}
      initial={false}
      animate={{
        opacity: isExpanded ? 1 : 0,
        x: animateX,
        visibility: isExpanded ? 'visible' : 'hidden',
      }}
      transition={transition}
      onTransitionEnd={animateFloatingWidth
        ? panel?.onWidthTransitionEnd
        : undefined}
      className={cn(
        'bg-m3-surface-container-low absolute z-10 flex flex-col overflow-clip',
        side === 'left' ? 'items-start' : 'items-end',
        !isExpanded && 'pointer-events-none',
        docking
          && 'transition-[inset,border-radius,box-shadow] duration-200 ease-in-out motion-reduce:transition-none',
        animateFloatingWidth
          && 'transition-[width] duration-200 ease-in-out motion-reduce:transition-none',
        isFloatingSurface
          ? cn(
            'top-(--sidebar-floating-top,0.5rem) bottom-2 w-(--sidebar-width) rounded-2xl border shadow-xl',
            side === 'left' ? 'left-2' : 'right-2',
          )
          : cn(
            'inset-y-0 rounded-none border-0',
            panel?.dockingFromFloat ? 'w-(--sidebar-width)' : 'w-full',
            side === 'left' ? 'left-0 border-r' : 'right-0 border-l',
          ),
        panel?.surfaceClassName,
      )}
      {...panelHoverHandlers}
    >
      <div
        data-slot='sidebar-expanded'
        className={cn(
          'relative flex h-full w-(--sidebar-width) max-w-full shrink-0 flex-col overflow-clip',
          docking
            && 'transition-[padding-top] duration-200 ease-in-out motion-reduce:transition-none',
          className,
        )}
      >
        {children}
      </div>
      {isExpanded && panel?.handle}
    </motion.div>
  )
}

function SidebarCollapsed({
  children,
  className,
}: React.ComponentProps<'div'>) {
  const { isExpanded, isMobile, side } = useSidebar()

  if (isMobile) return null

  return (
    <motion.div
      data-slot='sidebar-collapsed'
      inert={isExpanded}
      initial={false}
      animate={{
        opacity: isExpanded ? 0 : 1,
        visibility: isExpanded ? 'hidden' : 'visible',
      }}
      transition={COLLAPSED_TRANSITION}
      className={cn(
        'absolute inset-y-0 z-0 flex w-(--sidebar-collapsed-width) flex-col overflow-clip',
        side === 'right' ? 'right-0' : 'left-0',
        className,
      )}
    >
      {children}
    </motion.div>
  )
}

function SidebarItem({
  children,
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-item'
      className={cn(
        'flex w-full min-w-0 flex-col py-1 first:pt-(--sidebar-inset,0.5rem) last:pb-(--sidebar-inset,0.5rem)',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}

function SidebarLabel({ children, className }: React.ComponentProps<'div'>) {
  return (
    <Sidebar.Item
      data-slot='sidebar-label'
      className={cn('font-bold md:px-4', className)}
    >
      {children}
    </Sidebar.Item>
  )
}

type SidebarToggleProps =
  & React.ComponentProps<'div'>
  & Pick<RippleButtonProps, 'variant' | 'size'>

function SidebarToggle({
  variant = 'stealth',
  size = 'icon',
  className,
  ...props
}: SidebarToggleProps) {
  const { toggle, isMobile, side, isOpen, hoverTriggerHandlers } = useSidebar()

  if (isMobile) return null

  return (
    <Sidebar.Item {...props} data-slot='sidebar-toggle' className='w-auto'>
      <RippleButton
        onClick={toggle}
        aria-label={side === 'left' ? 'Toggle sessions' : 'Toggle session details'}
        aria-expanded={isOpen}
        variant={variant}
        size={size}
        className={className}
        {...hoverTriggerHandlers}
      >
        {side === 'left' ? <PanelLeftIcon /> : <PanelRightIcon />}
      </RippleButton>
    </Sidebar.Item>
  )
}

function SidebarSection({
  label,
  children,
  className,
  ...props
}: CollapsibleRootProps & {
  label?: string
}) {
  return (
    <Collapsible
      defaultOpen
      className={cn('flex flex-col', className)}
      {...props}
    >
      <Collapsible.Trigger className='bg-m3-surface-container mx-0 w-full shrink-0 overflow-hidden border-x-0! font-bold whitespace-nowrap'>
        {label}
      </Collapsible.Trigger>
      <Collapsible.Content
        className={cn('flex flex-col gap-2 px-0', className)}
      >
        {children}
      </Collapsible.Content>
    </Collapsible>
  )
}

function SidebarHeader({ children, className }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-header'
      className={cn('flex w-full flex-col gap-2 px-(--sidebar-inset,0.5rem)', className)}
    >
      {children}
    </div>
  )
}

type SidebarContentProps = SidebarPanelProps & { scrollable?: boolean }

function SidebarContent({
  children,
  className,
  scrollable = true,
}: SidebarContentProps) {
  if (scrollable) {
    return (
      <OverlayScrollArea
        data-slot='sidebar-content'
        className='w-full flex-1'
        contentClassName={cn('flex flex-col py-2', className)}
      >
        {children}
      </OverlayScrollArea>
    )
  }

  return (
    <div
      data-slot='sidebar-content'
      className={cn(
        'flex min-h-0 w-full flex-1 flex-col overflow-clip py-2',
        className,
      )}
    >
      {children}
    </div>
  )
}

function SidebarFooter({ children, className }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-footer'
      className={cn(
        'mt-auto flex w-full flex-col gap-2 px-(--sidebar-inset,0.5rem) pb-(--sidebar-inset,0.5rem)',
        className,
      )}
    >
      {children}
    </div>
  )
}

export const Sidebar = Object.assign(SidebarRoot, {
  Shell: SidebarShell,
  Panel: SidebarPanel,
  Collapsed: SidebarCollapsed,
  Expanded: SidebarExpanded,
  Header: SidebarHeader,
  Content: SidebarContent,
  Footer: SidebarFooter,
  Item: SidebarItem,
  Label: SidebarLabel,
  Toggle: SidebarToggle,
  Section: SidebarSection,
})

export { useOptionalSidebar, useSidebar }

export type { SidebarContentProps, SidebarRootProps, SidebarShellProps }
