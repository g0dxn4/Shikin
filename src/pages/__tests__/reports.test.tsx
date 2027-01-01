import type * as ScopedReadModule from '@/lib/scoped-report-read'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  projectScopedReport,
  projectScopedRecurringEstimate,
  resolveReportWindow,
} from '@shikin/finance-core'
import i18n from '@/i18n'
vi.mock('@/lib/scoped-report-read', async (original) => ({
  ...(await original<typeof ScopedReadModule>()),
  readScopedReport: vi.fn(),
}))
import { readScopedReport, type ScopedRead, type ScopedReadInput } from '@/lib/scoped-report-read'
import { scopedFixture, fixtureWindow, deferred } from '@/test/scoped-fixture'
import { useCurrencyStore } from '@/stores/currency-store'
import { useUIStore } from '@/stores/ui-store'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import { formatMoney } from '@/lib/money'
import enAnalytics from '@/i18n/locales/en/analytics.json'
import esAnalytics from '@/i18n/locales/es/analytics.json'
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router'
import { ReportsPage as ReportsRoute } from '../reports'

// The Net worth and Heatmap tabs have their own suites; here they only prove where their
// controls land and that Overview's filters and Refresh leave with it.
vi.mock('@/components/net-worth/net-worth-view', async () => {
  // vi.mock factories are hoisted above static imports, so react-dom is loaded here.
  const { createPortal } = await import('react-dom')
  return {
    NetWorthView: ({ actionsSlot }: { actionsSlot: HTMLElement | null }) => (
      <>
        {actionsSlot
          ? createPortal(<button type="button">Net worth range</button>, actionsSlot)
          : null}
        <p>Net worth content</p>
      </>
    ),
  }
})
vi.mock('@/components/reports/heatmap-view', () => ({
  HeatmapView: () => <p>Heatmap content</p>,
}))

function ReportsPage() {
  return (
    <MemoryRouter initialEntries={['/reports']}>
      <ReportsRoute />
    </MemoryRouter>
  )
}

function renderReportsAt(entry: string) {
  const router = createMemoryRouter([{ path: '/reports', element: <ReportsRoute /> }], {
    initialEntries: [entry],
  })
  render(<RouterProvider router={router} />)
  return router
}

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

const read = vi.mocked(readScopedReport)
let snapshot = scopedFixture()
function projection(input: ScopedReadInput): ScopedRead {
  const window = resolveReportWindow({ ...fixtureWindow, ...input.window })
  const currency = input.currency || snapshot.mainCurrency!
  return {
    result:
      input.basis === 'recurring_estimate'
        ? projectScopedRecurringEstimate({
            dataset: snapshot.estimates,
            scope: input.scope,
            currency,
            asOf: window.asOf,
            groupBy: input.groupBy,
          })
        : projectScopedReport({
            dataset: snapshot.dataset,
            scope: input.scope,
            currency,
            window,
            basis: input.basis,
            groupBy: input.groupBy,
          }),
    window,
    accounts: snapshot.accounts,
    categories: snapshot.categories,
    mainCurrency: snapshot.mainCurrency,
  }
}
beforeEach(() => {
  snapshot = scopedFixture()
  read.mockReset()
  read.mockImplementation(async (input) => projection(input))
  useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'USD', manualRates: [] })
  useUIStore.setState({ openTransactionDialog: vi.fn() })
})
async function openFilters() {
  const summary = screen.getByText(/^(Filters|Filtros)$/)
  const details = summary.closest('details')
  if (details && !details.open) fireEvent.click(summary)
}

