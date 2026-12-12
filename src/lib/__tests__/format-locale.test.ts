import { describe, expect, it } from 'vitest'
import { currencyFormat, dateTimeFormat, formatLocale, numberFormat } from '@/lib/format-locale'

describe('formatLocale', () => {
  it('writes every Spanish the Mexican way and keeps English as asked', () => {
    expect(['es', 'es-ES', 'es-MX', 'es-AR', 'ES'].map(formatLocale)).toEqual([
      'es-MX',
      'es-MX',
      'es-MX',
      'es-MX',
      'es-MX',
    ])
    expect(formatLocale({ language: 'es-ES', resolvedLanguage: 'es' })).toBe('es-MX')
    expect(formatLocale({ language: 'en-GB', resolvedLanguage: 'en' })).toBe('en-GB')
    expect(formatLocale({ language: 'fr', resolvedLanguage: 'en' })).toBe('en')
  })

  it('falls back to English for a missing or invalid language', () => {
    expect([undefined, null, '', '  ', 'invalid!'].map(formatLocale)).toEqual([
      'en',
      'en',
      'en',
      'en',
      'en',
    ])
  })
})

describe('negative figures', () => {
  it('start with the true minus sign in money, numbers and percents, in either language', () => {
    for (const locale of ['en', 'es']) {
      expect(numberFormat(locale).format(-1234.5)).toBe('\u22121,234.5')
      expect(numberFormat(locale, { style: 'percent' }).format(-0.1429)).toBe('\u221214%')
      expect(currencyFormat(locale, 'USD').format(-5)).toMatch(/^\u2212/)
      expect(currencyFormat(locale, 'USD').formatToParts(-5)[0]).toEqual({
        type: 'minusSign',
        value: '\u2212',
      })
    }
    expect(numberFormat('en').format(1234.5)).toBe('1,234.5')
  })
})

describe('Spanish formats', () => {
  it('groups thousands with a comma, including four-digit numbers, and marks decimals with a point', () => {
    expect(numberFormat('es', { minimumFractionDigits: 2 }).format(9409.6)).toBe('9,409.60')
    expect(numberFormat('es', { style: 'percent', maximumFractionDigits: 2 }).format(0.3039)).toBe(
      '30.39%'
    )
  })

  it('writes dates the Mexican way', () => {
    const day = new Date('2026-09-03T00:00:00Z')
    expect(
      dateTimeFormat('es', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(day)
    ).toBe('3 sep 2026')
  })

  it('keeps the ISO code after the figure in every part of a money amount', () => {
    const format = currencyFormat('es-ES', 'MXN')
    expect(format.format(-1234.5)).toBe('−1,234.50\u00a0MXN')
    const parts = format.formatToParts(-1234.5)
    expect(parts[parts.length - 1]).toEqual({ type: 'currency', value: 'MXN' })
    expect(currencyFormat('es', 'USD', { currencyDisplay: 'narrowSymbol' }).format(9409.6)).toBe(
      '9,409.60\u00a0USD'
    )
  })

  it('leaves English money as Intl writes it', () => {
    expect(currencyFormat('en', 'USD').format(9409.6)).toBe('$9,409.60')
    expect(currencyFormat('en', 'MXN').format(-1234.5)).toBe('−MX$1,234.50')
  })
})
