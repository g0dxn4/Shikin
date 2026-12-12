import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@/i18n'
import i18n from '@/i18n'
import { formatMoney } from '@/lib/money'
import { budgetKpiModel } from '@/components/budgets/budget-kpi-model'
import { BudgetTable } from '@/components/budgets/budget-table'
import { budgetTableSections } from '@/components/budgets/budget-table-model'
import type { DisplayBudget } from '@/components/budgets/use-budget-display'
import { budgetFixture } from './budget-fixture'

const food = budgetFixture()
const dining = budgetFixture({
  id: 'dining',
  name: 'Dining plan',
  categoryName: 'Dining',
  categoryColor: '#22c55e',
  amount: 50000,
  limitCentavos: 50000,
  spent: 40000,
  knownSpent: 40000,
  remaining: 10000,
  percentUsed: 80,
  allocations: [
    { id: 'expense', date: '2026-01-10', centavos: 25000 },
    { id: 'dinner', date: '2026-01-15', centavos: 15000 },
  ],
})
const rent = budgetFixture({
  id: 'rent',
  name: 'Rent plan',
  categoryName: 'Rent',
  currency: 'EUR',
  period: 'yearly',
  amount: 80000,
  limitCentavos: 80000,
  spent: 90000,
  knownSpent: 90000,
  remaining: -10000,
  percentUsed: 113,
  window: { start: '2026-01-01', end: '2026-01-20' },
  planPeriod: { start: '2026-01-01', end: '2026-12-31' },
  allocations: [{ id: 'rent', date: '2026-01-02', centavos: 90000 }],
})

function renderTable(plans: DisplayBudget[], selectedId: string | null = null) {
  const onSelect = vi.fn()
  const sections = budgetTableSections(budgetKpiModel(plans, 'USD').groups, plans)
  render(
    <BudgetTable plans={plans} sections={sections} selectedId={selectedId} onSelect={onSelect} />
  )
  return onSelect
}

