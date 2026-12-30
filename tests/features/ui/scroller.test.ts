import { ElementScrollTarget } from '@/lib/scroll-target'
import { Scroller } from '@/lib/scroller'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()

let scroller: Scroller
let content: HTMLDivElement
let scrollHeight: number
let clientHeight: number
let mutate: () => void
let resize: () => void
let intersect: () => void
let scrollFrame: FrameRequestCallback | null
let restore: () => void

function flushScrollFrame(timestamp = performance.now()) {
  const frame = scrollFrame
  scrollFrame = null
  frame?.(timestamp)
}

function mockContentObservers() {
  const originalMutation = globalThis.MutationObserver
  const originalResize = globalThis.ResizeObserver
  globalThis.MutationObserver = class {
    constructor(callback: MutationCallback) {
      mutate = () => callback([], this)
    }
    observe() {}
    disconnect() {}
    takeRecords = () => []
  }
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      resize = () => callback([], this)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  return () => {
    globalThis.MutationObserver = originalMutation
    globalThis.ResizeObserver = originalResize
  }
}

function mockIntersectionObserver() {
  const original = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback) {
      intersect = () =>
        callback([{ isIntersecting: true } as IntersectionObserverEntry], this)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords = () => []
    root = null
    rootMargin = ''
    scrollMargin = ''
    thresholds = [0]
  }
  return () => {
    globalThis.IntersectionObserver = original
  }
}

function mockScrollObservers() {
  const restoreContent = mockContentObservers()
  const restoreIntersection = mockIntersectionObserver()
  const animation = spyOn(
    globalThis,
    'requestAnimationFrame',
  ).mockImplementation((callback) => {
    scrollFrame = callback
    return 1
  })
  const cancel = spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(
    () => {
      scrollFrame = null
    },
  )
  return () => {
    restoreContent()
    restoreIntersection()
    animation.mockRestore()
    cancel.mockRestore()
  }
}

beforeEach(async () => {
  content = document.createElement('div')
  scrollHeight = 2000
  clientHeight = 800
  scrollFrame = null
  Object.defineProperties(content, {
    scrollHeight: { get: () => scrollHeight },
    clientHeight: { get: () => clientHeight },
  })
  restore = mockScrollObservers()
  scroller = new Scroller({ bottomInset: 200 })
  scroller.setElements(
    new ElementScrollTarget(content),
    content,
    document.createElement('div'),
  )
  scroller.setReady(true)
  await Promise.resolve()
})

afterEach(() => {
  scroller.dispose()
  restore()
})

describe('streaming scroll holds', () => {
  test.each(['mutation', 'resize'] as const)(
    'expanding thinking and scrolling stays put on the next %s before sentinel observation',
    (event) => {
      scroller.holdPosition()
      scroller.shiftInProgress = true
      scrollHeight += 1000
      scroller.shiftInProgress = false
      content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      content.scrollTop = 900
      scrollHeight += 20
      if (event === 'mutation') mutate()
      else resize()
      expect(content.scrollTop).toBe(900)
      expect(scroller.autoScrolling).toBe(false)
    },
  )

  test('scrolling up before sentinel observation cancels the initial snap', () => {
    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 900
    scrollHeight += 20
    mutate()
    expect(content.scrollTop).toBe(900)
  })

  test('holding after sentinel observation still blocks streamed growth', async () => {
    intersect()
    await Promise.resolve()
    scroller.holdPosition()
    content.scrollTop = 900
    scrollHeight += 20
    mutate()
    expect(content.scrollTop).toBe(900)
    expect(scroller.autoScrolling).toBe(false)
  })
})

