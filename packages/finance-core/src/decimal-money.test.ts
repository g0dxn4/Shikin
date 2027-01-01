import { describe, expect, it } from 'vitest'
import { centavoPercent } from './decimal-money.js'

describe('signed budget percentages', () => {
  it('rounds positive spending and negative refund ties toward positive infinity', () => {
    for (let amount = -401; amount <= 401; amount++) {
      // Each centavo is exactly half a percentage point.
      expect(centavoPercent(amount, 200)).toBe(Math.round(amount / 2))
    }
  })

  it('distinguishes neighboring centavos at a large half-percent boundary', () => {
    const n = 45_000_000_000_000
    expect(centavoPercent(29 * n - 1, 200 * n)).toBe(14)
    expect(centavoPercent(29 * n, 200 * n)).toBe(15)
    expect(centavoPercent(-29 * n, 200 * n)).toBe(-14)
    expect(centavoPercent(-29 * n - 1, 200 * n)).toBe(-15)
  })
})
