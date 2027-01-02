import { WindowScrollTarget } from './scroll-target'

export type ScrollViewportMode = 'window' | 'element'

/** Minimal viewport abstraction shared by window and element-scoped transcript hooks. */
export type ScrollViewport = {
  readonly mode: ScrollViewportMode
  setElement(el: HTMLElement | null): void
  getContainer(): HTMLElement | null
  getScrollTop(): number
  getScrollHeight(): number
  getClientHeight(): number
  getViewportTop(): number
  scrollTo(options: ScrollToOptions): void
  scrollBy(options: ScrollToOptions): void
  /** Scrolls smoothly/instantly through the guarded target (used by tool seeks). */
  scrollToGuarded(options: ScrollToOptions): void // dprint-ignore
  addScrollListener(listener: EventListener, options?: AddEventListenerOptions): () => void
  addResizeListener(listener: () => void): () => void
  query<T extends Element = HTMLElement>(selector: string): T | null
}

const windowTarget = new WindowScrollTarget()

/** Creates a viewport adapter for either document scrolling or an overflow element. */
export function createScrollViewport(
  mode: ScrollViewportMode,
): ScrollViewport {
  if (mode === 'window') {
    return {
      mode,
      setElement: () => {},
      getContainer: () => document.documentElement,
      getScrollTop: () => window.scrollY,
      getScrollHeight: () => document.documentElement.scrollHeight,
      getClientHeight: () => window.innerHeight,
      getViewportTop: () => 0,
      scrollTo: (options) => window.scrollTo(options),
      scrollBy: (options) => window.scrollBy(options),
      scrollToGuarded: (options) => windowTarget.scrollTo(options),
      addScrollListener: (listener, options) => {
        window.addEventListener('scroll', listener, options)
        return () => window.removeEventListener('scroll', listener)
      },
      addResizeListener: (listener) => {
        window.addEventListener('resize', listener)
        return () => window.removeEventListener('resize', listener)
      },
      query: <T extends Element = HTMLElement>(selector: string) =>
        document.querySelector<T>(selector),
    }
  }

  let element: HTMLElement | null = null
  return {
    mode, // dprint-ignore
    setElement: (el) => { element = el },
    getContainer: () => element,
    getScrollTop: () => element?.scrollTop ?? 0,
    getScrollHeight: () => element?.scrollHeight ?? 0,
    getClientHeight: () => element?.clientHeight ?? 0,
    getViewportTop: () => element?.getBoundingClientRect().top ?? 0,
    scrollTo: (options) => element?.scrollTo(options),
    scrollBy: (options) => element?.scrollBy(options),
    scrollToGuarded: (options) => element?.scrollTo(options),
    addScrollListener: (listener, options) => {
      const el = element
      if (!el) return () => {}
      el.addEventListener('scroll', listener, options)
      return () => el.removeEventListener('scroll', listener)
    },
    addResizeListener: (listener) => {
      if (!element) return () => {}
      const observer = new ResizeObserver(() => listener())
      observer.observe(element)
      return () => observer.disconnect()
    },
    query: <T extends Element = HTMLElement>(selector: string) =>
      element?.querySelector<T>(selector) ?? null,
  }
}
