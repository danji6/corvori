import { followDelta, ScrollFrameLoop } from './scroll-animation'
import { preserveLayoutPosition } from './scroll-layout'
import type { ScrollTarget } from './scroll-target'

type FollowOptions = {
  target(): ScrollTarget | null
  running(): boolean
  conditional(): boolean
  settleCondition(): boolean
  canIdle(): boolean
  release(): void
  beforeScroll?: () => void
  immediate(): boolean
  rate: number
  speed: number
}

/** Caps recovery step after a dropped frame so scroll never teleports forward. */
const MAX_FOLLOW_DT_MS = 24

/** Runs follow animation while the scroll policy retains ownership. */
export class FollowAnimation {
  private loop = new ScrollFrameLoop()
  private lastTime = 0
  private position: number | null = null
  private moving = false
  private seeking = false
  private layoutPosition: ReturnType<typeof preserveLayoutPosition> | null = null // prettier-ignore

  constructor(private options: FollowOptions) {}

  /** True while gliding or waiting for the first frame of an explicit scroll-to-bottom. */
  get animating() {
    return this.loop.active && (this.moving || this.seeking)
  }

  start(seeking = false) {
    this.lastTime = 0
    this.position = null
    this.moving = false
    this.seeking = seeking
    this.loop.start(this.tick)
  }

  /** Resumes the parked frame loop when content or viewport geometry changes. */
  wake(force = false, seeking = false) {
    if (this.loop.active) {
      if (seeking) this.seeking = true
      return
    }
    if (!this.options.running()) return
    const target = this.options.target()
    if (!target) return
    if (!force && !this.options.conditional()) {
      const bottom = Math.max(
        0,
        target.getScrollHeight() - target.getClientHeight(),
      )
      if (bottom - target.getScrollTop() <= 0.5) return
    }
    this.lastTime = 0
    this.position = null
    this.moving = false
    this.seeking = seeking
    this.loop.start(this.tick)
  }

  cancel() {
    this.layoutPosition?.cancel()
    this.loop.cancel()
    this.position = null
    this.moving = false
    this.seeking = false
  }

  /** Keeps a clamped tail aligned while a shrink is remeasured. */
  syncLayout(heightShrank = false) {
    if (this.layoutPosition) return this.layoutPosition.restore()
    const target = this.options.target()
    if (!target || !heightShrank) return

    const distance = target.getScrollHeight()
      - target.getClientHeight()
      - target.getScrollTop()
    if (distance > 1) return

    this.holdBottomThroughLayout()
  }

  /** Pins the tail through a layout transition while follow retains ownership. */
  holdBottomThroughLayout(pending?: () => boolean) {
    const target = this.options.target()
    if (!target) return

    this.layoutPosition?.cancel()
    this.layoutPosition = preserveLayoutPosition(target, {
      anchor: 'bottom',
      pending,
      done: () => {
        this.layoutPosition = null
        this.wake(true)
      },
    })
    return this.layoutPosition.cancel
  }

  private idle() {
    if (!this.options.conditional() && !this.options.canIdle()) {
      this.options.release()
      return
    }
    this.lastTime = 0
    this.position = null
    this.moving = false
    this.seeking = false
  }

  private tick = (now: number) => {
    this.seeking = false
    const target = this.options.target()
    if (!target || !this.options.running()) {
      this.options.release()
      return
    }
    const bottom = Math.max(
      0,
      target.getScrollHeight() - target.getClientHeight(),
    )
    const actual = target.getScrollTop()
    // Keep subpixel position across integer-rounding browsers; resync on external jumps.
    if (this.position === null || Math.abs(actual - this.position) > 1.5) {
      this.position = actual
    }
    const distance = bottom - this.position
    if (distance <= 0.5) {
      if (bottom - actual > 0) target.setScrollTop(bottom)
      if (this.options.settleCondition()) return
      this.idle()
      return
    }
    this.moving = distance > 1
    this.advance(target, distance, now)
    if (this.options.settleCondition()) return
    if (this.position >= bottom - 0.5) {
      target.setScrollTop(bottom)
      this.idle()
      return
    }
    this.loop.next()
  }

  private advance(target: ScrollTarget, distance: number, now: number) {
    const rawDt = this.lastTime ? now - this.lastTime : 16
    const dt = rawDt > 0 ? Math.min(rawDt, MAX_FOLLOW_DT_MS) : 16
    this.lastTime = now
    const delta = followDelta(
      distance,
      target.getClientHeight(),
      dt,
      this.options.rate,
      this.options.speed,
      this.options.immediate() || document.visibilityState === 'hidden',
    )
    this.position = (this.position ?? target.getScrollTop()) + delta
    this.options.beforeScroll?.()
    target.setScrollTop(this.position)
  }
}
