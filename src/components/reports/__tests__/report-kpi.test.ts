import { describe, expect, it } from 'vitest'
import { projectScopedReport, resolveReportWindow } from '@shikin/finance-core'
import { fixtureWindow, scopedFixture } from '@/test/scoped-fixture'
import {
  monthlyPoints,
  reportKpiTabs,
  reportSeriesGranularity,
} from '@/components/reports/report-kpi'

const reason = (key: string) => `reason:${key}`

function report(basis: 'gross_cashflow' | 'net_consumption') {
  const snapshot = scopedFixture()
  return projectScopedReport({
    dataset: snapshot.dataset,
    scope: {},
    currency: 'MXN',
    window: resolveReportWindow(fixtureWindow),
    basis,
    groupBy: 'none',
  })
}

function lastSum(points: readonly { value: number }[]) {
  return points.reduce((sum, point) => sum + point.value, 0)
}

describe('reportSeriesGranularity', () => {
  it('plots days up to 92 days and months beyond', () => {
    expect(reportSeriesGranularity({ start: '2026-01-01', end: '2026-04-02' })).toBe('day')
    expect(reportSeriesGranularity({ start: '2026-01-01', end: '2026-04-03' })).toBe('month')
  })
})

describe('monthlyPoints', () => {
  it('sums days into month buckets dated on the 1st, in order', () => {
    expect(
      monthlyPoints([
        { date: '2026-02-03', value: 5 },
        { date: '2026-01-31', value: 2 },
        { date: '2026-01-02', value: 3 },
      ])
    ).toEqual([
      { date: '2026-01-01', value: 5 },
      { date: '2026-02-01', value: 5 },
    ])
  })

  it('refuses a sum that is not a safe integer instead of rounding it', () => {
    expect(
      monthlyPoints([
        { date: '2026-01-01', value: Number.MAX_SAFE_INTEGER },
        { date: '2026-01-02', value: 1 },
      ])
    ).toBeNull()
  })
})

describe('reportKpiTabs', () => {
  it('gives gross Spending, Income and Net whose series sum to the totals', () => {
    const result = report('gross_cashflow')
    expect(result.complete).toBe(true)
    const tabs = reportKpiTabs(result, reason)
    expect(tabs.map((tab) => [tab.id, tab.tone])).toEqual([
      ['spending', 'plain'],
      ['income', 'income'],
      ['net', 'plain'],
    ])
    const expense = result.totals.expenseCentavos!
    const income = result.totals.incomeCentavos!
    const expected = { spending: expense, income, net: income - expense }
    for (const tab of tabs) {
      const total = expected[tab.id as keyof typeof expected]
      expect(tab.figure).toEqual({
        status: 'amounts',
        amounts: [{ currency: 'MXN', centavos: total }],
      })
      expect(tab.series.state).toEqual({ status: 'ready' })
      expect(tab.series.window).toEqual({ start: result.window.start, end: result.window.end })
      // A measure with no allocations has no line; never a fabricated zero series.
      expect(tab.series.byCurrency.every((entry) => entry.currency === 'MXN')).toBe(true)
      expect(lastSum(tab.series.byCurrency.flatMap((entry) => entry.points))).toBe(total)
    }
  })

  it('says why an incomplete net result has no figure or line, never 0', () => {
    const result = report('net_consumption')
    expect(result.complete).toBe(false)
    const tabs = reportKpiTabs(result, reason)
    expect(tabs.map((tab) => tab.id)).toEqual(['consumption', 'earnedIncome'])
    for (const tab of tabs) {
      expect(tab.figure).toEqual({ status: 'incomplete', reason: 'reason:report' })
      expect(tab.series.state).toEqual({ status: 'incomplete', reason: 'reason:report' })
      expect(tab.series.byCurrency).toEqual([])
    }
  })
})
