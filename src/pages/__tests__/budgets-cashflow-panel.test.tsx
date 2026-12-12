import type * as ScopedResultModule from '@/components/budgets/scoped-result'
import { describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { render, screen } from '@testing-library/react'
import { budgetFixture } from '@/components/budgets/__tests__/budget-fixture'

vi.mock('@/components/budgets/scoped-result', async (importOriginal) => {
  const actual = await importOriginal<typeof ScopedResultModule>()
  return { ...actual, ScopedActualResult: () => null }
})
vi.mock('@/components/budgets/use-budget-display', () => ({
  useBudgetDisplay: (budgets: Array<Record<string, unknown>>) => ({
    budgets: budgets.map((budget) => ({ ...budget, complete: true, currency: 'USD' })),
    error: null,
  }),
}))
vi.mock('@/components/budgets/category-spending-panel', () => ({
  CategorySpendingPanel: () => <section aria-label="category actuals">category-actuals</section>,
}))
// This suite covers the Budgets tab; the Goals tab (and its store) stays out of it.
vi.mock('@/components/goals/goals-view', () => ({ GoalsView: () => null, GoalScope: () => null }))
vi.mock('@/stores/ui-store', () => ({ useUIStore: () => ({ openBudgetDialog: vi.fn() }) }))
vi.mock('@/stores/currency-store', () => ({
  useCurrencyStore: (select: (state: Record<string, unknown>) => unknown) =>
    select({ mainCurrency: 'USD', preferredCurrency: 'USD', manualRates: [] }),
}))
const budgetStore = vi.hoisted(() => ({ budgets: [] as Array<Record<string, unknown>> }))
vi.mock('@/stores/budget-store', () => ({
  useBudgetStore: () => ({
    budgets: budgetStore.budgets,
    options: { includeInactive: false },
    isLoading: false,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn(),
  }),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
// jsdom has no layout: the KPI chart stays unmeasured.
class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', InertResizeObserver)

import { Budgets } from '../budgets'

describe('Budgets page scope', () => {
  it('shows category actuals after the current-plan table', async () => {
    budgetStore.budgets = [{ ...budgetFixture({ id: 'budget-1', name: 'Food', amount: 5000 }) }]
    render(
      <MemoryRouter>
        <Budgets />
      </MemoryRouter>
    )
    const actuals = await screen.findByRole('region', { name: 'category actuals' })
    const usage = screen.getByRole('heading', { name: 'table.title' })
    expect(actuals).toBeInTheDocument()
    expect(usage.compareDocumentPosition(actuals) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const independence = document.querySelector('[data-budget-independence]')
    expect(screen.getByText('visual.independent')).toBeInTheDocument()
    expect(independence).toHaveTextContent('scoped.historyDefinition')
    expect(independence).toHaveTextContent('scoped.nonAdditive')
    expect(independence).toHaveTextContent('scoped.budgetScope')
    expect(screen.queryByText('progress.title')).not.toBeInTheDocument()
  })

  it('retains the empty budget state', async () => {
    budgetStore.budgets = []
    render(
      <MemoryRouter>
        <Budgets />
      </MemoryRouter>
    )
    expect(await screen.findByText('empty.title')).toBeInTheDocument()
  })
})
