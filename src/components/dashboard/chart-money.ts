import { currencyFormat } from '@/lib/format-locale'
import { fromCentavos } from '@/lib/money'
import { axisLabelWidth, readAxisFontSize } from '@/lib/type-scale'

/** Space between the longest tick label and the plot. */
const AXIS_LABEL_GUTTER_PX = 10

/**
 * Compact axis label for values stored in centavos ("$165K", "165 k MXN" in Spanish). Tooltips
 * should keep using formatMoney.
 */
export function formatCompactChartMoney(
  centavos: number,
  currency: string,
  locale: string
): string {
  return currencyFormat(locale, currency, {
    currencyDisplay: 'narrowSymbol',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(fromCentavos(centavos))
}

/**
 * Y-axis width for compact money ticks at the current axis text size. Pass the values the
 * domain spans (minimum, maximum, zero); recharts' rounded ticks stay within one glyph of them.
 */
export function compactMoneyAxisWidth(
  values: readonly number[],
  currency: string,
  locale: string
): number {
  const labels = values
    .filter((value) => Number.isFinite(value))
    .map((value) => formatCompactChartMoney(value, currency, locale))
  return axisLabelWidth(labels, readAxisFontSize()) + AXIS_LABEL_GUTTER_PX
}
