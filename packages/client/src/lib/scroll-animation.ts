/** Minimum follow speed (px/ms) so the ease-out tail finishes cleanly at any refresh rate. */
const MIN_FOLLOW_SPEED_PX_PER_MS = 0.05

/** Owns animation frames and prevents canceled callbacks from restarting a loop. */
export class ScrollFrameLoop {
  private frame: number | null = null
  private generation = 0
  private callback: ((now: number) => void) | null = null

  get active() {
    return this.frame !== null
  }

  start(callback: (now: number) => void) {
    this.cancel()
    this.callback = callback
    this.next()
  }

  next() {
    const generation = this.generation
    this.frame = requestAnimationFrame((now) => {
      this.frame = null
      if (generation === this.generation) this.callback?.(now)
    })
  }

  cancel() {
    this.generation++
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    this.callback = null
  }
}

/** Calculates the exponential follow step, bounded by min and max speed. */
export function followDelta(
  distance: number,
  viewport: number,
  dt: number,
  rate: number,
  speed: number,
  immediate: boolean,
): number {
  if (immediate || distance > viewport * 2) return distance
  const eased = Math.min(distance * (1 - Math.exp(-rate * dt)), speed * dt)
  const floor = Math.min(distance, MIN_FOLLOW_SPEED_PX_PER_MS * dt)
  return Math.max(eased, floor)
}
