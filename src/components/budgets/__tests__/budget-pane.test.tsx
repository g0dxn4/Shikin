import type * as ScopedResultModule from '@/components/budgets/scoped-result'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@/i18n'
import i18n from '@/i18n'
import { formatMoney } from '@/lib/money'
import { useUIStore } from '@/stores/ui-store'
import { readBudgetMonthlySpending, type BudgetMonthlySpendingRead } from '@/lib/budget-dated-read'
import { BudgetPane } from '@/components/budgets/budget-pane'
import type { DisplayBudget } from '@/components/budgets/use-budget-display'
import type { ScopedReferences } from '@/lib/scoped-report-read'
import { budgetFixture } from './budget-fixture'

vi.mock('@/lib/budget-dated-read', () => ({ readBudgetMonthlySpending: vi.fn() }))
vi.mock('@/components/budgets/scoped-result', async (importOriginal) => {
  const actual = await importOriginal<typeof ScopedResultModule>()
  return {
    ...actual,
    ScopedActualResult: ({
      result,
      compact,
    }: {
      result: { basis?: string; transactionIds?: string[] }
      compact?: boolean
    }) => (
      <div data-evidence-compact={String(!!compact)} data-evidence-basis={result.basis ?? ''}>
        <p>Inspect scope, coverage & money evidence</p>
        <button type="button">
          Inspect contributing transactions · {result.transactionIds?.length ?? 0}
        </button>
      </div>
    ),
  }
})

const references: ScopedReferences = { accounts: [], categories: [] }
const MONTHS = ['2025-08-01', '2025-09-01', '2025-10-01', '2025-11-01', '2025-12-01', '2026-01-01']
const monthly = vi.mocked(readBudgetMonthlySpending)

// jsdom has no layout: the chart stays unmeasured, so the exact table is what renders.
class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', InertResizeObserver)

function months(values: Array<number | null>): BudgetMonthlySpendingRead['months'] {
  return values.map((spentCentavos, index) => ({
    month: MONTHS[index],
    end:
      index === MONTHS.length - 1
        ? '2026-01-20'
        : new Date(Date.parse(MONTHS[index + 1]) - 86400000).toISOString().slice(0, 10),
    currency: 'USD',
    period: 'monthly',
    basis: 'gross_cashflow',
    limitSource: { kind: 'current', supersededOn: null, provenance: 'recorded' },
    limitCentavos: 100000,
    spentCentavos,
    reason: spentCentavos === null ? 'incomplete' : null,
  }))
}

function renderPane(budget: DisplayBudget, handlers = { onEdit: vi.fn(), onDelete: vi.fn() }) {
  render(
    <BudgetPane
      budget={budget}
      references={references}
      title={<h2>{budget.name}</h2>}
      {...handlers}
    />
  )
  return handlers
}