describe('scoped Reports UI', () => {
  it('renders Spanish labels without changing the captured measure contract', async () => {
    await i18n.changeLanguage('es')
    try {
      render(<ReportsPage />)
      await screen.findAllByText('Completo')
      openFilters()
      expect(screen.getByLabelText('Medida')).toHaveValue('gross_cashflow')
      expect(screen.getByRole('option', { name: 'Neto clasificado' })).toHaveValue(
        'net_consumption'
      )
      const toolbar = screen
        .getByRole('button', { name: 'Actualizar desde la base de datos' })
        .closest('.page-toolbar')
      expect(toolbar).toHaveClass('max-sm:flex-col', 'max-sm:items-stretch')
      expect(
        within(toolbar as HTMLElement)
          .getAllByRole('tab')
          .map((tab) => tab.textContent)
      ).toEqual(['Resumen', 'Patrimonio', 'Mapa de calor'])
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    }
  })
  it('exposes gross/net/estimates, account/category/tag scope and grouping without unscoped metrics', async () => {
    const user = userEvent.setup()
    render(<ReportsPage />)
    await screen.findAllByText('Complete')
    const chart = screen.getByRole('img', { name: 'Complete groups for the active measure' })
    expect(chart.compareDocumentPosition(screen.getByText('Filters'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
    openFilters()
    expect(screen.getByLabelText('Measure')).toHaveValue('gross_cashflow')
    expect(screen.queryByText('Total Balance')).not.toBeInTheDocument()
    await user.click(screen.getByText('Advanced scope · accounts, categories & tags'))
    await user.click(
      within(screen.getByRole('group', { name: 'Exclude categories' })).getByLabelText('Food')
    )
    await waitFor(() =>
      expect(read).toHaveBeenLastCalledWith(
        expect.objectContaining({
          scope: expect.objectContaining({ excludeCategoryIds: ['food'] }),
        })
      )
    )
    await user.selectOptions(screen.getByLabelText('Group by'), 'account')
    await waitFor(() =>
      expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ groupBy: 'account' }))
    )
    await user.selectOptions(screen.getByLabelText('Measure'), 'net_consumption')
    await screen.findAllByText('Net consumption')
    expect(screen.getAllByText(/Incomplete · totals/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Earned income').length).toBeGreaterThan(0)
  })
  it('opens each selected parent once through the authoritative global dialog and refreshes on the existing event', async () => {
    snapshot.dataset = {
      ...snapshot.dataset,
      splits: [
        { id: 'a', transaction_id: 'expense', category_id: 'food', amount: 15000 },
        { id: 'b', transaction_id: 'expense', category_id: 'other', amount: 10000 },
      ],
    }
    const user = userEvent.setup()
    render(<ReportsPage />)
    await screen.findAllByText('Complete')
    await user.click(screen.getByText(/Inspect contributing transactions/))
    const parents = screen.getAllByRole('button', { name: /2026-01-10 · expense/ })
    expect(parents).toHaveLength(1)
    await user.click(parents[0])
    expect(useUIStore.getState().openTransactionDialog).toHaveBeenCalledWith('expense')
    expect(screen.getByText(/Full parent · context only/)).toHaveTextContent('250')
    expect(screen.getByText(/Selected allocation: a/)).toBeInTheDocument()
    const previous = read.mock.calls.length
    act(() => window.dispatchEvent(new CustomEvent(TRANSACTION_PAGE_INVALIDATION_EVENT)))
    await waitFor(() => expect(read.mock.calls.length).toBe(previous + 1))
    expect(read.mock.calls[read.mock.calls.length - 1][0]).toMatchObject({
      basis: 'gross_cashflow',
      groupBy: 'category',
    })
    await user.click(screen.getByRole('button', { name: 'Refresh from database' }))
    await waitFor(() => expect(read.mock.calls.length).toBe(previous + 2))
  })
  it('resolves custom/as-of/week/timezone/through with the same controls', async () => {
    const user = userEvent.setup()
    render(<ReportsPage />)
    await screen.findAllByText('Complete')
    openFilters()
    await user.click(screen.getByText('Dates & window'))
    fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-01-12' } })
    await user.selectOptions(screen.getByLabelText('Include through'), 'period_end')
    await user.selectOptions(screen.getByLabelText('Week starts on'), '1')
    fireEvent.change(screen.getByLabelText('Time zone (IANA)'), {
      target: { value: 'America/Mexico_City' },
    })
    await waitFor(() =>
      expect(read).toHaveBeenLastCalledWith(
        expect.objectContaining({
          window: {
            asOf: '2026-01-12',
            through: 'period_end',
            weekStartsOn: 1,
            timeZone: 'America/Mexico_City',
          },
        })
      )
    )
    fireEvent.change(screen.getByLabelText('Custom start'), { target: { value: '2026-02-01' } })
    await screen.findByRole('alert')
  })
  it('withholds old results during rapid currency changes and ignores late/unmounted responses', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<ReportsPage />)
    await screen.findAllByText('Complete')
    openFilters()
    const old = deferred<ScopedRead>()
    read.mockReturnValueOnce(old.promise)
    await user.selectOptions(screen.getByLabelText('Currency'), 'USD')
    expect(screen.getByRole('status')).toHaveTextContent('Loading snapshot')
    expect(screen.queryByText('Actual expenses')).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Currency'), 'MXN')
    await screen.findAllByText('Complete')
    await act(async () => old.resolve(projection({ basis: 'gross_cashflow', currency: 'USD' })))
    expect(screen.queryByText(/Incomplete · totals/)).not.toBeInTheDocument()
    const pending = deferred<ScopedRead>()
    read.mockReturnValueOnce(pending.promise)
    await user.click(screen.getByRole('button', { name: 'Refresh from database' }))
    unmount()
    await act(async () => pending.resolve(projection({ basis: 'gross_cashflow' })))
  })
  it('shows separate current recurring sources, never a combined total, tags explicitly unsupported for subscriptions', async () => {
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
          tags: '["business"]',
        },
      ],
      subscriptions: [
        {
          id: 'sub',
          amount: 20000,
          currency: 'MXN',
          account_id: 'bank',
          category_id: 'food',
          is_active: 1,
          billing_cycle: 'monthly',
        },
      ],
    }
    const user = userEvent.setup()
    render(<ReportsPage />)
    await screen.findAllByText('Complete')
    openFilters()
    await user.selectOptions(screen.getByLabelText('Measure'), 'recurring_estimate')
    await screen.findByRole('heading', { name: 'Recurring rules · separate source' })
    expect(
      screen.getByRole('heading', { name: 'Subscriptions · separate source' })
    ).toBeInTheDocument()
    expect(screen.getByText(/No combined total/)).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: 'Recurring rules monthly equivalents' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: 'Subscriptions monthly equivalents' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('table', { name: 'Recurring rules monthly equivalents' })
    ).toHaveTextContent(formatMoney(10000, 'MXN', 'en'))
    expect(
      screen.getByRole('table', { name: 'Subscriptions monthly equivalents' })
    ).toHaveTextContent(formatMoney(20000, 'MXN', 'en'))
    expect(screen.queryByText(formatMoney(30000, 'MXN', 'en'))).not.toBeInTheDocument()
    await user.click(screen.getByText('Advanced scope · accounts, categories & tags'))
    await user.type(screen.getByLabelText('Include tags'), 'business')
    await screen.findByText(/Subscriptions do not support tag filtering/)
    expect(
      screen.getByRole('heading', { name: 'Subscriptions · separate source' }).parentElement
    ).toHaveTextContent('Incomplete')
    expect(
      screen.queryByRole('img', { name: 'Subscriptions monthly equivalents' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: 'Recurring rules monthly equivalents' })
    ).toBeInTheDocument()
    expect(screen.queryByText(formatMoney(30000, 'MXN', 'en'))).not.toBeInTheDocument()
  })

  it('charts complete category groups with exact money and withholds the chart when net is incomplete', async () => {
    const user = userEvent.setup()
    render(<ReportsPage />)
    await screen.findAllByText('Complete')
    const chart = screen.getByRole('img', { name: 'Complete groups for the active measure' })
    expect(chart).toHaveAttribute('aria-describedby')
    const table = screen.getByRole('table', { name: 'Complete groups for the active measure' })
    expect(table).toHaveTextContent('Food')
    expect(table).toHaveTextContent(formatMoney(25000, 'MXN', 'en'))
    expect(screen.getAllByText(/2026-01-01/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/UTC/).length).toBeGreaterThan(0)

    openFilters()
    await user.selectOptions(screen.getByLabelText('Measure'), 'net_consumption')
    await screen.findAllByText('Net consumption')
    expect(
      screen.queryByRole('img', { name: 'Complete groups for the active measure' })
    ).not.toBeInTheDocument()
    expect(screen.getAllByText('Earned income').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Incomplete · totals/).length).toBeGreaterThan(0)
  })

  it('labels basis totals instead of inventing months when grouping is none', async () => {
    const user = userEvent.setup()
    render(<ReportsPage />)
    await screen.findAllByText('Complete')
    openFilters()
    await user.selectOptions(screen.getByLabelText('Group by'), 'none')
    await user.click(screen.getByText('Details'))
    await screen.findByText('No grouping. These are labeled totals, not a time series.')
    expect(
      screen.queryByRole('img', { name: 'Complete groups for the active measure' })
    ).not.toBeInTheDocument()
    expect(screen.queryByText('2026-02')).not.toBeInTheDocument()
    expect(screen.getAllByText('Actual expenses').length).toBeGreaterThan(0)
  })

  it('charts only returned months on the temporal axis', async () => {
    const user = userEvent.setup()
    render(<ReportsPage />)
    await screen.findAllByText('Complete')
    openFilters()
    await user.selectOptions(screen.getByLabelText('Group by'), 'month')
    const table = await screen.findByRole('table', {
      name: 'Complete groups for the active measure',
    })
    expect(table).toHaveTextContent('2026-01')
    expect(table).toHaveTextContent(formatMoney(25000, 'MXN', 'en'))
    expect(table).not.toHaveTextContent('2026-02')
    expect(table).not.toHaveTextContent('2025-12')
  })

  it('keeps new report hero copy in owned EN and ES analytics locales', () => {
    expect(enAnalytics.reportHero.chartLabel).toBe('Complete groups for the active measure')
    expect(enAnalytics.reportHero.basisMetricsHelp).toContain('not a time series')
    expect(esAnalytics.reportHero.chartLabel.length).toBeGreaterThan(0)
    expect(esAnalytics.reportHero.separateSourcesHelp).not.toMatch(/No combined total/)
    expect(esAnalytics.reportHero.noChart).not.toMatch(/\$0/)
    expect(enAnalytics.reportHero.filters).toBe('Filters')
    expect(esAnalytics.reportHero.filters).toBe('Filtros')
    expect(esAnalytics.reportHero.details.length).toBeGreaterThan(0)
    expect(esAnalytics.reportHero.scopeCount_other).toContain('{{count}}')
  })
})