describe('following streamed output', () => {
  test('anchors the bottom while following through a transcript expansion', async () => {
    scroller.keepFollowingOnLayout = true
    intersect()
    await Promise.resolve()

    const trigger = document.createElement('button')
    trigger.setAttribute('aria-expanded', 'false')
    content.append(trigger)
    trigger.addEventListener('click', () => scroller.holdLayoutPosition())
    scrollHeight += 120
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointerup'))
    trigger.click()
    scrollHeight += 120
    const hold = scroller.syncLayoutPosition()
    expect(hold?.aborted).toBe(false)
    scrollHeight += 120
    resize()
    expect(content.scrollTop).toBe(1560)
    expect(scroller.coordinator.kind).toBe('follow')

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    expect(hold?.aborted).toBe(true)
  })

  test('holds the top for reading when requested during follow', async () => {
    scroller.keepFollowingOnLayout = true
    intersect()
    await Promise.resolve()

    scroller.holdLayoutPosition('top')
    scrollHeight += 240
    resize()

    expect(content.scrollTop).toBe(1200)
    expect(scroller.autoScrolling).toBe(false)
  })

  test('compensates shrink remeasurement until the user scrolls away', async () => {
    intersect()
    await Promise.resolve()

    scrollHeight -= 200
    content.scrollTop = 1000
    resize()
    scrollHeight += 160
    resize()
    expect(content.scrollTop).toBe(1160)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 1060
    scrollHeight += 80
    resize()
    expect(content.scrollTop).toBe(1060)
    expect(scroller.autoScrolling).toBe(false)
  })

  test('keeps following after an extra downward wheel event at the bottom', async () => {
    scroller.setImmediate(true)
    intersect()
    await Promise.resolve()

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 }))
    content.scrollTop = 900
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(false)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 300 }))
    content.scrollTop = 1200
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(true)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))
    scrollHeight += 240
    resize()
    scrollFrame?.(performance.now())

    expect(scroller.autoScrolling).toBe(true)
    expect(content.scrollTop).toBe(1440)
  })

  test('resumes paused follow on downward wheel input at the bottom without movement', () => {
    scroller.holdPosition()
    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))
    expect(scroller.autoScrolling).toBe(true)
  })

  test('keeps follow paused during a reveal near the bottom', () => {
    content.scrollTop = 1000
    content.dispatchEvent(new Event('scroll'))
    scroller.holdPosition()

    content.scrollTop = 1150
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(false)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }))
    content.scrollTop = 1200
    content.dispatchEvent(new Event('scroll'))
    expect(scroller.autoScrolling).toBe(true)
  })

  test('parks animation frames at the bottom and wakes on content, layout, and viewport changes', async () => {
    scroller.setImmediate(true)
    intersect()
    await Promise.resolve()

    // Initial frame sees distance === 0 and parks without scheduling another rAF
    expect(scrollFrame).not.toBeNull()
    flushScrollFrame()
    expect(scrollFrame).toBeNull()
    expect(scroller.autoScrolling).toBe(true)

    // Unrelated DOM mutation without height growth does not schedule an idle frame
    mutate()
    expect(scrollFrame).toBeNull()

    // Content growth wakes follow, advances to bottom, and parks again
    scrollHeight += 240
    resize()
    expect(scrollFrame).not.toBeNull()
    flushScrollFrame()
    expect(content.scrollTop).toBe(1440)
    expect(scrollFrame).toBeNull()

    // Virtual row height commit wakes parked follow
    scrollHeight += 120
    scroller.syncLayoutPosition()
    expect(scrollFrame).not.toBeNull()
    flushScrollFrame()
    expect(content.scrollTop).toBe(1560)
    expect(scrollFrame).toBeNull()

    // Viewport shrink wakes parked follow even when scrollHeight is unchanged
    clientHeight = 600
    resize()
    expect(scrollFrame).not.toBeNull()
    flushScrollFrame()
    expect(content.scrollTop).toBe(1760)
    expect(scrollFrame).toBeNull()
  })

  test('parks conditional follow at bottom and wakes when new content arrives', async () => {
    scroller.setImmediate(true)
    intersect()
    await Promise.resolve()
    flushScrollFrame()

    let ready = false
    let settled = false
    scroller.onSettle = () => {
      settled = true
    }
    scroller.scrollUntilCondition(() => ready)

    // Parks at bottom when the stop condition is not met yet
    flushScrollFrame()
    expect(scrollFrame).toBeNull()
    expect(settled).toBe(false)
    expect(scroller.autoScrolling).toBe(true)

    // New content wakes conditional follow and settles once the condition passes
    scrollHeight += 200
    ready = true
    resize()
    expect(scrollFrame).not.toBeNull()
    flushScrollFrame()
    expect(settled).toBe(true)
    expect(scroller.autoScrolling).toBe(false)
    expect(scrollFrame).toBeNull()
  })

  test('scrollToBottom(false) keeps following smoothly instead of snapping', async () => {
    intersect()
    await Promise.resolve()
    flushScrollFrame()
    expect(scrollFrame).toBeNull()

    scrollHeight += 200
    scroller.scrollToBottom(false)
    expect(content.scrollTop).toBe(1200)
    expect(scrollFrame).not.toBeNull()

    flushScrollFrame()
    expect(content.scrollTop).toBeGreaterThan(1200)
    expect(content.scrollTop).toBeLessThan(1400)
    expect(scroller.autoScrolling).toBe(true)
  })

  test('scrollToBottom(false) resumes smooth follow after interruption or layout hold', () => {
    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 1000
    scroller.holdLayoutPosition()
    expect(scroller.coordinator.kind).toBe('layout')

    scrollHeight += 120
    scroller.scrollToBottom(false)
    expect(content.scrollTop).toBe(1000)
    expect(scroller.coordinator.kind).toBe('follow')
    expect(scroller.autoScrolling).toBe(true)
    expect(scrollFrame).not.toBeNull()

    flushScrollFrame()
    expect(content.scrollTop).toBeGreaterThan(1000)
    expect(content.scrollTop).toBeLessThan(1320)
  })

  test.each(['idle', 'following'] as const)(
    'scrollToBottom(false) ignores stale pre-follow scroll events (%s) and still stops on later upward scrolls',
    (mode) => {
      content.scrollTop = 1200
      content.dispatchEvent(new Event('scroll'))
      if (mode === 'idle') {
        scroller.coordinator.begin('restore')
        expect(scroller.autoScrolling).toBe(false)
      } else {
        expect(scroller.autoScrolling).toBe(true)
      }

      // Simulate a scroll-up whose async scroll event fires after follow begins
      content.scrollTop = 900
      scrollHeight += 120
      scroller.scrollToBottom(false)
      content.dispatchEvent(new Event('scroll'))

      expect(scroller.autoScrolling).toBe(true)
      flushScrollFrame()
      expect(content.scrollTop).toBeGreaterThan(900)

      // A real upward scroll after follow starts must still release follow
      content.scrollTop = 850
      content.dispatchEvent(new Event('scroll'))
      expect(scroller.autoScrolling).toBe(false)
    },
  )

  test('steps follow animation from rAF timestamps and caps recovery after a dropped frame', async () => {
    intersect()
    await Promise.resolve()
    flushScrollFrame(100)

    scrollHeight += 300
    scroller.scrollToBottom(false)

    // Steady 60Hz vsync timestamps produce monotonic, decreasing steps
    // even if a dropped frame jumps 80ms forward.
    const steps: number[] = []
    let prev = content.scrollTop
    for (const ts of [100, 116.67, 196.67, 213.34, 230.01]) {
      flushScrollFrame(ts)
      steps.push(content.scrollTop - prev)
      prev = content.scrollTop
    }

    // Recovery frame (196.67) is capped at 24ms * 1.2px/ms = 28.8px, not 50ms * 1.2px/ms = 60px
    expect(steps[2]).toBeLessThanOrEqual(29)
    // Subsequent 60Hz frame keeps gliding cleanly without collapsing to a tiny step
    expect(steps[3]).toBeGreaterThan(15)
    expect(steps[4]).toBeGreaterThan(10)
  })

  test('accumulates subpixel steps across integer-rounding targets until reaching bottom', async () => {
    let roundedTop = 1200
    Object.defineProperty(content, 'scrollTop', {
      get: () => roundedTop,
      set: (value: number) => {
        roundedTop = Math.round(value)
      },
      configurable: true,
    })

    intersect()
    await Promise.resolve()
    flushScrollFrame(100)

    // Small 5px growth at 120Hz (dt = 8.33ms, each step < 0.5px) must still converge smoothly
    scrollHeight += 5
    scroller.scrollToBottom(false)

    let ts = 100
    let frames = 0
    while (scrollFrame && frames < 40) {
      ts += 8.33
      flushScrollFrame(ts)
      frames++
    }

    expect(roundedTop).toBe(1205)
    expect(scrollFrame).toBeNull()
    expect(frames).toBeGreaterThan(5)
    expect(frames).toBeLessThan(20)
  })
})

