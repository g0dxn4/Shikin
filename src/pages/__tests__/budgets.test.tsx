import type * as ScopedReadModule from '@/lib/scoped-report-read'
import type { ScopedSnapshot } from '@/lib/scoped-report-read'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router'
import '@/i18n'
vi.mock('@/components/budgets/category-spending-panel', () => ({
  CategorySpendingPanel: () => <section aria-label="category actuals" />,
}))
vi.mock('@/lib/scoped-report-read', async (original) => ({
  ...(await original<typeof ScopedReadModule>()),
  readScopedSnapshot: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
import { readScopedSnapshot } from '@/lib/scoped-report-read'
import { scopedFixture } from '@/test/scoped-fixture'
import { useBudgetStore } from '@/stores/budget-store'
import { useGoalStore } from '@/stores/goal-store'
import { useUIStore } from '@/stores/ui-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import { formatMoney } from '@/lib/money'
import { Budgets } from '../budgets'
const read = vi.mocked(readScopedSnapshot)
const remove = vi.fn()
let previousTimezone: string | undefined
// jsdom has no layout: charts stay unmeasured and render their exact tables only.
class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', InertResizeObserver)
beforeEach(() => {
  // Plan details show the host-resolved time zone; fix it so CI (UTC) matches.
  previousTimezone = process.env.TZ
  process.env.TZ = 'America/Mexico_City'
  read.mockReset()
  read.mockResolvedValue(scopedFixture())
  remove.mockReset()
  remove.mockResolvedValue(undefined)
  useBudgetStore.setState({ budgets: [], options: {}, fetchError: null, isLoading: false, remove })
  useUIStore.setState({
    openBudgetDialog: vi.fn(),
    openGoalDialog: vi.fn(),
    openTransactionDialog: vi.fn(),
  })
  useGoalStore.setState({
    goals: [],
    isLoading: false,
    loaded: true,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
  })
  useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'USD', manualRates: [] })
})
afterEach(() => {
  if (previousTimezone === undefined) delete process.env.TZ
  else process.env.TZ = previousTimezone
})
const renderPage = (url = '/budgets') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Budgets />
    </MemoryRouter>
  )
