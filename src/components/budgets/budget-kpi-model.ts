import type { KpiAmount, KpiCurrencySeries } from '@/components/charts/kpi-chart-model'
import { budgetPeriodTotals } from '@/lib/budget-period-totals'
import type { BudgetWithStatus } from '@/stores/budget-store'

/** One currency, measure, plan period and window. Its usage is the union of its plans' allocations. */
export type BudgetPeriodGroup = ReturnType<typeof budgetPeriodTotals>[number]

export type BudgetKpiValue =
  | { status: 'amounts'; amounts: KpiAmount[] }
  | { status: 'incomplete' }
  /** `separate`: no currency has a single group; `notComparable`: the window spans plan periods. */
  | { status: 'unavailable'; reason: 'separate' | 'notComparable' }

export interface BudgetKpiModel {
  /** Every group, main currency first, then currency, period and measure. */
  groups: BudgetPeriodGroup[]
  /** One group per totalled currency. */
  totalled: BudgetPeriodGroup[]
  /** Currencies whose plans span several periods, windows or measures: listed, never totalled. */
  separate: string[]
  spent: BudgetKpiValue
  /**
   * Null unless every totalled group is covered by one plan: independent plans' limits and Left
   * values are not additive, so a group with several plans has no single Left.
   */
  left: BudgetKpiValue | null
  /** The single plan's limit per currency, when `left` is shown and comparable. */
  limits: KpiAmount[] | null
  /** Counts plans, never money. Incomplete when any plan cannot be compared with its limit. */
  over: { status: 'count'; n: number; plans: BudgetWithStatus[] } | { status: 'incomplete' }
  series: {
    status: 'ready' | 'incomplete' | 'unavailable'
    /** Set only when every totalled group shares one window. */
    window?: { start: string; end: string }
    byCurrency: KpiCurrencySeries[]
  }
  /** Shared plan period end of the totalled groups, for "days left". */
  planPeriodEnd: string | null
}

const PERIOD_ORDER = { weekly: 0, monthly: 1, yearly: 2 } as const

function compareGroups(mainCurrency: string | null) {
  return (a: BudgetPeriodGroup, b: BudgetPeriodGroup) =>
    Number(b.currency === mainCurrency) - Number(a.currency === mainCurrency) ||
    a.currency.localeCompare(b.currency) ||
    PERIOD_ORDER[a.period] - PERIOD_ORDER[b.period] ||
    a.basis.localeCompare(b.basis) ||
    a.window.start.localeCompare(b.window.start)
}

function same<T>(values: readonly T[]): T | null {
  return values.length > 0 && values.every((value) => value === values[0]) ? values[0] : null
}

/**
 * KPI figures for the listed plans. Per currency, usage is totalled only when all of that
 * currency's plans share one period, window and measure; overlapping plans are unioned by
 * allocation, never double counted; currencies are never added together.
 */
export function budgetKpiModel(
  budgets: readonly BudgetWithStatus[],
  mainCurrency: string | null
): BudgetKpiModel {
  const groups = budgetPeriodTotals(budgets).sort(compareGroups(mainCurrency))
  const perCurrency = new Map<string, BudgetPeriodGroup[]>()
  for (const group of groups) {
    perCurrency.set(group.currency, [...(perCurrency.get(group.currency) ?? []), group])
  }
  const totalled = groups.filter((group) => perCurrency.get(group.currency)!.length === 1)
  const separate = [...perCurrency.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([currency]) => currency)

  const spent: BudgetKpiValue =
    totalled.length === 0
      ? groups.length === 0
        ? { status: 'amounts', amounts: [] }
        : { status: 'unavailable', reason: 'separate' }
      : totalled.some((group) => group.spentCentavos === null)
        ? { status: 'incomplete' }
        : {
            status: 'amounts',
            amounts: totalled.map((group) => ({
              currency: group.currency,
              centavos: group.spentCentavos!,
            })),
          }

  const singlePlans =
    totalled.length > 0 && totalled.every((group) => group.plans.length === 1)
      ? totalled.map((group) => ({ currency: group.currency, plan: group.plans[0] }))
      : null
  let left: BudgetKpiValue | null = null
  let limits: KpiAmount[] | null = null
  if (singlePlans) {
    if (singlePlans.some(({ plan }) => plan.limitCentavos === null)) {
      left = { status: 'unavailable', reason: 'notComparable' }
    } else if (singlePlans.some(({ plan }) => plan.remainingCentavos === null)) {
      left = { status: 'incomplete' }
    } else {
      left = {
        status: 'amounts',
        amounts: singlePlans.map(({ currency, plan }) => ({
          currency,
          centavos: plan.remainingCentavos!,
        })),
      }
    }
    if (singlePlans.every(({ plan }) => plan.limitCentavos !== null)) {
      limits = singlePlans.map(({ currency, plan }) => ({
        currency,
        centavos: plan.limitCentavos!,
      }))
    }
  }

  const over: BudgetKpiModel['over'] = budgets.some((budget) => budget.remaining === null)
    ? { status: 'incomplete' }
    : {
        status: 'count',
        n: budgets.filter((budget) => budget.remaining! < 0).length,
        plans: budgets
          .filter((budget) => budget.remaining! < 0)
          .sort((a, b) => a.remaining! - b.remaining!),
      }

  const series: BudgetKpiModel['series'] =
    totalled.length === 0
      ? { status: 'unavailable', byCurrency: [] }
      : totalled.some((group) => !group.series.complete)
        ? { status: 'incomplete', byCurrency: [] }
        : {
            status: 'ready',
            byCurrency: totalled.flatMap((group) =>
              group.series.complete ? group.series.byCurrency : []
            ),
          }
  const start = same(totalled.map((group) => group.window.start))
  const end = same(totalled.map((group) => group.window.end))
  if (start !== null && end !== null) series.window = { start, end }

  const planPeriodEnd = same(
    totalled.flatMap((group) =>
      budgets
        .filter((budget) => group.plans.some((plan) => plan.id === budget.id))
        .map((budget) => budget.comparison.planPeriodEnd)
    )
  )

  return { groups, totalled, separate, spent, left, limits, over, series, planPeriodEnd }
}
