import type { TFunction } from 'i18next'
import type { DisplayBudget } from '@/components/budgets/use-budget-display'
import type { BudgetPeriodGroup } from '@/components/budgets/budget-kpi-model'
import { budgetUsageVisual } from '@/components/budgets/budget-visual-model'
import { formatMoney } from '@/lib/money'

export interface BudgetTableSection {
  group: BudgetPeriodGroup
  plans: DisplayBudget[]
}

/** Groups in model order; plans inside a group by usage, most used first. */
export function budgetTableSections(
  groups: readonly BudgetPeriodGroup[],
  budgets: readonly DisplayBudget[]
): BudgetTableSection[] {
  const byId = new Map(budgets.map((budget) => [budget.id, budget]))
  return groups.map((group) => ({
    group,
    plans: group.plans
      .flatMap((plan) => byId.get(plan.id) ?? [])
      .sort((a, b) => (budgetUsageVisual(b).percent ?? -1) - (budgetUsageVisual(a).percent ?? -1)),
  }))
}

export function budgetMoney(value: number | null | undefined, currency: string): string {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? formatMoney(value, currency)
    : '—'
}

export function categoryMarkColor(color: string | null | undefined): string {
  if (!color || color === 'var(--muted-foreground)') return 'var(--color-muted-foreground)'
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color
  if (/^var\(--color-[a-z0-9-]+\)$/i.test(color)) return color
  return 'var(--color-muted-foreground)'
}

/** The plan's full reading for assistive technology: usage, money and status in one sentence. */
export function budgetUsageLabel(t: TFunction<'budgets'>, budget: DisplayBudget): string {
  const visual = budgetUsageVisual(budget)
  const currency = budget.currency
  const values = {
    name: budget.name,
    category: budget.categoryName || t('scoped.allCategories'),
    spent: budgetMoney(budget.spent, currency),
    limit: budgetMoney(budget.limitCentavos, currency),
    remaining: budgetMoney(budget.remaining, currency),
  }
  if (!visual.filled) return t('visual.unfilledLabel', values)
  if (visual.status === 'overBudget') {
    return t('visual.overLabel', {
      ...values,
      percent: visual.percent,
      status: t('status.overBudget'),
    })
  }
  return t('visual.filledLabel', {
    ...values,
    percent: visual.percent,
    status: t(`status.${visual.status === 'unavailable' ? 'safe' : visual.status}`),
  })
}

/** `Nov 1 – 29` in the reader's language; plan dates are calendar dates, so read them as UTC. */
export function formatBudgetDateRange(start: string, end: string, locale: string): string {
  const format = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const from = new Date(`${start}T00:00:00Z`)
  const to = new Date(`${end}T00:00:00Z`)
  return start === end ? format.format(from) : format.formatRange(from, to)
}
