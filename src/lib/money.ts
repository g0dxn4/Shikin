/// <reference lib="es2023.intl" />

import type { Money } from '@/types/common'
import { currencyFormat, numberFormat } from '@/lib/format-locale'

/** Convert a decimal amount (e.g. 12.50) to centavos (1250) */
export function toCentavos(amount: number): Money {
  return Math.round(amount * 100)
}

/** Convert centavos (1250) to a decimal amount (12.50) */
export function fromCentavos(centavos: Money): number {
  return centavos / 100
}

/** Format centavos as a currency string in the interface language (`formatLocale`). */
export function formatMoney(centavos: Money, currency: string, locale: string): string {
  return currencyFormat(locale, currency).format(fromCentavos(centavos))
}

/** Format an exact stored centavo amount in its own denomination, including non-ISO assets. */
export function formatNativeMoney(
  centavos: Money,
  currency: string | null,
  locale: string,
  assetCode: 'inline' | 'separate' = 'inline'
): string {
  if (!Number.isSafeInteger(centavos) || !currency?.trim()) return '—'
  const major = Math.trunc(Math.abs(centavos) / 100)
  const minor = Math.abs(centavos % 100)
  // Intl can format a decimal string exactly, including when division would lose a centavo.
  const decimal =
    `${centavos < 0 ? '-' : ''}${major}.${String(minor).padStart(2, '0')}` as `${number}`
  if (/^[A-Za-z]{3}$/.test(currency)) {
    const format = currencyFormat(locale, currency)
    if (minor !== 0 && (format.resolvedOptions().maximumFractionDigits ?? 2) < 2) {
      return currencyFormat(locale, currency, { minimumFractionDigits: 2 }).format(decimal)
    }
    return format.format(decimal)
  }
  const display = numberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(decimal)
  return assetCode === 'separate' ? display : `${display} ${currency}`
}

/** Add two money amounts safely (avoids floating point) */
export function addMoney(a: Money, b: Money): Money {
  return a + b
}

/** Subtract two money amounts safely */
export function subtractMoney(a: Money, b: Money): Money {
  return a - b
}
