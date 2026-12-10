import type { TFunction } from 'i18next'
import type { DisplayBudget } from '@/components/budgets/use-budget-display'
import type { BudgetPeriodTotals } from '@/lib/budget-period-totals'
import { budgetUsageVisual } from '@/components/budgets/budget-visual-model'
import { formatMoney } from '@/lib/money'
import { dateTimeFormat } from '@/lib/format-locale'

export interface BudgetTableSection {
  group: BudgetPeriodTotals
  plans: DisplayBudget[]
}

/** Groups in model order; plans inside a group by usage, most used first. */
export function budgetTableSections(
  groups: readonly BudgetPeriodTotals[],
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

export function budgetMoney(
  value: number | null | undefined,
  currency: string,
  locale: string
): string {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? formatMoney(value, currency, locale)
    : '—'
}

export function categoryMarkColor(color: string | null | undefined): string {
  if (!color || color === 'var(--muted-foreground)') return 'var(--color-muted-foreground)'
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color
  if (/^var\(--color-[a-z0-9-]+\)$/i.test(color)) return color
  return 'var(--color-muted-foreground)'
}

/**
 * What the plan covers, from its normalized scope: no category filter, one category,
 * uncategorized only, several categories, or everything except some.
 */
export function budgetCategoryLabel(t: TFunction<'budgets'>, budget: DisplayBudget): string {
  const scope = budget.result?.scope
  if (!scope) return budget.categoryName || t('scoped.allCategories')
  const { categoryIds, excludeCategoryIds } = scope
  if (categoryIds.length === 0) {
    return excludeCategoryIds.length > 0
      ? t('table.allCategoriesExcept', { count: excludeCategoryIds.length })
      : t('scoped.allCategories')
  }
  if (categoryIds.length > 1) return t('table.categoryCount', { count: categoryIds.length })
  const [only] = categoryIds
  return only === null ? t('scoped.uncategorized') : budget.categoryName || only!
}

/** The plan's full reading for assistive technology: usage, money and status in one sentence. */
export function budgetUsageLabel(
  t: TFunction<'budgets'>,
  budget: DisplayBudget,
  locale: string
): string {
  const visual = budgetUsageVisual(budget)
  const currency = budget.currency
  const values = {
    name: budget.name,
    category: budgetCategoryLabel(t, budget),
    spent: budgetMoney(budget.spent, currency, locale),
    limit: budgetMoney(budget.limitCentavos, currency, locale),
    remaining: budgetMoney(budget.remaining, currency, locale),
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
  const format = dateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const from = new Date(`${start}T00:00:00Z`)
  const to = new Date(`${end}T00:00:00Z`)
  return start === end ? format.format(from) : format.formatRange(from, to)
}
