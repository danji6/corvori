const HEADER_LINE = 24
const AVATAR_CENTER = 28
const AVATAR_GAP = 16

/** Minimum avatar size. */
export const AVATAR_MIN = 32
/**
 * Maximum avatar size. Kept at most twice AVATAR_CENTER or it would leak onto
 * the message above.
 */
export const AVATAR_MAX = AVATAR_CENTER * 2

const clampSize = (size: number) =>
  Math.min(AVATAR_MAX, Math.max(AVATAR_MIN, Math.round(size / 2) * 2))

const gutterFor = (size: number) => clampSize(size) + AVATAR_GAP

/** Width of the message column. */
export const columnWidth = (chatWidth: number, unit: '%' | 'cqw') => `min(
    100${unit} - var(--chat-rail-edge-clearance, 0px) - var(--chat-rail-clearance, 0px),
    min(95${unit}, ${chatWidth}px - var(--spacing)*36) - var(--spacing)*6
  )`

/** Right margin keeping the column centered on wide panes and clear of the rail. */
export const columnRightMargin = (chatWidth: number, unit: '%' | 'cqw' = '%') =>
  `max((100${unit} - ${
    columnWidth(chatWidth, unit)
  }) / 2, var(--chat-rail-clearance, 0px))`

/** Space on the left of the message text (used for gutter headroom and selection). */
export const columnMargin = (chatWidth: number) =>
  `calc(100cqw - ${columnWidth(chatWidth, 'cqw')} - ${
    columnRightMargin(chatWidth, 'cqw')
  })`

/** The avatar's size and offsets as ratios of the gutter. */
export const avatarVars = (size: number) => {
  const px = clampSize(size)
  const gutter = gutterFor(px)
  return {
    '--avatar-size': `${px}px`,
    '--avatar-gutter-size': `${gutter}px`,
    '--avatar-lift': `${(px - HEADER_LINE) / gutter}`,
    '--avatar-drop': `${(AVATAR_CENTER - px / 2) / gutter}`,
  }
}