describe('Reports tabs', () => {
  it('holds the tab in the address and switches back with history', async () => {
    const user = userEvent.setup()
    const router = renderReportsAt('/reports')
    await screen.findAllByText('Complete')
    const tablist = screen.getByRole('tablist', { name: 'Report views' })
    expect(within(tablist).getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(screen.getByRole('tabpanel', { name: 'Overview' })).toHaveTextContent('Filters')

    await user.click(within(tablist).getByRole('tab', { name: 'Net worth' }))
    expect(router.state.location.search).toBe('?tab=net-worth')
    expect(screen.getByRole('tabpanel', { name: 'Net worth' })).toHaveTextContent(
      'Net worth content'
    )
    expect(screen.getByRole('button', { name: 'Net worth range' })).toBeInTheDocument()
    expect(screen.queryByText('Filters')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refresh from database' })).not.toBeInTheDocument()

    await act(async () => {
      await router.navigate(-1)
    })
    expect(router.state.location.search).toBe('')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('button', { name: 'Net worth range' })).not.toBeInTheDocument()
    await screen.findByRole('button', { name: 'Refresh from database' })

    await act(async () => {
      await router.navigate(1)
    })
    expect(screen.getByRole('tab', { name: 'Net worth' })).toHaveAttribute('aria-selected', 'true')
  })

  it('opens a linked tab and moves between tabs with arrow, Home, and End keys', async () => {
    const user = userEvent.setup()
    const router = renderReportsAt('/reports?tab=heatmap')
    const heatmap = screen.getByRole('tab', { name: 'Heatmap' })
    expect(heatmap).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Heatmap' })).toHaveTextContent('Heatmap content')

    heatmap.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus()
    expect(router.state.location.search).toBe('')
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Heatmap' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Net worth' })).toHaveFocus()
    expect(router.state.location.search).toBe('?tab=net-worth')
  })

  it('keeps the last keyboard selection when End and Home arrive before a render', async () => {
    const router = renderReportsAt('/reports?filter=kept')
    await screen.findAllByText('Complete')
    const overview = screen.getByRole('tab', { name: 'Overview' })
    const heatmap = screen.getByRole('tab', { name: 'Heatmap' })
    overview.focus()
    await act(async () => {
      fireEvent.keyDown(overview, { key: 'End' })
      expect(heatmap).toHaveFocus()
      fireEvent.keyDown(heatmap, { key: 'Home' })
    })
    expect(router.state.location.search).toBe('?filter=kept')
    expect(overview).toHaveFocus()
    expect(overview).toHaveAttribute('aria-selected', 'true')
    await act(async () => {
      await router.navigate(-1)
    })
    expect(router.state.location.search).toBe('?filter=kept&tab=heatmap')
  })

  it('replaces an unknown tab with Overview without adding a history entry', async () => {
    const router = renderReportsAt('/reports?tab=goals')
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(router.state.historyAction).toBe('REPLACE')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
  })
})
