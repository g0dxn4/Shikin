import { isIsoCurrencyCode, moneyFractionDigits } from '@shikin/finance-core'

export function toCentavos(amount: number): number {
  return Math.round(amount * 100)
}

export function fromCentavos(centavos: number): number {
  return centavos / 100
}

/**
 * Money text from stored integer centavos. Keeps every stored fraction (JPY 12.34 is not ¥12) and
 * writes non-ISO asset codes (USDT) after the figure instead of handing them to Intl as currencies.
 */
export function formatMoney(centavos: number, currency: string): string {
  const amount = fromCentavos(centavos)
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