describe('pagination scroll holds', () => {
  test.each(['sentinel', 'movement', 'queued-follow'] as const)(
    'does not replace pagination ownership when triggered by %s',
    async (trigger) => {
      if (trigger === 'queued-follow') scroller.unlockScroll(true)
      scroller.shiftInProgress = true
      const current = scroller.coordinator.checkpoint()

      if (trigger === 'sentinel') intersect()
      if (trigger === 'movement') {
        content.scrollTop = 1100
        content.dispatchEvent(new Event('scroll'))
        content.scrollTop = 1200
        content.dispatchEvent(new Event('scroll'))
      }
      await Promise.resolve()

      expect(scroller.autoScrolling).toBe(false)
      expect(current()).toBe(true)
      expect(content.scrollTop).toBe(1200)
    },
  )
})

describe('collapsing layout ownership', () => {
  test('a user toggle supersedes an in-progress scroll restore', () => {
    const restore = scroller.coordinator.begin('restore')!
    scroller.holdLayoutPosition()

    expect(restore.isCurrent()).toBe(false)
    expect(scroller.coordinator.kind).toBe('layout')
    expect(content.style.overflowAnchor).toBe('none')
  })

  test('restores the offset after temporary shrinkage and releases on user input', () => {
    scroller.keepFollowingOnLayout = true
    content.scrollTop = 1000
    scroller.holdLayoutPosition()
    expect(scroller.coordinator.kind).toBe('layout')
    expect(content.style.overflowAnchor).toBe('none')

    scrollHeight = 700
    content.scrollTop = 0
    resize()
    expect(content.scrollTop).toBe(0)

    scrollHeight = 2000
    mutate()
    expect(content.scrollTop).toBe(1000)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 900
    scrollHeight += 200
    resize()
    expect(content.scrollTop).toBe(900)
    expect(scroller.coordinator.kind).toBeNull()
    expect(content.style.overflowAnchor).toBe('')
  })

  test('holds the bottom through growth, a second toggle, and shrinkage', () => {
    scroller.holdLayoutPosition()
    scrollHeight += 100
    const first = scroller.syncLayoutPosition()
    expect(first?.aborted).toBe(false)
    scrollHeight += 100
    scroller.holdLayoutPosition()
    expect(first?.aborted).toBe(true)
    resize()
    expect(content.scrollTop).toBe(1400)

    scrollHeight -= 100
    mutate()
    expect(content.scrollTop).toBe(1300)

    content.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    content.scrollTop = 1100
    scrollHeight += 200
    resize()
    expect(content.scrollTop).toBe(1100)
    expect(scroller.coordinator.kind).toBeNull()
  })

  test('supports holding the top at the bottom for inline editing', () => {
    scroller.holdLayoutPosition('top')
    scrollHeight += 200
    resize()
    expect(content.scrollTop).toBe(1200)
  })
})

