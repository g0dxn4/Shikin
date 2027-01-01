/// <reference lib="es2023.intl" />

import { isIsoCurrencyCode, moneyFractionDigits } from '@shikin/finance-core'
import { decimalFromCentavos, decimalFromNumber } from '@shikin/finance-core/valuation'

/**
 * Nearest centavo of the decimal the number was written as (1.005 is 1.01, although the binary
 * float times 100 is 100.4999…). Halves round toward +Infinity, as Math.round does: -1.005 is -1.00.
 */
export function toCentavos(amount: number): number {
  // Below half a centavo is 0; this also keeps 1e-50 clear of the decimal parser's scale limit.
  if (Math.abs(amount) < 0.005) return 0
  const [, minus, whole, fraction = ''] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(decimalFromNumber(amount))!
  // Canonical digits have no trailing zeros: past the cents, '5' is exactly half and anything
  // sorting after it is more than half.
  const rest = fraction.slice(2)
  const magnitude =
    Number(whole + fraction.slice(0, 2).padEnd(2, '0')) +
    (rest > '5' || (rest === '5' && !minus) ? 1 : 0)
  return minus && magnitude !== 0 ? -magnitude : magnitude
}

/**
 * Refusal for an entered positive amount under half a centavo, which would otherwise store or
 * apply as 0.00. Omitted amounts pass; 0.005 is accepted as 0.01.
 */
export function belowOneCentavoFailure(amounts: readonly (number | undefined)[]) {
  return amounts.some((amount) => amount !== undefined && toCentavos(amount) === 0)
    ? {
        success: false as const,
        reason: 'amount_below_one_centavo',
        message:
          'Amount must be at least 0.01 after rounding to the nearest centavo. No changes were written.',
      }
    : null
}

export function fromCentavos(centavos: number): number {
  return centavos / 100
}

/**
 * Money text from stored integer centavos. Keeps every stored fraction (JPY 12.34 is not ¥12) and
 * writes non-ISO asset codes (USDT) after the figure instead of handing them to Intl as currencies.
 */
export function formatMoney(centavos: number, currency: string): string {
  const amount = Number.isSafeInteger(centavos)
    ? (decimalFromCentavos(centavos) as `${number}`)
    : fromCentavos(centavos)
  if (!isIsoCurrencyCode(currency)) {
    const figure = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount)
    return `${figure} ${currency}`
  }
  const digits = moneyFractionDigits(centavos, currency)
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount)
}
