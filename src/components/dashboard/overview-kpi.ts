/**
 * Data for the Home KPI module (Net worth, Income, Spent, Saved). Pure; no React, no SQL.
 *
 * Net worth plots recorded snapshots only (`selectSummaryVisual`); it never borrows the current
 * valuation or the composition as a trend. Income, Spent, and Saved are month bars from the
 * dashboard trend, which is already converted into one currency; when that conversion or the
 * source is not complete the tab says so and draws nothing. Nothing here adds currencies.
 */
import type { KpiFigure, KpiPoint, KpiSeries } from '@/components/charts/kpi-chart-model'
import type { NetWorthPeriod } from './overview-account-comparison-helpers'
import type { SummaryVisual } from './overview-summary-visual'

export type CashFlowMeasure = 'income' | 'expenses' | 'net'

export interface OverviewCashFlowMonth {
  /** `YYYY-MM`. */
  readonly key: string
  readonly income: number
  readonly expenses: number
  readonly net: number
}

export interface OverviewCashFlow {
  /** Month to date, in `currency`; null when the source or its conversion is not complete. */
  readonly current: {
    readonly currency: string
    readonly income: number
    readonly expenses: number
  } | null
  /** Why `current` or `months` cannot be shown. */
  readonly unavailableReason?: string
  /** Oldest first, ending with the current month. */
  readonly months: readonly OverviewCashFlowMonth[]
  /** Every month is converted into `current.currency` with complete evidence. */
  readonly monthsComplete: boolean
  /** `YYYY-MM-DD`: the last day the current month covers. */
  readonly today: string
}

/** Ranges the KPI's range control offers. `ytd` stays reachable from the History view. */
export const SUMMARY_RANGES = [
  'month',
  '3m',
  '6m',
  '1y',
  'all',
] as const satisfies readonly NetWorthPeriod[]

const RANGE_MONTHS: Record<Exclude<NetWorthPeriod, 'ytd' | 'all'>, number> = {
  month: 1,
  '3m': 3,
  '6m': 6,
  '1y': 12,
}

/** The trend months a range covers. The trend holds twelve months, so `all` stops there. */
export function cashFlowMonthsInRange(
  months: readonly OverviewCashFlowMonth[],
  period: NetWorthPeriod
): OverviewCashFlowMonth[] {
  if (months.length === 0) return []
  if (period === 'all') return [...months]
  if (period === 'ytd') {
    const year = months[months.length - 1].key.slice(0, 4)
    return months.filter((month) => month.key.startsWith(year))
  }
  return months.slice(-RANGE_MONTHS[period])
}

export function cashFlowFigure(cashFlow: OverviewCashFlow, measure: CashFlowMeasure): KpiFigure {
  const { current } = cashFlow
  if (!current) {
    return { status: 'incomplete', reason: cashFlow.unavailableReason ?? '' }
  }
  const centavos =
    measure === 'income'
      ? current.income
      : measure === 'expenses'
        ? current.expenses
        : current.income - current.expenses
  if (!Number.isSafeInteger(centavos)) return { status: 'unavailable' }
  return { status: 'amounts', amounts: [{ currency: current.currency, centavos }] }
}

/** Month bars in the cash-flow currency. Months with nothing recorded draw no bar. */
export function cashFlowSeries(
  cashFlow: OverviewCashFlow,
  measure: CashFlowMeasure,
  period: NetWorthPeriod,
  text: { caption: string; emptyText: string }
): KpiSeries {
  const base = {
    shape: 'bars',
    unit: 'money',
    granularity: 'month',
    caption: text.caption,
    emptyText: text.emptyText,
  } as const
  const { current } = cashFlow
  if (!current || !cashFlow.monthsComplete) {
    return {
      ...base,
      state: { status: 'incomplete', reason: cashFlow.unavailableReason ?? '' },
      byCurrency: [],
    }
  }
  const months = cashFlowMonthsInRange(cashFlow.months, period)
  const points: KpiPoint[] = months
    .filter((month) => month[measure] !== 0)
    .map((month) => ({ date: `${month.key}-01`, value: month[measure] }))
  return {
    ...base,
    state: { status: 'ready' },
    window: months.length > 0 ? { start: `${months[0].key}-01`, end: cashFlow.today } : undefined,
    byCurrency: points.length > 0 ? [{ currency: current.currency, points }] : [],
  }
}

/** Recorded net worth as a balance series. Loading and unproven history never draw a line. */
export function netWorthSeries(
  visual: SummaryVisual,
  text: { caption: string; emptyText: string; unavailableReason?: string }
): KpiSeries {
  const base = {
    shape: 'balance',
    unit: 'money',
    caption: text.caption,
    emptyText: text.emptyText,
  } as const
  switch (visual.kind) {
    case 'line':
      return {
        ...base,
        state: { status: 'ready' },
        byCurrency: [
          {
            currency: visual.currency,
            points: visual.points.map((point) => ({ date: point.date, value: point.netWorth })),
          },
        ],
      }
    case 'point':
      return {
        ...base,
        state: { status: 'ready' },
        byCurrency: [
          {
            currency: visual.currency,
            points: [{ date: visual.point.date, value: visual.point.netWorth }],
          },
        ],
      }
    case 'plain':
      if (visual.reason === 'history-loading') {
        return { ...base, state: { status: 'loading' }, byCurrency: [] }
      }
      if (visual.reason === 'history-unavailable' || visual.reason === 'one-snapshot') {
        return {
          ...base,
          state: { status: 'unavailable', reason: text.unavailableReason },
          byCurrency: [],
        }
      }
      return { ...base, state: { status: 'ready' }, byCurrency: [] }
    case 'composition':
      return { ...base, state: { status: 'ready' }, byCurrency: [] }
  }
}

/** Recorded change across the plotted snapshots; null unless a line is drawn. */
export function netWorthRecordedChange(
  visual: SummaryVisual
): { readonly delta: number; readonly since: string; readonly currency: string } | null {
  if (visual.kind !== 'line') return null
  const first = visual.points[0]
  const last = visual.points[visual.points.length - 1]
  const delta = last.netWorth - first.netWorth
  return Number.isSafeInteger(delta)
    ? { delta, since: first.date, currency: visual.currency }
    : null
}
