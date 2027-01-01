import { describe, expect, it } from 'vitest'
import {
  goalFundingPercent,
  goalMonthlyCentavos,
  goalProgressPercent,
  sumGoalCentavos,
} from './goals'

describe('goalFundingPercent', () => {
  it('rounds centavo ties once and preserves excess funding', () => {
    expect(goalFundingPercent(0, 0)).toBe(0)
    for (let saved = 0; saved <= 400; saved++) {
      expect(goalFundingPercent(saved, 200)).toBe(Math.ceil(saved / 2))
    }
  })
})

describe('goalProgressPercent', () => {
  it('rounds every half percent up but reserves 100 for completion', () => {
    // At a target of 200 each centavo is exactly half a percentage point.
    for (let saved = 0; saved < 200; saved++) {
      const nearest = Math.ceil(saved / 2)
      expect(goalProgressPercent(saved, 200), `${saved} of 200`).toBe(Math.min(99, nearest))
    }
    expect(goalProgressPercent(200, 200)).toBe(100)
    expect(goalProgressPercent(201, 200)).toBe(100)
  })

  it('distinguishes 32.5% from one centavo below it near the safe integer limit', () => {
    const unit = Math.floor(Number.MAX_SAFE_INTEGER / 200)
    expect(goalProgressPercent(65 * unit - 1, 200 * unit)).toBe(32)
    expect(goalProgressPercent(65 * unit, 200 * unit)).toBe(33)
  })

  it('keeps legacy fractional progress renderable without converting it to integer cents', () => {
    expect(goalProgressPercent(3.5, 10)).toBe(35)
  })

  it('reports zero for nonpositive savings or targets', () => {
    expect(goalProgressPercent(-1, 10)).toBe(0)
    expect(goalProgressPercent(10, 0)).toBe(0)
    expect(goalProgressPercent(10, -1)).toBe(0)
  })
})

describe('sumGoalCentavos', () => {
  const max = Number.MAX_SAFE_INTEGER
  const row = (target_amount: number, current_amount: number) => ({ target_amount, current_amount })

  it('adds saved and target centavos separately, including zero and excess savings', () => {
    expect(sumGoalCentavos([])).toEqual({ targetCentavos: 0, savedCentavos: 0 })
    expect(sumGoalCentavos([row(100, 0), row(50, 75)])).toEqual({
      targetCentavos: 150,
      savedCentavos: 75,
    })
  })

  it('allows either total to reach the safe limit but rejects a single centavo beyond it', () => {
    const first = row(max - 2, max - 1)
    expect(sumGoalCentavos([first, row(2, 1)])).toEqual({
      targetCentavos: max,
      savedCentavos: max,
    })
    expect(sumGoalCentavos([first, row(3, 1)])).toBeNull()
    expect(sumGoalCentavos([first, row(2, 2)])).toBeNull()
  })

  it.each([-1, 1.5, NaN, Infinity, max + 1])(
    'rejects invalid centavos (%s) in either field',
    (n) => {
      expect(sumGoalCentavos([row(10, 2), row(n, 1)])).toBeNull()
      expect(sumGoalCentavos([row(10, 2), row(1, n)])).toBeNull()
    }
  )

  it('rejects a zero target even when other goals have positive targets', () => {
    expect(sumGoalCentavos([row(10, 2), row(0, 0)])).toBeNull()
  })
})

describe('goalMonthlyCentavos', () => {
  it('rounds only once across month ends and leap days', () => {
    expect(goalMonthlyCentavos(23, 40, '2028-01-01', '2028-01-18')).toBe(31)
    expect(goalMonthlyCentavos(9, 40, '2028-01-31', '2028-02-29')).toBe(31)
    expect(goalMonthlyCentavos(9, 40, '2028-01-31', '2028-03-31')).toBe(16)
    expect(goalMonthlyCentavos(0, 29, '2028-01-31', '2028-02-28')).toBe(31)
    // March 30 anchors to February 29. The remaining 29 days span 29/30 of that month.
    expect(goalMonthlyCentavos(0, 29, '2028-03-01', '2028-03-30')).toBe(30)
  })

  it('distinguishes no pace, due now and an unrepresentable pace', () => {
    expect(goalMonthlyCentavos(0, 40, '2028-01-01', null)).toBe(0)
    expect(goalMonthlyCentavos(9, 40, '2028-01-01', '2028-01-01')).toBe(31)
    expect(goalMonthlyCentavos(0, Number.MAX_SAFE_INTEGER, '2028-01-01', '2028-01-02')).toBeNull()
  })
})
