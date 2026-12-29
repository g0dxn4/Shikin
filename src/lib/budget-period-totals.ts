import { sumScopedCentavos, type ScopedReportAllocation } from '@shikin/finance-core'
import type { BudgetWithStatus } from '@/stores/budget-store'
import { bucketScopedAllocations, type DatedCentavos } from './scoped-report-series'

type PlanTotals = {
  id: string
  limitCentavos: number | null
  spentCentavos: number | null
  remainingCentavos: number | null
  overBudget: boolean | null
  guide: DatedCentavos[]
}

type BudgetSpendSeries =
  | {
      complete: true
      byCurrency: { currency: string; points: DatedCentavos[]; guide?: DatedCentavos[] }[]
    }
  | { complete: false; reason: 'budget' | 'allocation' | 'overflow' }

/** One currency, measure, plan period and window. Its usage is the union of its plans' allocations. */
export type BudgetPeriodTotals = {
  currency: string
  basis: BudgetWithStatus['result']['basis']
  period: BudgetWithStatus['period']
  window: { start: string; end: string }
  spentCentavos: number | null
  overBudgetCount: number | null
  plans: PlanTotals[]
  series: BudgetSpendSeries
}

function planTotals(budget: BudgetWithStatus): PlanTotals {
  const guide: DatedCentavos[] = []
  const { limitCentavos, result, comparison, remaining, spent } = budget
  if (limitCentavos !== null && budget.complete) {
    const planStart = Date.parse(`${comparison.planPeriodStart}T00:00:00Z`)
    const daysThrough = (date: string) =>
      BigInt((Date.parse(`${date}T00:00:00Z`) - planStart) / 86_400_000 + 1)
    const days = daysThrough(comparison.planPeriodEnd)
    for (const date of result.window.start === result.window.end
      ? [result.window.start]
      : [result.window.start, result.window.end]) {
      guide.push({
        date,
        value: Number((BigInt(limitCentavos) * daysThrough(date) + days / 2n) / days),
      })
    }
  }
  return {
    id: budget.id,
    limitCentavos,
    spentCentavos: spent,
    remainingCentavos: remaining,
    overBudget: remaining === null ? null : remaining < 0,
    guide,
  }
}

function periodTotals(budgets: readonly BudgetWithStatus[]): BudgetPeriodTotals {
  const { currency, period, result } = budgets[0]
  const { start, end } = result.window
  const plans = budgets.map(planTotals)
  const group = {
    currency,
    basis: result.basis,
    period,
    window: { start, end },
    plans,
    overBudgetCount: plans.some(({ overBudget }) => overBudget === null)
      ? null
      : plans.filter(({ overBudget }) => overBudget).length,
  }
  const incomplete = (
    reason: Extract<BudgetSpendSeries, { complete: false }>['reason']
  ): BudgetPeriodTotals => ({
    ...group,
    spentCentavos: null,
    series: { complete: false, reason },
  })
  if (budgets.some((budget) => !budget.complete)) return incomplete('budget')

  const unique = new Map<string, ScopedReportAllocation>()
  for (const budget of budgets) {
    for (const allocation of budget.result.allocations) {
      const key = JSON.stringify([allocation.transactionId, allocation.allocationId])
      if (!unique.has(key)) unique.set(key, allocation)
    }
  }
  const series = bucketScopedAllocations(
    unique.values(),
    () => currency,
    (row) => row.amounts[result.budgetUsage.measure]
  )
  if (!series.complete) return incomplete(series.reason)

  const spend = series.byCurrency[0]
  let spentCentavos: number
  try {
    spentCentavos = spend ? sumScopedCentavos(spend.points.map(({ value }) => value)) : 0
  } catch (error) {
    if (error instanceof RangeError) return incomplete('overflow')
    throw error
  }
  // Independent plans' limits and Left values are never added, even if usage can be unioned.
  const guide = plans.length === 1 && plans[0].guide.length ? plans[0].guide : undefined
  return {
    ...group,
    spentCentavos,
    series: {
      complete: true,
      byCurrency: spend ? [guide ? { ...spend, guide } : spend] : [],
    },
  }
}

/** Union comparable usage by transaction and allocation ID. Keep each plan's limit, Left, and pace separate. */
export function budgetPeriodTotals(budgets: readonly BudgetWithStatus[]): BudgetPeriodTotals[] {
  const groups = new Map<string, BudgetWithStatus[]>()
  for (const budget of budgets) {
    const { window, basis } = budget.result
    const key = JSON.stringify([
      budget.currency,
      basis,
      budget.period,
      window.start,
      window.end,
      budget.comparison.planPeriodStart,
      budget.comparison.planPeriodEnd,
    ])
    const group = groups.get(key)
    if (group) group.push(budget)
    else groups.set(key, [budget])
  }
  return [...groups.values()].map(periodTotals)
}