describe('budget pane', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
    monthly.mockReset()
    monthly.mockResolvedValue({
      currency: 'USD',
      months: months([30000, 120000, 0, 45000, 80000, 25000]),
      descriptions: { expense: 'Corner market' },
    })
  })

  it('averages a custom window over the days it covers and does not project the period', () => {
    renderPane(
      budgetFixture({
        window: { start: '2026-01-20', end: '2026-01-20' },
        spent: 10000,
        knownSpent: 10000,
        remaining: 90000,
        percentUsed: 10,
        allocations: [{ id: 'expense', date: '2026-01-20', centavos: 10000 }],
      })
    )
    const average = screen.getByText('Daily average').nextElementSibling
    expect(average).toHaveTextContent('$100.00')
    expect(screen.queryByText(/At this pace by/)).not.toBeInTheDocument()
    expect(screen.queryByText('Above even pace')).not.toBeInTheDocument()
    expect(document.querySelector('[data-budget-pace-marker]')).toBeNull()
  })

  it('projects the period only from a window that starts with it', () => {
    renderPane(budgetFixture({ spent: 10000, knownSpent: 10000, remaining: 90000 }))
    expect(screen.getByText('Daily average').nextElementSibling).toHaveTextContent('$5.00')
    expect(screen.getByText(/At this pace by/).nextElementSibling).toHaveTextContent('$155.00')
  })

  it('counts a plan one cent over as over budget though its percent rounds to 100', () => {
    renderPane(
      budgetFixture({
        amount: 10000,
        limitCentavos: 10000,
        spent: 10001,
        remaining: -1,
        percentUsed: 100,
      })
    )
    expect(screen.getByText('100% used')).toBeInTheDocument()
    expect(document.querySelector('[data-budget-status="overBudget"]')).not.toBeNull()
  })

  it('reads one plan: Left as the hero, a real progressbar and its meta outside details', async () => {
    renderPane(budgetFixture())
    expect(screen.getByRole('heading', { name: 'Food plan' })).toBeInTheDocument()
    expect(screen.getByText('$750.00', { selector: '.text-hero' })).toBeInTheDocument()
    expect(screen.getByText('left of $1,000.00')).toBeInTheDocument()
    const bar = screen.getByRole('progressbar')
    expect(bar).toHaveAttribute('data-budget-usage-filled', 'true')
    expect(bar).toHaveAttribute('data-budget-usage-percent', '25')
    expect(bar).toHaveAttribute('aria-valuenow', '25')
    expect(bar).toHaveAccessibleName(
      /Food plan, Food: 25% used\. Spent \$250\.00 of \$1,000\.00\. Remaining \$750\.00/
    )
    expect(screen.getByText('25% used')).toBeInTheDocument()
    expect(screen.queryByText('On track')).not.toBeInTheDocument()
    const metadata = screen.getByText(/Monthly · Actual gross · USD · 2026-01-01 – 2026-01-20/)
    expect(metadata).toHaveAttribute('data-budget-plan-meta')
    expect(metadata.closest('details')).toBeNull()
    expect(metadata.textContent).not.toContain('UTC')

    const facts = document.querySelector('[data-budget-amounts]')
    const values = [...(facts?.querySelectorAll('dd') ?? [])].slice(0, 4)
    expect(values.map((value) => value.textContent)).toEqual([
      '$250.00',
      '$1,000.00',
      '$750.00',
      // 25000 over 20 elapsed days.
      '$12.50',
    ])
    for (const value of values) expect(value).toHaveClass('whitespace-nowrap')
    // 25000 × 31 ÷ 20, rounded.
    expect(screen.getByText('At this pace by Jan 31')).toBeInTheDocument()
    expect(screen.getByText('$387.50')).toBeInTheDocument()

    const details = screen.getByText('Details & evidence').closest('details')
    expect(details).not.toHaveAttribute('open')
    expect(details).toHaveTextContent('Inspect scope, coverage & money evidence')
    expect(document.querySelector('[data-evidence-compact="true"]')).toHaveAttribute(
      'data-evidence-basis',
      'gross_cashflow'
    )
  })

  it('caps the bar above 100 and keeps the exact percent and over amount', async () => {
    const user = userEvent.setup()
    renderPane(
      budgetFixture({
        name: 'Travel plan',
        currency: 'EUR',
        limitCentavos: 10000,
        amount: 10000,
        spent: 14000,
        remaining: -4000,
        percentUsed: 140,
      })
    )
    const bar = screen.getByRole('progressbar')
    expect(bar).toHaveAttribute('data-budget-usage-percent', '140')
    expect(bar).toHaveAttribute('data-budget-usage-visual-percent', '100')
    expect(bar).toHaveAttribute('aria-valuenow', '100')
    expect(bar).toHaveAttribute('aria-valuetext', '140%')
    expect(bar.querySelector('[data-budget-usage-track-fill]')?.getAttribute('style')).toContain(
      '100%'
    )
    expect(screen.getByText('140% used')).toBeInTheDocument()
    expect(
      screen.getByText(formatMoney(4000, 'EUR', 'en'), { selector: '.text-hero' })
    ).toBeVisible()
    expect(screen.getByText(`over a ${formatMoney(10000, 'EUR', 'en')} budget`)).toHaveClass(
      'text-warning'
    )
    expect(screen.getByText('Over €40.00')).toHaveClass('text-warning')
    expect(screen.queryByText('Above even pace')).not.toBeInTheDocument()
    const details = screen.getByText('Details & evidence').closest('details')
    expect(screen.getByText(/bar stops at 100%/).closest('details')).toBe(details)
    await user.click(screen.getByText('Details & evidence'))
    expect(details).toHaveAttribute('open')
  })

  it('flags spending above even pace only as an exception', () => {
    renderPane(budgetFixture({ spent: 70000, remaining: 30000, percentUsed: 70 }))
    expect(screen.getByText('Above even pace')).toHaveClass('text-warning')
  })

  it('shows an em dash and no fill when the limit is not comparable', () => {
    renderPane(
      budgetFixture({
        limitComparable: false,
        percentUsed: 90,
        limitCentavos: null,
        remaining: null,
      })
    )
    const bar = screen.getByRole('img', { name: /usage unavailable/i })
    expect(bar).toHaveAttribute('data-budget-usage-filled', 'false')
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(document.querySelector('[data-budget-usage-track-fill]')).toBeNull()
    expect(document.querySelector('[data-budget-pace-marker]')).toBeNull()
    expect(screen.getAllByText('Usage unavailable').length).toBeGreaterThan(0)
    expect(screen.getByText(/This range spans plan periods/)).toBeInTheDocument()
    expect(screen.getByText('$250.00', { selector: '.text-hero' })).toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })

  it('does not fill or project when usage is incomplete', () => {
    renderPane(
      budgetFixture({
        usageComplete: false,
        spent: null,
        remaining: null,
        percentUsed: 40,
      })
    )
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(document.querySelector('[data-budget-usage-track-fill]')).toBeNull()
    expect(screen.queryByText(/40%/)).not.toBeInTheDocument()
    expect(screen.getByText('Incomplete · totals are unknown, not zero')).toBeInTheDocument()
    expect(screen.queryByText(/At this pace/)).not.toBeInTheDocument()
    expect(screen.getByText('—', { selector: '.text-hero' })).toBeInTheDocument()
  })

  it('keeps edit, delete and inactive copy', async () => {
    const user = userEvent.setup()
    const handlers = renderPane(budgetFixture({ is_active: 0 }))
    expect(screen.getByText('Inactive budget · editable for reactivation')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit Food plan' }))
    await user.click(screen.getByRole('button', { name: 'Delete Food plan' }))
    expect(handlers.onEdit).toHaveBeenCalledOnce()
    expect(handlers.onDelete).toHaveBeenCalledOnce()
  })

  it('charts six months of the plan with an exact table and lists the largest spending', async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    useUIStore.setState({ openTransactionDialog: open })
    const budget = budgetFixture({
      allocations: [
        { id: 'expense', date: '2026-01-10', centavos: 25000 },
        { id: 'coffee', date: '2026-01-12', centavos: 900 },
      ],
    })
    renderPane(budget)
    expect(monthly).toHaveBeenCalledWith(budget, {
      through: '2026-01-20',
      months: 6,
      timeZone: 'UTC',
      weekStartsOn: 0,
      describe: ['expense', 'coffee'],
    })
    expect(await screen.findByText('Corner market')).toBeInTheDocument()
    const table = screen.getByRole('table', { name: 'Spent per month' })
    expect(table).toHaveTextContent(`Sep 2025${formatMoney(120000, 'USD', 'en')}`)
    expect(table).toHaveTextContent(`Jan 2026${formatMoney(25000, 'USD', 'en')}`)
    expect(
      screen.getByText(`Dashed line = ${formatMoney(100000, 'USD', 'en')} budget`)
    ).toBeVisible()

    const largest = screen.getAllByRole('button', { name: /Corner market|Untitled transaction/ })
    expect(largest.map((button) => button.textContent)).toEqual([
      `Corner marketJan 10${formatMoney(25000, 'USD', 'en')}`,
      `Untitled transactionJan 12${formatMoney(900, 'USD', 'en')}`,
    ])
    await user.click(largest[0])
    expect(open).toHaveBeenCalledWith('expense')
  })

  it('shows exact historic limits and assumptions without presenting a single constant budget', async () => {
    const history = months([null, 1000, 2000, 3000, 4000, 5000])
    const assumed = {
      kind: 'revision',
      supersededOn: '2026-02-10',
      provenance: 'upgrade_baseline',
    } as const
    history[0] = {
      ...history[0],
      currency: 'EUR',
      limitCentavos: null,
      reason: 'different_currency',
    }
    history[1] = { ...history[1], limitCentavos: null, period: 'weekly' }
    history[2] = { ...history[2], limitCentavos: 34000, limitSource: assumed }
    history[3] = {
      ...history[3],
      spentCentavos: null,
      limitCentavos: null,
      reason: 'mixed_definitions',
    }
    monthly.mockResolvedValueOnce({ currency: 'USD', months: history, descriptions: {} })
    renderPane(budgetFixture({ limitSource: assumed }))
    expect(screen.getByText(/Assumed plan for this period/)).toBeVisible()
    const table = await screen.findByRole('table', { name: 'Spent per month' })
    expect(table).toBeVisible()
    expect(table).toHaveTextContent(/Aug 2025.*EUR——/)
    expect(table).toHaveTextContent(/Sep 2025.*Weekly\$10.00—/)
    expect(table).toHaveTextContent(/Oct 2025.*Assumed\$20.00\$340.00/)
    expect(table).toHaveTextContent(/Nov 2025.*Mixed——/)
    expect(
      screen.getByText(/different budget periods, currencies or spending measures/)
    ).toBeVisible()
    expect(screen.queryByText(/Dashed line =/)).not.toBeInTheDocument()
    expect(screen.getByText(/another currency/)).toBeVisible()
    expect(screen.getByText(/Only monthly budgets/)).toBeVisible()
  })

  it('never names a largest row before its description is read', async () => {
    let resolve!: (value: BudgetMonthlySpendingRead) => void
    monthly.mockReturnValueOnce(new Promise((settle) => (resolve = settle)))
    renderPane(
      budgetFixture({ allocations: [{ id: 'expense', date: '2026-01-10', centavos: 25000 }] })
    )
    const list = screen.getByRole('heading', { name: 'Largest in this period' }).nextElementSibling
    expect(list).toHaveAttribute('aria-busy', 'true')
    expect(list).toHaveTextContent(`Jan 10${formatMoney(25000, 'USD', 'en')}`)
    expect(screen.queryByText('Untitled transaction')).not.toBeInTheDocument()

    await act(async () =>
      resolve({ currency: 'USD', months: months([0, 0, 0, 0, 0, 25000]), descriptions: {} })
    )
    expect(list).not.toHaveAttribute('aria-busy')
    expect(list).toHaveTextContent(`Untitled transactionJan 10${formatMoney(25000, 'USD', 'en')}`)
  })

  it('keeps unknown months unknown, never zero', async () => {
    monthly.mockResolvedValueOnce({
      currency: 'USD',
      months: months([null, 1000, null, 0, 0, 25000]),
      descriptions: {},
    })
    renderPane(budgetFixture())
    const table = await screen.findByRole('table', { name: 'Spent per month' })
    expect(table).toHaveTextContent('Aug 2025—')
    expect(screen.getByText("Months that can't be valued yet have no bar.")).toBeInTheDocument()
  })

  it('reports a failed monthly read', async () => {
    monthly.mockRejectedValueOnce(new Error('database locked'))
    renderPane(budgetFixture())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Monthly spending couldn't be read: database locked"
    )
  })
})
