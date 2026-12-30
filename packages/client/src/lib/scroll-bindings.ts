import { observeScrollContent, observeScrollInput, observeScrollMovement, type ScrollMovement } from './scroll-observers'
import { patchWindowScroll, type ScrollTarget, WindowScrollTarget } from './scroll-target'

const suppressors = new Set<() => boolean>()

type ScrollCallbacks = {
  ownsScroll(): boolean
  deferMutation(): boolean
  intersect(): void
  content(heightShrank?: boolean): void
  viewportResize(): void
  movement(value: ScrollMovement): void
  start(target: EventTarget | null): void
  end(): void
  direction(value: 1 | -1): void
}

/** Owns DOM subscriptions and removes them together when the scroller detaches. */
export class ScrollBindings {
  private intersection: IntersectionObserver | null = null
  private markMovementBaselineStale: () => void
  private syncMovementBaselineIfStale: () => void
  private cleanups: Array<() => void>

  constructor(
    private target: ScrollTarget,
    content: HTMLElement,
    private sentinel: HTMLElement,
    bottomInset: number,
    private callbacks: ScrollCallbacks,
  ) {
    if (target instanceof WindowScrollTarget) {
      patchWindowScroll(suppressors)
      suppressors.add(callbacks.ownsScroll)
    }
    this.setBottomInset(bottomInset)
    const movement = observeScrollMovement(target, callbacks.movement)
    this.markMovementBaselineStale = movement.markStale
    this.syncMovementBaselineIfStale = movement.syncIfStale
    this.cleanups = [
      observeScrollContent(
        target,
        content,
        sentinel,
        callbacks.content,
        callbacks.viewportResize,
        callbacks.deferMutation,
      ),
      movement.dispose,
      observeScrollInput(target, callbacks),
    ]
    if (target instanceof WindowScrollTarget) {
      const onResize = () => callbacks.viewportResize()
      window.addEventListener('resize', onResize, { passive: true })
      this.cleanups.push(() => window.removeEventListener('resize', onResize))
    }
  }

  /** Marks movement tracking stale so queued pre-follow scroll events
   * resync on delivery instead of reading as upward movement. */
  syncMovement() {
    this.markMovementBaselineStale()
  }

  /** Completes a deferred movement baseline sync once layout is clean. */
  flushMovementSync() {
    this.syncMovementBaselineIfStale()
  }

  setBottomInset(px: number) {
    this.intersection?.disconnect()
    this.intersection = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) this.callbacks.intersect()
      },
      {
        root: this.target.intersectionRoot(),
        rootMargin: `0px 0px ${-px}px 0px`,
        threshold: 0,
      },
    )
    this.intersection.observe(this.sentinel)
  }

  dispose() {
    suppressors.delete(this.callbacks.ownsScroll)
    this.intersection?.disconnect()
    this.intersection = null
    for (const cleanup of this.cleanups.splice(0)) cleanup()
  }
}
