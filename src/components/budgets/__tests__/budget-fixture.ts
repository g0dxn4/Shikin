import type { DisplayBudget } from '@/components/budgets/use-budget-display'

export interface FixtureAllocation {
  id: string
  date: string
  centavos: number | null
}

/**
 * A projected plan shaped like `projectBudget` output: its own result window, plan period,
 * allocations and contributors, so period totals and the pane read real fields.
 */
export function budgetFixture(
  overrides: Partial<DisplayBudget> & {
    allocations?: FixtureAllocation[]
    window?: { start: string; end: string }
    planPeriod?: { start: string; end: string }
    usageComplete?: boolean
    /** False when the window spans plan periods. */
    limitComparable?: boolean
  } = {}
): DisplayBudget {
  const {
    allocations = [{ id: 'expense', date: '2026-01-10', centavos: 25000 }],
    window = { start: '2026-01-01', end: '2026-01-20' },
    planPeriod = { start: '2026-01-01', end: '2026-01-31' },
    usageComplete = true,
    limitComparable = true,
    ...plan
  } = overrides
  const currency = plan.currency ?? 'USD'
  const categoryId = plan.category_id === undefined ? 'food' : plan.category_id
  return {
    limitSource: { kind: 'current', provenance: 'recorded', supersededOn: null },
    id: 'food',
    name: 'Food plan',
    category_id: categoryId,
    categoryName: 'Food',
    categoryColor: '#f97316',
    amount: 100000,
    period: 'monthly',
    currency,
    basis: 'gross_cashflow',
    is_active: 1,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    limitCentavos: 100000,
    complete: usageComplete,
    spent: 25000,
    knownSpent: 25000,
    remaining: 75000,
    percentUsed: 25,
    ...plan,
    comparison: {
      limitComparable,
      planPeriodStart: planPeriod.start,
      planPeriodEnd: planPeriod.end,
      ...plan.comparison,
    },
    result: {
      complete: usageComplete,
      basis: 'gross_cashflow',
      currency,
      groupBy: 'none',
      window: {
        ...window,
        asOf: window.end,
        timeZone: 'UTC',
        weekStartsOn: 0,
        periodStart: planPeriod.start,
        periodEnd: planPeriod.end,
      },
      scope: {
        accountIds: [],
        excludeAccountIds: [],
        categoryIds: categoryId ? [categoryId] : [],
        excludeCategoryIds: [],
        tags: [],
        excludeTags: [],
      },
      transactionIds: allocations.map((row) => row.id),
      allocations: allocations.map((row) => ({
        transactionId: row.id,
        allocationId: `${row.id}:allocation`,
        date: row.date,
        currency,
        amounts: { expenseCentavos: row.centavos },
        nativeAmounts: {},
      })),
      contributors: allocations.map((row) => ({
        transactionId: row.id,
        date: row.date,
        currency,
        nativeParentAmountCentavos: row.centavos,
        allocationIds: [`${row.id}:allocation`],
        issues: [],
      })),
      groups: [],
      budgetUsage: {
        measure: 'expenseCentavos',
        complete: usageComplete,
        amountCentavos: usageComplete ? (plan.spent ?? 25000) : null,
        knownAmountCentavos: plan.knownSpent ?? 25000,
        issues: [],
      },
      ...plan.result,
    },
  } as DisplayBudget
}
