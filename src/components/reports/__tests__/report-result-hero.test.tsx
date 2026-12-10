import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  projectScopedRecurringEstimate,
  projectScopedReport,
  resolveReportWindow,
} from '@shikin/finance-core'
import '@/i18n'
import { formatMoney } from '@/lib/money'
import { fixtureWindow, scopedFixture } from '@/test/scoped-fixture'
import { ReportResultHero } from '@/components/reports/report-result-hero'

describe('ReportResultHero', () => {
  it('does not chart an incomplete net result or invent months', () => {
    const snapshot = scopedFixture()
    const window = resolveReportWindow(fixtureWindow)
    const result = projectScopedReport({
      dataset: snapshot.dataset,
      scope: {},
      currency: 'MXN',
      window,
      basis: 'net_consumption',
      groupBy: 'month',
    })
    expect(result.complete).toBe(false)

    render(
      <ReportResultHero
        result={result}
        window={window}
        accounts={snapshot.accounts}
        categories={snapshot.categories}
      />
    )

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText(/2026-01-01/)).toBeInTheDocument()
    expect(screen.getByText(/UTC/)).toBeInTheDocument()
    expect(
      screen.getAllByRole('status').some((element) => element.textContent === 'Incomplete')
    ).toBe(true)
    const kpi = screen.getByRole('region', { name: 'Report totals' })
    expect(kpi).toHaveAttribute('data-plot-status', 'incomplete')
    const consumption = within(kpi).getByRole('tab', { name: 'Consumption' })
    expect(consumption).toHaveTextContent('This result is incomplete, so no total is shown.')
    expect(consumption).not.toHaveTextContent('0.00')
    expect(within(kpi).getByRole('tab', { name: 'Earned income' })).toBeInTheDocument()
    expect(screen.getByText(/No chart until this result is complete/)).toBeInTheDocument()
    expect(screen.queryByText('2026-02')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Details'))
    const details = within(screen.getByText('Details').closest('details')!)
    expect(screen.getAllByText('Net consumption').length).toBeGreaterThan(0)
    for (const field of [
      'Earned income',
      'Other income',
      'Principal recovery',
      'Asset acquisitions',
    ]) {
      expect(details.getByText(field)).toBeInTheDocument()
    }
    expect(screen.getByText(/Source coverage/)).toBeInTheDocument()
    expect(screen.getByText(/Classification/)).toBeInTheDocument()
  })

  it('does not turn estimate month grouping into an occurrence chart', () => {
    const snapshot = scopedFixture()
    snapshot.estimates = {
      ...snapshot.estimates,
      recurringRules: [
        {
          id: 'rule',
          amount: 10000,
          currency: 'MXN',
          account_id: 'bank',
          category_id: 'food',
          is_active: 1,
          type: 'expense',
          frequency: 'monthly',
        },
      ],
    }
    const window = resolveReportWindow(fixtureWindow)
    const result = projectScopedRecurringEstimate({
      dataset: snapshot.estimates,
      scope: {},
      currency: 'MXN',
      asOf: window.asOf,
      groupBy: 'month',
    })

    render(
      <ReportResultHero
        result={result}
        window={window}
        accounts={snapshot.accounts}
        categories={snapshot.categories}
      />
    )

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText('Separate estimate sources')).toBeInTheDocument()
    expect(screen.queryByText(formatMoney(30000, 'MXN', 'en'))).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Details'))
    expect(screen.getAllByText(/Definition equivalents/).length).toBeGreaterThan(0)
    expect(screen.getByText(/not added together/)).toBeInTheDocument()
    expect(screen.queryByText(/No combined total/)).not.toBeInTheDocument()
  })

  it('paints complete group bars instead of withholding the graphic', async () => {
    const rect = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 640,
      bottom: 240,
      width: 640,
      height: 240,
      toJSON() {
        return this
      },
    } as DOMRect
    class ResizeObserverMock {
      private readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
      }
      observe(target: Element) {
        this.callback([{ target, contentRect: rect } as ResizeObserverEntry], this as never)
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverMock)
    const size = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const snapshot = scopedFixture()
      const window = resolveReportWindow(fixtureWindow)
      const result = projectScopedReport({
        dataset: snapshot.dataset,
        scope: {},
        currency: 'MXN',
        window,
        basis: 'gross_cashflow',
        groupBy: 'category',
      })
      expect(result.complete).toBe(true)
      const { container } = render(
        <ReportResultHero
          result={result}
          window={window}
          accounts={snapshot.accounts}
          categories={snapshot.categories}
        />
      )
      await waitFor(() => {
        const surface = container.querySelector('svg.recharts-surface')
        expect(surface).toHaveAttribute('width', '640')
        expect(surface).toHaveAttribute('height', '240')
        expect(container.querySelector('.recharts-bar')).toBeTruthy()
      })
      expect(
        screen.getByRole('table', { name: 'Complete groups for the active measure' })
      ).toHaveTextContent(formatMoney(25000, 'MXN', 'en'))
    } finally {
      size.mockRestore()
      height.mockRestore()
      warn.mockRestore()
      error.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('shows gross totals as KPI tabs whose running total ends at the report total', () => {
    const snapshot = scopedFixture()
    const window = resolveReportWindow(fixtureWindow)
    const result = projectScopedReport({
      dataset: snapshot.dataset,
      scope: {},
      currency: 'MXN',
      window,
      basis: 'gross_cashflow',
      groupBy: 'none',
    })
    expect(result.complete).toBe(true)
    const expense = result.totals.expenseCentavos!
    const income = result.totals.incomeCentavos!
    const figure = (centavos: number) =>
      new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 }).format(Math.abs(centavos) / 100)

    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    render(
      <ReportResultHero
        result={result}
        window={window}
        accounts={snapshot.accounts}
        categories={snapshot.categories}
      />
    )

    const kpi = screen.getByRole('region', { name: 'Report totals' })
    expect(within(kpi).getAllByRole('tab')).toHaveLength(3)
    const spending = within(kpi).getByRole('tab', { name: 'Spending' })
    const incomeTab = within(kpi).getByRole('tab', { name: 'Income' })
    const net = within(kpi).getByRole('tab', { name: 'Net' })
    expect(spending).toHaveAttribute('aria-selected', 'true')
    expect(spending).toHaveTextContent(figure(expense))
    expect(spending.querySelector('.text-income')).toBeNull()
    expect(incomeTab).toHaveTextContent(figure(income))
    expect(incomeTab.querySelector('.text-income')).toBeTruthy()
    expect(net).toHaveTextContent(figure(income - expense))
    expect(kpi.querySelector('[data-kpi-plot]')).toHaveAttribute('data-shape', 'cumulative')
    // The exact table's last running total is the figure itself: the same allocations.
    const rows = within(within(kpi).getByRole('table')).getAllByRole('row')
    expect(rows[rows.length - 1]).toHaveTextContent(figure(expense))
    vi.unstubAllGlobals()
  })

  it('labels a group whose category no longer exists as Deleted category, not its id', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    try {
      const snapshot = scopedFixture()
      const categories = snapshot.categories.filter((category) => category.id !== 'food')
      const window = resolveReportWindow(fixtureWindow)
      const result = projectScopedReport({
        dataset: { ...snapshot.dataset, categories },
        scope: {},
        currency: 'MXN',
        window,
        basis: 'gross_cashflow',
        groupBy: 'category',
      })
      expect(result.complete).toBe(true)
      render(
        <ReportResultHero
          result={result}
          window={window}
          accounts={snapshot.accounts}
          categories={categories}
        />
      )
      const table = screen.getByRole('table', { name: 'Complete groups for the active measure' })
      expect(table).toHaveTextContent('Deleted category')
      expect(table).not.toHaveTextContent('food')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
