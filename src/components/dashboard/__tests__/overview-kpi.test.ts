import { describe, expect, it } from 'vitest'
import { cashFlowSeries, type OverviewCashFlow } from '@/components/dashboard/overview-kpi'
import type { KpiSeries } from '@/components/charts/kpi-chart-model'

const text = {
  caption: 'caption',
  emptyText: 'nothing at all',
  emptyMeasureText: 'nothing for this measure',
}

function cashFlow(months: OverviewCashFlow['months']): OverviewCashFlow {
  return {
    current: { currency: 'USD', income: 0, expenses: 0 },
    months,
    monthsComplete: true,
    today: '2026-03-15',
  }
}

const points = (series: KpiSeries) =>
  series.byCurrency.flatMap((entry) => entry.points.map((point) => [point.date, point.value]))

describe('cashFlowSeries', () => {
  it('keeps a break-even month in the saved series instead of calling it empty', () => {
    const series = cashFlowSeries(
      cashFlow([
        { key: '2026-01', income: 100_000, expenses: 100_000, net: 0 },
        { key: '2026-02', income: 0, expenses: 0, net: 0 },
        { key: '2026-03', income: 50_000, expenses: 20_000, net: 30_000 },
      ]),
      'net',
      text
    )

    expect(points(series)).toEqual([
      ['2026-01-01', 0],
      ['2026-03-01', 30_000],
    ])
  })

  it('says which measure is empty when the other one has activity', () => {
    const months = [{ key: '2026-03', income: 0, expenses: 20_000, net: -20_000 }]

    const income = cashFlowSeries(cashFlow(months), 'income', text)
    expect(points(income)).toEqual([])
    expect(income.emptyText).toBe('nothing for this measure')

    const spent = cashFlowSeries(cashFlow(months), 'expenses', text)
    expect(points(spent)).toEqual([['2026-03-01', 20_000]])
  })

  it('uses the general empty text only when nothing at all was recorded', () => {
    const series = cashFlowSeries(
      cashFlow([{ key: '2026-03', income: 0, expenses: 0, net: 0 }]),
      'net',
      text
    )

    expect(points(series)).toEqual([])
    expect(series.emptyText).toBe('nothing at all')
  })
})