describe('bottom navigation ownership', () => {
  test.each(['mutation', 'resize'] as const)(
    'compensates late content growth before the next frame on %s',
    (event) => {
      scroller.coordinator.begin('navigate', { edge: 'bottom' })
      scroller.scrollToBottom(true)
      scrollHeight += 320
      if (event === 'mutation') mutate()
      else resize()
      expect(content.scrollTop).toBe(1520)
      expect(scroller.coordinator.exclusive).toBe(true)
    },
  )

  test.each([true, false])(
    'keeps anchoring disabled throughout immediate navigation when follow is %s',
    (enabled) => {
      scroller.enabled = enabled
      const operation = scroller.coordinator.begin('navigate', {
        edge: 'bottom',
      })!
      scroller.scrollToBottom(true)
      expect(content.scrollTop).toBe(1200)
      expect(content.style.overflowAnchor).toBe('none')

      scrollHeight += 200
      scroller.scrollToBottom(true)
      expect(content.scrollTop).toBe(1400)
      expect(scroller.coordinator.exclusive).toBe(true)

      operation.finish()
      scroller.unlockScroll(true)
      expect(scroller.coordinator.exclusive).toBe(false)
    },
  )

  test.each([-100, 100])(
    'wheel input (%d) releases exclusive navigation and browser anchoring',
    (deltaY) => {
      const operation = scroller.coordinator.begin('navigate', {
        edge: 'bottom',
      })!
      scroller.scrollToBottom(true)
      content.dispatchEvent(new WheelEvent('wheel', { deltaY }))
      expect(operation.isCurrent()).toBe(false)
      expect(scroller.coordinator.exclusive).toBe(false)
      expect(content.style.overflowAnchor).toBe('')
      expect(scroller.autoScrolling).toBe(false)
    },
  )
})

describe('keyboard bottom compensation', () => {
  test.each([true, false])(
    'keeps the tail visible when follow is %s',
    (enabled) => {
      scroller.enabled = enabled
      scrollHeight += 300
      scroller.setBottomInset(500)
      expect(content.scrollTop).toBe(1500)
    },
  )

  test('preserves a position earlier in history', () => {
    content.scrollTop = 600
    scrollHeight += 300
    scroller.setBottomInset(500)
    expect(content.scrollTop).toBe(600)
  })

  test('does not compensate twice when the browser already scrolled', () => {
    scrollHeight += 300
    content.scrollTop = 1500
    scroller.setBottomInset(500)
    expect(content.scrollTop).toBe(1500)
  })

  test('honors an explicit hold near the bottom', () => {
    scroller.holdPosition()
    scrollHeight += 300
    scroller.setBottomInset(500)
    expect(content.scrollTop).toBe(1200)
  })
})
