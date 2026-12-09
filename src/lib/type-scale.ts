/**
 * Runtime reads of the type scale declared in `src/styles/globals.css` (`@theme`).
 *
 * Chart code that measures text (Y-axis widths, tick spacing) must follow the active text step
 * instead of assuming a pixel size, so changing the step stays a one-block edit in `@theme`.
 */

/** CSS custom property for chart tick labels (`.recharts-cartesian-axis-tick-labels text`). */
const AXIS_TEXT_TOKEN = '--text-axis'

/** The M step's axis size; used when no stylesheet is loaded (unit tests, detached documents). */
const AXIS_TEXT_FALLBACK_PX = 13

/** Average advance of a tabular digit or currency glyph in the native sans, in em. */
const TABULAR_GLYPH_EM = 0.6

function rootFontSizePx(root: HTMLElement): number {
  const size = Number.parseFloat(getComputedStyle(root).fontSize)
  return Number.isFinite(size) && size > 0 ? size : 16
}

/** Resolves a `px`, `rem` or unitless length token to pixels; anything else returns null. */
function lengthToPx(value: string, root: HTMLElement): number | null {
  const match = value.trim().match(/^(\d*\.?\d+)(px|rem)?$/)
  if (!match) return null
  const amount = Number.parseFloat(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  return match[2] === 'rem' ? amount * rootFontSizePx(root) : amount
}

/** The computed chart-axis text size in pixels, read from `--text-axis` on the document root. */
export function readAxisFontSize(root: HTMLElement = document.documentElement): number {
  const token = getComputedStyle(root).getPropertyValue(AXIS_TEXT_TOKEN)
  return lengthToPx(token, root) ?? AXIS_TEXT_FALLBACK_PX
}

/** Width in whole pixels that the longest label needs at `fontSizePx`; 0 when there are none. */
export function axisLabelWidth(labels: readonly string[], fontSizePx: number): number {
  const longest = labels.reduce((max, label) => Math.max(max, label.length), 0)
  return Math.ceil(longest * fontSizePx * TABULAR_GLYPH_EM)
}