/** Below the docking width, a row opens the plan in a sheet. */
async function openPlan(user: ReturnType<typeof userEvent.setup>, name: RegExp = /^Food plan/) {
  await user.click(screen.getByRole('button', { name }))
  return screen.findByRole('dialog', { name: 'Food plan' })
}
describe('Budgets scoped page', () => {
  it('keeps native currency, nonadditive labels, existing add/edit/delete confirmations', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Food plan')
    // Request the fixture window explicitly rather than depending on today's date.
    await user.click(screen.getByText('Dates & window'))
    fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-10-17' } })
    await waitFor(() => expect(useBudgetStore.getState().options.asOf).toBe('2026-10-17'))
    expect(screen.getByText('Independent plans')).toBeInTheDocument()
    const independence = document.querySelector('[data-budget-independence]')
    expect(independence).not.toHaveAttribute('open')
    expect(independence).toHaveTextContent(/Budgets may overlap/)
    expect(independence).toHaveTextContent(/does not sum limits/)
    await user.click(screen.getByText('Independent plans'))
    expect(independence).toHaveAttribute('open')
    expect(screen.getByText(/Budgets may overlap/)).toBeInTheDocument()
    expect(screen.getByText(/does not sum limits/)).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'MXN · Monthly · Actual gross' })).toBeInTheDocument()
    expect(screen.queryByText('Total Budgeted')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add Budget' }))
    expect(useUIStore.getState().openBudgetDialog).toHaveBeenCalledWith()

    const sheet = await openPlan(user)
    const metadata = within(sheet).getByText(/Monthly · Actual gross · MXN ·/)
    expect(metadata.closest('details')).toBeNull()
    expect(metadata.closest('[data-budget-plan-meta]')).toBe(metadata)
    expect(metadata.textContent).not.toContain('America/Mexico_City')
    const details = within(sheet).getByText('Details & evidence').closest('details')
    expect(details).not.toHaveAttribute('open')
    await user.click(within(sheet).getByText('Details & evidence'))
    expect(details).toHaveAttribute('open')
    expect(details).toHaveTextContent('America/Mexico_City')
    expect(details).toHaveTextContent('Include categories: Food')
    expect(details).toHaveTextContent(/2026-10-01 – 2026-10-17/)
    expect(within(sheet).getByText('Inspect scope, coverage & money evidence')).toBeInTheDocument()
    expect(within(sheet).getByText(/Inspect contributing transactions/)).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Edit Food plan' }))
    expect(useUIStore.getState().openBudgetDialog).toHaveBeenCalledWith('budget')
    await user.click(within(sheet).getByRole('button', { name: 'Delete Food plan' }))
    await screen.findByRole('dialog', { name: 'Delete Budget' })
    expect(remove).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(remove).not.toHaveBeenCalled()
    await user.click(within(sheet).getByRole('button', { name: 'Delete Food plan' }))
    await screen.findByRole('dialog', { name: 'Delete Budget' })
    await user.click(screen.getByRole('button', { name: 'Delete Budget' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('budget'))
    // The deleted plan's sheet closes with it.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Food plan' })).not.toBeInTheDocument()
    )
  })
  it('inspects inactive plans through an explicit deep link and retains windows across event refresh', async () => {
    const snapshot = scopedFixture()
    snapshot.budgets[0].is_active = 0
    read.mockResolvedValue(snapshot)
    const user = userEvent.setup()
    renderPage('/budgets?budget=budget')
    // The link opens the plan it names.
    const sheet = await screen.findByRole('dialog', { name: 'Food plan' })
    expect(
      within(sheet).getByText('Inactive budget · editable for reactivation')
    ).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByText('Dates & window'))
    fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-01-20' } })
    await waitFor(() => expect(useBudgetStore.getState().options.asOf).toBe('2026-01-20'))
    // Explicit refresh and transaction-dialog invalidation use the same current options.
    const previous = read.mock.calls.length
    act(() => window.dispatchEvent(new CustomEvent(TRANSACTION_PAGE_INVALIDATION_EVENT)))
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(previous))
    expect(useBudgetStore.getState().options.budgetId).toBe('budget')
    await user.click(screen.getByRole('button', { name: 'Refresh from database' }))
    await screen.findByText('Food plan')
    expect(screen.getByRole('button', { name: /^Food plan/ })).toHaveTextContent('Inactive')
  })
  it('surfaces read failure without showing stale plan values', async () => {
    read.mockRejectedValue(new Error('snapshot failure'))
    renderPage()
    await screen.findByText('snapshot failure')
    expect(screen.queryByText('Food plan')).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })
  it('marks the open plan as updating while its plans are read again', async () => {
    renderPage('/budgets?budget=budget')
    const sheet = await screen.findByRole('dialog', { name: 'Food plan' })
    const pane = () => sheet.querySelector('[data-budget-pane]')!.parentElement
    expect(pane()).not.toHaveAttribute('aria-busy')

    let resolve!: (snapshot: ScopedSnapshot) => void
    read.mockImplementationOnce(() => new Promise((settle) => (resolve = settle)))
    act(() => window.dispatchEvent(new CustomEvent(TRANSACTION_PAGE_INVALIDATION_EVENT)))
    // The previous figures ("left of") stay on screen, marked as updating, never as current.
    await waitFor(() => expect(pane()).toHaveAttribute('aria-busy', 'true'))
    expect(pane()).toHaveClass('refresh-hold')

    await act(async () => resolve(scopedFixture()))
    await waitFor(() => expect(pane()).not.toHaveAttribute('aria-busy'))
  })

  it('steps to the last day of the prior month, labels assumed plans and returns to today', async () => {
    const snapshot = scopedFixture()
    snapshot.budgetRevisions.set('budget', [
      {
        ...snapshot.budgets[0],
        id: 'baseline',
        budget_id: 'budget',
        origin: 'upgrade_baseline',
        amount: 50000,
        superseded_on: '2026-02-10',
        recorded_at: '2026-02-10T12:00:00Z',
        overridden_at: null,
        override_audit_id: null,
      },
    ])
    read.mockResolvedValue(snapshot)
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Food plan')
    await user.click(screen.getByText('Dates & window'))
    fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-02-20' } })
    await waitFor(() =>
      expect(useBudgetStore.getState().budgets[0].result.window.asOf).toBe('2026-02-20')
    )
    await user.click(screen.getByText('Dates & window'))
    await user.click(screen.getByRole('button', { name: 'Previous month' }))
    const row = await screen.findByRole('button', { name: /^Food plan/, description: 'Assumed' })
    expect(row).toHaveTextContent(formatMoney(25000, 'MXN', 'en'))
    expect(useBudgetStore.getState().budgets[0].result.window.end).toBe('2026-01-31')
    await user.click(screen.getByRole('button', { name: 'Today' }))
    await waitFor(() => expect(useBudgetStore.getState().options.asOf).toBeUndefined())
  })
  it('shows known January amounts and opens a contributing transaction', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Food plan')
    await user.click(screen.getByText('Dates & window'))
    fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-01-20' } })
    const spent = formatMoney(25000, 'MXN', 'en')
    const limit = formatMoney(100000, 'MXN', 'en')
    const remaining = formatMoney(75000, 'MXN', 'en')
    expect((await screen.findAllByText(spent)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(limit).length).toBeGreaterThan(0)
    expect(screen.getAllByText(remaining).length).toBeGreaterThan(0)
    // One plan covers the group, so the KPI offers its Left.
    expect(screen.getByRole('tab', { name: /Left/ })).toHaveTextContent(remaining)
    const sheet = await openPlan(user)
    const bar = within(sheet).getByRole('progressbar', { name: /Food plan/ })
    expect(bar).toHaveAttribute('data-budget-usage-filled', 'true')
    expect(bar).toHaveAttribute('data-budget-usage-percent', '25')
    expect(bar).toHaveAccessibleName(new RegExp(spent.replace('$', '\\$')))
    await user.click(within(sheet).getByText('Details & evidence'))
    await user.click(within(sheet).getByText(/Inspect contributing transactions/))
    await user.click(within(sheet).getByRole('button', { name: /2026-01-10 · expense/ }))
    expect(useUIStore.getState().openTransactionDialog).toHaveBeenCalledWith('expense')
  })

  it('does not fill usage when the window crosses plan periods', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Food plan')
    await user.click(screen.getByText('Dates & window'))
    fireEvent.change(screen.getByLabelText('Custom start'), { target: { value: '2026-01-01' } })
    await screen.findByText('Explicit windows require both start and end.')
    expect(screen.queryByText('Food plan')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Custom end'), { target: { value: '2026-03-31' } })
    const row = await screen.findByRole('button', { name: /^Food plan, Food: usage unavailable/ })
    expect(row.querySelector('[data-budget-usage-track-fill]')).toBeNull()
    const sheet = await openPlan(user, /^Food plan, Food: usage unavailable/)
    expect(within(sheet).getByText(/This range spans plan periods/)).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(within(sheet).getByRole('img', { name: /usage unavailable/i })).toHaveAttribute(
      'data-budget-usage-filled',
      'false'
    )
  })

  it('filters the display period without summing and pages 20 plans', async () => {
    const user = userEvent.setup()
    const snapshot = scopedFixture()
    snapshot.budgets = Array.from({ length: 21 }, (_, index) => ({
      ...snapshot.budgets[0],
      id: `budget-${index}`,
      name: `Plan ${index}`,
    }))
    read.mockResolvedValue(snapshot)
    renderPage()
    await screen.findByText('Plan 0')
    expect(screen.getByText('Showing 20 of 21')).toBeInTheDocument()
    expect(screen.queryByText('Plan 20')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain(formatMoney(21 * 100000, 'MXN', 'en'))
    // Twenty-one overlapping plans: no single Left for the group.
    expect(screen.queryByRole('tab', { name: /Left/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show 1 more' }))
    expect(screen.getByText('Plan 20')).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Plan period' }), 'weekly')
    expect(screen.queryByText('Plan 0')).not.toBeInTheDocument()
    expect(screen.getByText('No plans match this period.')).toBeInTheDocument()
    expect(screen.getByText('Independent plans')).toBeInTheDocument()
    expect(document.querySelector('[data-budget-independence]')).toHaveTextContent(
      /Budgets may overlap/
    )
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })
})

describe('Budgets and Goals tabs', () => {
  const renderRouter = (url: string) => {
    const router = createMemoryRouter([{ path: '/budgets', element: <Budgets /> }], {
      initialEntries: [url],
    })
    render(<RouterProvider router={router} />)
    return router
  }

  it('holds the tab in the URL, keeps focus on the tabs and follows Back', async () => {
    const user = userEvent.setup()
    const router = renderRouter('/budgets')
    await screen.findByText('Food plan')
    const tabs = screen.getByRole('tablist', { name: 'Budgets and goals' })
    const budgetsTab = within(tabs).getByRole('tab', { name: 'Budgets' })
    const goalsTab = within(tabs).getByRole('tab', { name: 'Goals' })
    expect(budgetsTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Budgets' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add Goal' })).not.toBeInTheDocument()

    await user.click(goalsTab)
    expect(router.state.location.search).toBe('?tab=goals')
    expect(goalsTab).toHaveAttribute('aria-selected', 'true')
    const goals = screen.getByRole('tabpanel', { name: 'Goals' })
    expect(within(goals).getByText('No savings goals yet')).toBeInTheDocument()
    expect(screen.queryByText('Food plan')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add Budget' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Plan period' })).not.toBeInTheDocument()
    // The toolbar action is outside the panel; the empty state offers its own.
    const toolbarAdd = screen
      .getAllByRole('button', { name: 'Add Goal' })
      .find((button) => !goals.contains(button))
    await user.click(toolbarAdd!)
    expect(useUIStore.getState().openGoalDialog).toHaveBeenCalledWith()

    goalsTab.focus()
    await user.keyboard('{ArrowLeft}')
    expect(router.state.location.search).toBe('')
    expect(budgetsTab).toHaveAttribute('aria-selected', 'true')
    expect(budgetsTab).toHaveFocus()
    await screen.findByText('Food plan')

    await act(() => router.navigate(-1))
    expect(router.state.location.search).toBe('?tab=goals')
    expect(goalsTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Goals' })).toBeInTheDocument()
  })

  it('opens Goals from its address without reading budgets or showing a plan pane', async () => {
    renderRouter('/budgets?tab=goals&budget=budget')
    expect(await screen.findByText('No savings goals yet')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Goals' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(read).not.toHaveBeenCalled()
    expect(useGoalStore.getState().fetch).toHaveBeenCalled()
  })
})
