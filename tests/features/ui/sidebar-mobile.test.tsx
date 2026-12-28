/// <reference types="bun-types" />
import type * as SidebarTypes from '@/components/ui/sidebar'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupDom } from '~/tests/setup/dom'

setupDom()

type SidebarCtx = ReturnType<typeof SidebarTypes.useSidebar>

let sidebar: typeof SidebarTypes

beforeAll(async () => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  sidebar = await import('@/components/ui/sidebar')
})

const MOBILE_WIDTH = 375
const DESKTOP_WIDTH = 1024

type ChangeListener = (event: { matches: boolean }) => void

type MediaShim = {
  readonly matches: boolean
  addEventListener: (type: string, listener: ChangeListener) => void
  removeEventListener: (type: string, listener: ChangeListener) => void
}

let notifyBreakpoints: () => void = () => {}

beforeEach(() => {
  const original = window.matchMedia.bind(window)
  const shims = new Map<string, MediaShim & { listeners: Set<ChangeListener> }>()

  window.matchMedia = ((query: string) => {
    const existing = shims.get(query)
    if (existing) return existing

    const listeners = new Set<ChangeListener>()
    const shim: MediaShim & { listeners: Set<ChangeListener> } = {
      get matches() {
        return original(query).matches
      },
      addEventListener: (_type, listener) => listeners.add(listener),
      removeEventListener: (_type, listener) => listeners.delete(listener),
      listeners,
    }
    shims.set(query, shim)
    return shim
  }) as unknown as typeof window.matchMedia

  notifyBreakpoints = () => {
    for (const shim of shims.values()) {
      const event = { matches: shim.matches }
      for (const listener of [...shim.listeners]) listener(event)
    }
  }
})

type SidebarSnapshot = {
  isOpen: boolean
  isFloating: boolean
  isExpanded: boolean
  isMobile: boolean
}

function Probe({ onCtx }: { onCtx: (ctx: SidebarCtx) => void }) {
  const ctx = sidebar.useSidebar()
  onCtx(ctx)
  return (
    <div data-testid='probe'>
      {JSON.stringify({
        isOpen: ctx.isOpen,
        isFloating: ctx.isFloating,
        isExpanded: ctx.isExpanded,
        isMobile: ctx.isMobile,
      })}
    </div>
  )
}

function mountSidebar(defaultCollapsed = true): {
  getCtx: () => SidebarCtx
  readState: () => SidebarSnapshot
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)

  let captured: SidebarCtx | null = null
  const readState = () =>
    JSON.parse(
      container.querySelector('[data-testid="probe"]')?.textContent ?? '{}',
    ) as SidebarSnapshot

  act(() => {
    root.render(
      <sidebar.Sidebar side='left' defaultCollapsed={defaultCollapsed}>
        <Probe onCtx={(ctx) => (captured = ctx)} />
      </sidebar.Sidebar>,
    )
  })

  activeRoot = root
  return { getCtx: () => captured as SidebarCtx, readState }
}

let activeRoot: Root | null = null

function setViewport(width: number) {
  const happyDOM = (
    window as unknown as {
      happyDOM?: { setViewport: (options: { width: number }) => void }
    }
  ).happyDOM
  happyDOM?.setViewport({ width })
  notifyBreakpoints()
}

describe('sidebar expand and dismiss lifecycle', () => {
  afterEach(() => {
    const root = activeRoot
    if (root) act(() => root.unmount())
    activeRoot = null
    document.body.innerHTML = ''
  })

  test('dismiss closes an open drawer on mobile', () => {
    setViewport(MOBILE_WIDTH)
    const m = mountSidebar(false)

    expect(m.readState()).toEqual({
      isOpen: true,
      isFloating: false,
      isExpanded: true,
      isMobile: true,
    })

    act(() => {
      m.getCtx().dismiss()
    })
    expect(m.readState().isOpen).toBe(false)
    expect(m.readState().isExpanded).toBe(false)
  })

  test('desktop expanded sidebar stays open on dismiss until toggled closed', () => {
    setViewport(DESKTOP_WIDTH)
    const m = mountSidebar(false)

    expect(m.readState()).toEqual({
      isOpen: true,
      isFloating: false,
      isExpanded: true,
      isMobile: false,
    })

    act(() => {
      m.getCtx().dismiss()
    })
    expect(m.readState().isOpen).toBe(true)

    act(() => {
      m.getCtx().toggle()
    })
    expect(m.readState().isOpen).toBe(false)
    expect(m.readState().isExpanded).toBe(false)
  })

  test('shrinking an expanded desktop sidebar to mobile lets dismiss close it', () => {
    setViewport(DESKTOP_WIDTH)
    const m = mountSidebar(false)
    expect(m.readState().isMobile).toBe(false)

    act(() => {
      setViewport(MOBILE_WIDTH)
    })
    expect(m.readState()).toEqual({
      isOpen: true,
      isFloating: false,
      isExpanded: true,
      isMobile: true,
    })

    act(() => {
      m.getCtx().dismiss()
    })
    expect(m.readState().isOpen).toBe(false)
  })
})
