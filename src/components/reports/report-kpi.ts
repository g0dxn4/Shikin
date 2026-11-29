/**
 * Data for the Reports KPI module. Pure; no React, no SQL.
 *
 * Figures are the report's own `totals` in `result.currency`. The dated lines come from
 * `scopedReportSeries(result)`, which buckets the same canonical allocations, so the last running
 * total equals the figure. An incomplete report or series is said, never drawn or shown as 0.
 * Nothing here adds currencies, and there is no previous period: a report window is arbitrary.
 */
import type { ScopedReportResult } from '@shikin/finance-core'
import type { KpiFigure, KpiPoint, KpiSeries } from '@/components/charts/kpi-chart-model'
import { scopedReportSeries } from '@/lib/scoped-report-series'

export type ReportKpiId = 'spending' | 'income' | 'net' | 'consumption' | 'earnedIncome'
export type ReportKpiIncompleteReason = 'report' | 'allocation' | 'overflow'

/** Longer windows plot one bucket per month so a year stays readable. */
export const REPORT_DAILY_LIMIT_DAYS = 92
const DAY_MS = 86_400_000

export interface ReportKpiTabData {
  readonly id: ReportKpiId
  readonly tone: 'plain' | 'income'
  readonly figure: KpiFigure
  /** Raw series fields; `state` carries the reason when it cannot be drawn. */
  readonly series: Pick<KpiSeries, 'state' | 'granularity' | 'window' | 'byCurrency'>
}

export function reportSeriesGranularity(window: {
  readonly start: string
  readonly end: string
}): 'day' | 'month' {
  const days =
    (Date.parse(`${window.end}T00:00:00Z`) - Date.parse(`${window.start}T00:00:00Z`)) / DAY_MS + 1
  return days > REPORT_DAILY_LIMIT_DAYS ? 'month' : 'day'
}

/** Sums daily points into month buckets dated on the 1st; null when a sum is not a safe integer. */
export function monthlyPoints(points: readonly KpiPoint[]): KpiPoint[] | null {
  const months = new Map<string, number>()
  for (const point of points) {
    const key = `${point.date.slice(0, 7)}-01`
    const next = (months.get(key) ?? 0) + point.value
    if (!Number.isSafeInteger(next)) return null
    months.set(key, next)
  }
  return [...months.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([date, value]) => ({ date, value }))
}

function totalFigure(
  amount: number | null,
  currency: string,
  incomplete: string | null
): KpiFigure {
  if (incomplete !== null) return { status: 'incomplete', reason: incomplete }
  if (amount === null || !Number.isSafeInteger(amount)) return { status: 'unavailable' }
  return { status: 'amounts', amounts: [{ currency, centavos: amount }] }
}

function netTotal(income: number | null, expense: number | null): number | null {
  if (income === null || expense === null) return null
  const net = income - expense
  return Number.isSafeInteger(net) ? net : null
}

/**
 * One entry per tab: gross shows Spending, Income, Net; net consumption shows Consumption and
 * Earned income. `reasonText` turns a machine reason into the sentence the tab shows.
 */
export function reportKpiTabs(
  result: ScopedReportResult,
  reasonText: (reason: ReportKpiIncompleteReason) => string
): ReportKpiTabData[] {
  const currency = result.currency
  const totals = result.totals
  const figureReason = result.complete ? null : reasonText('report')
  const series = scopedReportSeries(result)
  const granularity = reportSeriesGranularity(result.window)
  const window = { start: result.window.start, end: result.window.end }

  const seriesFor = (
    byCurrency: readonly { currency: string; points: readonly KpiPoint[] }[] | null
  ): ReportKpiTabData['series'] => {
    if (!series.complete) {
      return {
        state: { status: 'incomplete', reason: reasonText(series.reason) },
        granularity,
        byCurrency: [],
      }
    }
    const entries = []
    for (const entry of byCurrency ?? []) {
      const points = granularity === 'month' ? monthlyPoints(entry.points) : [...entry.points]
      if (points === null) {
        return {
          state: { status: 'incomplete', reason: reasonText('overflow') },
          granularity,
          byCurrency: [],
        }
      }
      entries.push({ currency: entry.currency, points })
    }
    return { state: { status: 'ready' }, granularity, window, byCurrency: entries }
  }

  if (result.basis === 'gross_cashflow') {
    return [
      {
        id: 'spending',
        tone: 'plain',
        figure: totalFigure(totals.expenseCentavos, currency, figureReason),
        series: seriesFor(
          series.complete && series.basis === 'gross_cashflow' ? series.spending : null
        ),
      },
      {
        id: 'income',
        tone: 'income',
        figure: totalFigure(totals.incomeCentavos, currency, figureReason),
        series: seriesFor(
          series.complete && series.basis === 'gross_cashflow' ? series.income : null
        ),
      },
      {
        id: 'net',
        tone: 'plain',
        figure: totalFigure(
          netTotal(totals.incomeCentavos, totals.expenseCentavos),
          currency,
          figureReason
        ),
        series: seriesFor(series.complete && series.basis === 'gross_cashflow' ? series.net : null),
      },
    ]
  }

  return [
    {
      id: 'consumption',
      tone: 'plain',
      figure: totalFigure(totals.consumptionCentavos, currency, figureReason),
      series: seriesFor(
        series.complete && series.basis === 'net_consumption' ? series.consumption : null
      ),
    },
    {
      id: 'earnedIncome',
      tone: 'income',
      figure: totalFigure(totals.earnedIncomeCentavos, currency, figureReason),
      series: seriesFor(
        series.complete && series.basis === 'net_consumption' ? series.earnedIncome : null
      ),
    },
  ]
}
