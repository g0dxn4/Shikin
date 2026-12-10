/// <reference lib="es2023.intl" />

import { isIsoCurrencyCode, moneyFractionDigits } from '@shikin/finance-core'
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

/**
 * Money in the interface language from stored integer centavos. Keeps every stored fraction
 * (JPY 12.34 is not ¥12) and writes non-ISO asset codes (USDT) after the figure, since Intl
 * accepts only ISO codes as currencies.
 */
export function formatMoney(centavos: Money, currency: string, locale: string): string {
  if (!isIsoCurrencyCode(currency)) return `${assetFigure(centavos, locale)} ${currency}`
  const digits = moneyFractionDigits(centavos, currency)
  return currencyFormat(locale, currency, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number.isSafeInteger(centavos) ? exactDecimal(centavos) : fromCentavos(centavos))
}

function assetFigure(centavos: Money, locale: string): string {
  return numberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    Number.isSafeInteger(centavos) ? exactDecimal(centavos) : fromCentavos(centavos)
  )
}

/** Intl formats a decimal string exactly, including where dividing by 100 would lose a centavo. */
function exactDecimal(centavos: Money): `${number}` {
  const major = Math.trunc(Math.abs(centavos) / 100)
  const minor = Math.abs(centavos % 100)
  return `${centavos < 0 ? '-' : ''}${major}.${String(minor).padStart(2, '0')}` as `${number}`
}

/** Format an exact stored centavo amount in its own denomination; no denomination shows a dash. */
export function formatNativeMoney(
  centavos: Money,
  currency: string | null,
  locale: string,
  assetCode: 'inline' | 'separate' = 'inline'
): string {
  if (!Number.isSafeInteger(centavos) || !currency?.trim()) return '—'
  if (assetCode === 'separate' && !isIsoCurrencyCode(currency)) return assetFigure(centavos, locale)
  return formatMoney(centavos, currency, locale)
}

/** Add two money amounts safely (avoids floating point) */
export function addMoney(a: Money, b: Money): Money {
  return a + b
}

/** Subtract two money amounts safely */
export function subtractMoney(a: Money, b: Money): Money {
  return a - b
}