describe('budget table', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('groups plans by currency and period without summing limits or Left', () => {
    renderTable([food, dining, rent])
    expect(screen.getByRole('heading', { name: 'Budgets' })).toBeInTheDocument()
    expect(screen.getByText('3 plans · 1 over plan')).toBeInTheDocument()
    const independence = document.querySelector('[data-budget-independence]')
    expect(independence).toHaveTextContent('Independent plans')
    expect(independence).not.toHaveAttribute('open')
    expect(independence).toHaveTextContent(/Budgets may overlap/)
    expect(independence).toHaveTextContent(/does not sum limits/)
    expect(independence).toHaveTextContent(/Each period uses the plan in effect at its end/)

    const usd = screen.getByRole('group', { name: 'USD · Monthly · Actual gross' })
    // The shared transaction counts once: 40000, not 65000; no combined limit.
    expect(usd).toHaveTextContent(`Spent ${formatMoney(40000, 'USD', 'en')} · 2 independent plans`)
    expect(usd).not.toHaveTextContent(`of ${formatMoney(150000, 'USD', 'en')}`)
    const eur = screen.getByRole('group', { name: 'EUR · Yearly · Actual gross' })
    expect(eur).toHaveTextContent(
      `Spent ${formatMoney(90000, 'EUR', 'en')} of ${formatMoney(80000, 'EUR', 'en')}`
    )

    // Most used first inside a group.
    const rows = [...document.querySelectorAll('[data-budget-row]')].map((row) =>
      row.getAttribute('data-budget-row')
    )
    expect(rows).toEqual(['dining', 'food', 'rent'])
    const text = document.body.textContent ?? ''
    for (const summed of [150000, 65000, 85000, 115000, 180000]) {
      expect(text).not.toContain(formatMoney(summed, 'USD', 'en'))
      expect(text).not.toContain(formatMoney(summed, 'EUR', 'en'))
    }
    for (const amount of [100000, 25000, 75000, 50000, 10000]) {
      expect(screen.getAllByText(formatMoney(amount, 'USD', 'en')).length).toBeGreaterThan(0)
    }
    expect(screen.getByText(`${formatMoney(10000, 'EUR', 'en')} over`)).toHaveClass('text-warning')
  })

  it('labels each row from its normalized scope, not the legacy single category', () => {
    const scoped = (id: string, name: string, scope: Record<string, unknown>) => {
      const plan = budgetFixture({ id, name, category_id: null, categoryName: '' })
      plan.result = {
        ...plan.result!,
        scope: { ...plan.result!.scope, ...scope },
      } as DisplayBudget['result']
      return plan
    }
    renderTable([
      scoped('multi', 'Pets and food', { categoryIds: ['food', 'pets'] }),
      scoped('none', 'Uncategorized only', { categoryIds: [null] }),
      scoped('open', 'Everything', {}),
      scoped('except', 'Not rent', { excludeCategoryIds: ['rent', 'tax'] }),
    ])
    const label = (id: string) =>
      document.querySelector(`[data-budget-row="${id}"]`)!.getAttribute('aria-label')
    expect(label('multi')).toMatch(/^Pets and food, 2 categories:/)
    expect(label('none')).toMatch(/^Uncategorized only, Uncategorized:/)
    expect(label('open')).toMatch(/^Everything, All categories:/)
    expect(label('except')).toMatch(/^Not rent, All categories except 2:/)
    expect(
      document.querySelector('[data-budget-row="multi"] [data-budget-plan-name]')
    ).toHaveAttribute('title', 'Pets and food · 2 categories')
  })

  it('reads each row as one sentence and draws the bar with an even-pace mark', async () => {
    const onSelect = renderTable([food, rent], 'food')
    const row = screen.getByRole('button', { name: /^Food plan, Food: 25% used/ })
    expect(row).toHaveAccessibleName(
      /Food plan, Food: 25% used\. Spent \$250\.00 of \$1,000\.00\. Remaining \$750\.00\. On track\./
    )
    expect(row).toHaveAttribute('aria-current', 'true')
    expect(row).toHaveAttribute('data-budget-status', 'safe')
    const track = row.querySelector('[data-budget-usage-track]')
    expect(track).toHaveAttribute('data-budget-usage-track-visual-percent', '25')
    expect(track?.querySelector('[data-budget-usage-track-fill]')).toHaveClass('bg-chart-primary')
    expect(track?.querySelector('[data-budget-pace-marker]')).toHaveAttribute(
      'data-budget-pace-marker',
      '65'
    )

    const over = screen.getByRole('button', { name: /^Rent plan, Rent: 113% used/ })
    expect(over).toHaveAccessibleName(/Over budget\. The bar is capped at 100%\./)
    expect(over).not.toHaveAttribute('aria-current')
    const overTrack = over.querySelector('[data-budget-usage-track]')
    expect(overTrack).toHaveAttribute('data-budget-usage-track-visual-percent', '100')
    expect(overTrack?.querySelector('[data-budget-usage-track-fill]')).toHaveClass('bg-warning')
    expect(over).toHaveTextContent('113%')

    await userEvent.setup().click(over)
    expect(onSelect).toHaveBeenCalledWith('rent')
  })

  it('shows dashes, no fill and no pace when usage is not comparable or incomplete', () => {
    renderTable([
      budgetFixture({
        limitComparable: false,
        limitCentavos: null,
        remaining: null,
        percentUsed: 90,
      }),
      budgetFixture({
        id: 'partial',
        name: 'Partial plan',
        usageComplete: false,
        spent: null,
        remaining: null,
        percentUsed: 40,
        is_active: 0,
      }),
    ])
    const spanning = screen.getByRole('button', { name: /^Food plan, Food: usage unavailable/ })
    expect(spanning.querySelector('[data-budget-usage-track-fill]')).toBeNull()
    expect(spanning.querySelector('[data-budget-pace-marker]')).toBeNull()
    expect(spanning).toHaveTextContent('—')
    expect(spanning).toHaveTextContent('$250.00')
    const partial = screen.getByRole('button', { name: /^Partial plan, Food: usage unavailable/ })
    expect(partial.querySelector('[data-budget-usage-track-fill]')).toBeNull()
    expect(partial).not.toHaveTextContent('40%')
    expect(partial).toHaveTextContent('Inactive')
    expect(screen.getByText(/Spent: not valued yet/)).toBeInTheDocument()
  })

  it('keeps money cells on one line', () => {
    renderTable([food])
    const row = screen.getByRole('button', { name: /^Food plan/ })
    for (const value of ['$250.00', '$1,000.00', '$750.00']) {
      const cell = [...row.querySelectorAll('span')].find((node) => node.textContent === value)
      expect(cell).toHaveClass('whitespace-nowrap', 'tabular-nums')
    }
  })

  it('says when no plan matches the period', () => {
    render(<BudgetTable plans={[]} sections={[]} selectedId={null} onSelect={vi.fn()} />)
    expect(screen.getByText('No plans match this period.')).toBeInTheDocument()
  })
})
