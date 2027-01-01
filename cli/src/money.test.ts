import { describe, expect, it } from 'vitest'
import { formatMoney } from './money.js'

describe('CLI money text', () => {
  it('keeps stored fractions in zero-decimal currencies', () => {
    expect(formatMoney(49, 'JPY')).toBe('¥0.49')
    expect(formatMoney(1234, 'JPY')).toBe('¥12.34')
    expect(formatMoney(123400, 'JPY')).toBe('¥1,234')
    expect(formatMoney(1250, 'USD')).toBe('$12.50')
  })

  it('writes asset codes after the figure instead of throwing', () => {
    expect(formatMoney(1201, 'USDT')).toBe('12.01 USDT')
    expect(formatMoney(-50, 'USDT')).toBe('-0.50 USDT')
  })
})

it('formats the last centavo exactly in both directions', () => {
  expect(formatMoney(Number.MAX_SAFE_INTEGER, 'USD')).toBe('$90,071,992,547,409.91')
  expect(formatMoney(Number.MIN_SAFE_INTEGER, 'USDT')).toBe('-90,071,992,547,409.91 USDT')
})
