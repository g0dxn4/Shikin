import { StrictMode, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { flushSync } from 'react-dom'
import { RouterProvider, createBrowserRouter } from 'react-router'
import type * as QueryEvents from '@/lib/transaction-query-events'
import { Transactions } from '../transactions'
import {
  previousTransactionDateBounds,
  transactionDateBounds,
} from '@/lib/transaction-date-presets'
import { formatNativeMoney } from '@/lib/money'
import type {
  TransactionDailyTotals,
  TransactionPageRequest,
  TransactionPageResult,
  TransactionPageRow,
} from '@/lib/transaction-query'

let uiLanguage = 'en'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: uiLanguage } }),
}))

vi.mock('@/components/transactions/statement-import-dialog', () => ({
  StatementImportDialog: ({
    open,
    onOpenChange,
  }: {
    open: boolean
    onOpenChange: (open: boolean) => void
  }) =>
    open ? (
      <div data-testid="statement-import-dialog">
        <button type="button" onClick={() => onOpenChange(false)}>
          close import
        </button>
      </div>
    ) : null,
}))
vi.mock('@/components/transactions/upcoming', () => ({
  Upcoming: () => <div data-testid="upcoming" />,
}))
vi.mock('@/components/transactions/transaction-detail', () => ({
  TransactionDetail: ({
    id,
    onClose,
    onOpen,
    onShowRelated,
    editing,
    onEditingChange,
    onEditEscape,
    onDirtyChange,
    onSavingChange,
  }: {
    id: string
    onClose: () => void
    onOpen: (id: string) => void
    onShowRelated: (transaction: { description: string; account_id: string }) => void
    editing?: boolean
    onEditingChange?: (editing: boolean) => void
    onEditEscape?: () => void
    onDirtyChange?: (dirty: boolean) => void
    onSavingChange?: (saving: boolean) => void
  }) => (
    <div data-testid="transaction-detail" data-id={id} data-editing={String(!!editing)}>
      <button type="button" onClick={onClose}>
        detail done
      </button>
      <button type="button" onClick={() => onOpen('related-1')}>
        open related
      </button>
      <button
        type="button"
        onClick={() => onShowRelated({ description: 'Coffee', account_id: 'account-1' })}
      >
        show all related
      </button>
      {editing ? (
        <>
          <button type="button" onClick={() => onDirtyChange?.(true)}>
            detail change
          </button>
          <button type="button" onClick={() => onEditingChange?.(false)}>
            detail cancel
          </button>
          <button type="button" onClick={() => onEditEscape?.()}>
            detail escape
          </button>
          <button type="button" onClick={() => onSavingChange?.(true)}>
            detail saving
          </button>
          <button type="button" onClick={() => onSavingChange?.(false)}>
            detail save settled
          </button>
        </>
      ) : (
        <button type="button" onClick={() => onEditingChange?.(true)}>
          detail edit
        </button>
      )}
    </div>
  ),
}))

const mockOpenTransactionDialog = vi.fn()
const mockFetchAccounts = vi.fn()
const mockFetchCategories = vi.fn()
const mockInvalidate = vi.fn()
const mockUseQuery = vi.fn()

let accounts: unknown[] = []
let archivedAccounts: unknown[] = []
let categories: unknown[] = []
let pageResult: TransactionPageResult & {
  hasResult: boolean
  isLoading: boolean
  totalsLoading: boolean
  error: string | null
}

vi.mock('@/stores/ui-store', () => ({
  useUIStore: () => ({ openTransactionDialog: mockOpenTransactionDialog }),
}))
vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({ accounts, archivedAccounts, fetch: mockFetchAccounts }),
}))
vi.mock('@/stores/category-store', () => ({
  useCategoryStore: () => ({ categories, fetch: mockFetchCategories }),
}))
vi.mock('@/hooks/use-transaction-page-query', () => ({
  useTransactionPageQuery: (request: unknown) => mockUseQuery(request),
}))
vi.mock('@/lib/transaction-query-events', async (importOriginal) => ({
  ...(await importOriginal<typeof QueryEvents>()),
  invalidateTransactionPage: (reason: string) => mockInvalidate(reason),
}))
const mockDailyTotals = vi.fn()
vi.mock('@/hooks/use-transaction-daily-totals', () => ({
  useTransactionDailyTotals: (request: TransactionPageRequest, enabled = true) =>
    mockDailyTotals(request, enabled),
}))
vi.mock('@/stores/currency-store', () => ({
  useCurrencyStore: (select: (state: { mainCurrency: string | null }) => unknown) =>
    select({ mainCurrency: null }),
}))

/** A settled daily read: one bucket per currency, spending only. */
function dailyTotals(
  spending: Record<string, number> = {},
  date = transactionDateBounds('this-month').dateFrom
): TransactionDailyTotals {
  return {
    granularity: 'day',
    income: { complete: true, byCurrency: [] },
    spending: {
      complete: true,
      byCurrency: Object.entries(spending).map(([currency, value]) => ({
        currency,
        points: [{ date, value }],
      })),
    },
    matching: [],
  }
}

function makeRow(overrides: Partial<TransactionPageRow> = {}): TransactionPageRow {
  return {
    id: 'tx-1',
    account_id: 'account-1',
    category_id: null,
    subcategory_id: null,
    type: 'expense',
    amount: 1234,
    currency: 'USD',
    description: 'Coffee',
    notes: null,
    date: '2026-03-01',
    tags: '[]',
    is_recurring: 0,
    transfer_to_account_id: null,
    status: 'posted',
    created_at: '2026-03-01T00:00:00Z',
    updated_at: '2026-03-01T00:00:00Z',
    account_name: 'Checking',
    has_splits: 0,
    is_consumption_unclassified: 0,
    ...overrides,
  }
}

function setRows(rows: TransactionPageRow[], total = rows.length) {
  pageResult = {
    rows,
    total,
    currencies: rows.length ? ['USD'] : [],
    reviewCounts: {
      all: 0,
      'needs-category': 0,
      pending: 0,
      placeholder: 0,
      staged: 0,
      unclassified: 0,
    },
    money: {
      income: { complete: true, amounts: [] },
      spending: { complete: true, amounts: [] },
    },
    hasResult: true,
    isLoading: false,
    totalsLoading: false,
    error: null,
  }
}

// The page holds navigation with `useBlocker`, which needs a data router, as in the app.
let router: ReturnType<typeof createBrowserRouter> | null = null
let pageRevision = 0
const pageListeners = new Set<() => void>()

/** Re-renders the page as a store update would, keeping its state and the router. */
function rerenderPage() {
  act(() => {
    pageRevision += 1
    pageListeners.forEach((listener) => listener())
  })
}

function PageHost() {
  useSyncExternalStore(
    (listener) => {
      pageListeners.add(listener)
      return () => pageListeners.delete(listener)
    },
    () => pageRevision
  )
  return <Transactions />
}

function renderPage(url = '/transactions', { strict = false } = {}) {
  window.history.replaceState(null, '', url)
  router?.dispose()
  router = createBrowserRouter([{ path: '*', element: <PageHost /> }])
  // As `react-router/dom`'s provider does in the app. Vitest loads that entry as a separate
  // CommonJS copy of the router, so the test injects ReactDOM.flushSync into the same provider.
  const page = (
    <RouterProvider
      router={router}
      flushSync={(update) => {
        flushSync(update)
      }}
    />
  )
  return render(strict ? <StrictMode>{page}</StrictMode> : page)
}

/**
 * Navigates as a link elsewhere in the app, the command palette, Back or Forward would. A held
 * navigation never settles, so callers wait on what the page shows instead.
 */
function navigateFromOutside(to: string | number) {
  act(() => {
    void (typeof to === 'number' ? router?.navigate(to) : router?.navigate(to))
  })
}

function params(): URLSearchParams {
  return new URLSearchParams(window.location.search)
}

const native = (centavos: number, currency: string) =>
  formatNativeMoney(centavos, currency, 'en', 'separate')

function matchScreens(...queries: string[]) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: queries.includes(query),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
}

function dock(matches: boolean) {
  matchScreens(...(matches ? ['(min-width: 1920px)'] : []))
}

describe('Transactions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    uiLanguage = 'en'
    accounts = []
    archivedAccounts = []
    categories = []
    mockFetchAccounts.mockResolvedValue(undefined)
    mockFetchCategories.mockResolvedValue(undefined)
    setRows([])
    mockUseQuery.mockImplementation(() => pageResult)
    mockDailyTotals.mockImplementation((_request: TransactionPageRequest, enabled: boolean) =>
      enabled
        ? { data: dailyTotals(), isLoading: false, error: null }
        : { data: null, isLoading: false, error: null }
    )
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'matchMedia')
    vi.unstubAllGlobals()
  })

  it('renders one workspace with All and Upcoming tabs, New, and no duplicate h1', () => {
    renderPage()

    expect(mockUseQuery).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 50, sort: 'date', direction: 'desc' })
    )
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'tabs.all' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'tabs.upcoming' })).toHaveAttribute(
      'aria-selected',
      'false'
    )
    expect(screen.queryByRole('tab', { name: /timeline|ledger|review/i })).not.toBeInTheDocument()
    const create = screen.getByRole('button', { name: 'actions.newTransaction' })
    expect(create).toBeVisible()
    expect(create).toHaveTextContent('actions.new')
    expect(screen.getByRole('button', { name: 'addTransaction' })).toBeVisible()
    expect(screen.getByText('empty.title')).toBeVisible()
  })

  it('keeps secondary launchers in the … menu with disclosure keyboard behavior', async () => {
    setRows([makeRow()])
    const user = userEvent.setup()
    renderPage()

    const more = screen.getByRole('button', { name: 'actions.more' })
    await user.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'actions.importFile' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'actions.repeatingRules' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'actions.categories' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /bulk/i })).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(more).toHaveFocus()
    expect(more).toHaveAttribute('aria-expanded', 'false')

    await user.click(more)
    await user.click(screen.getByRole('button', { name: 'actions.importFile' }))
    expect(screen.getByTestId('statement-import-dialog')).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('opens Repeating rules on the Upcoming tab', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'actions.more' }))
    await user.click(screen.getByRole('button', { name: 'actions.repeatingRules' }))

    expect(params().get('tab')).toBe('upcoming')
    expect(window.location.hash).toBe('#repeating')
    expect(screen.getByTestId('upcoming')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'tabs.upcoming' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
  })

  it('fills the window on Upcoming from xl so both panels reach its bottom edge', () => {
    renderPage('/transactions?tab=upcoming')
    const panel = document.getElementById('transactions-upcoming-panel')!
    expect(panel).toHaveClass('xl:min-h-0', 'xl:flex-1')
    expect(panel.parentElement).toHaveClass('xl:h-[calc(100dvh-3.75rem)]', 'xl:min-h-[36rem]')
    expect(panel.parentElement).not.toHaveClass('min-[1920px]:h-[calc(100dvh-3.75rem)]')
  })

  it('stops a row scrolled into view below the sticky day heading', () => {
    setRows([makeRow({ id: 'first' }), makeRow({ id: 'second' })])
    renderPage()
    // The day heading is 2.5rem tall; the title button sits 0.5rem (narrow) or 0.625rem (wide)
    // below its row's top.
    expect(row('second')).toHaveClass('scroll-mt-10')
    expect(row('second').querySelector('[data-transaction-row]')).toHaveClass(
      'scroll-mt-12',
      '@3xl:scroll-mt-[3.125rem]'
    )
  })

  it('opens the bank-file import from ?action=import and removes only that parameter on close', async () => {
    const user = userEvent.setup()
    renderPage('/transactions?type=expense&action=import')

    expect(screen.getByTestId('statement-import-dialog')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'close import' }))

    expect(screen.queryByTestId('statement-import-dialog')).not.toBeInTheDocument()
    expect(params().get('action')).toBeNull()
    expect(params().get('type')).toBe('expense')
  })

  it('reads drill-down filters from the URL and keeps them across tab switches', async () => {
    setRows([makeRow()])
    const user = userEvent.setup()
    renderPage('/transactions?account=account-2&category=food&dateFrom=2026-01-01&status=posted')

    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({
        account: 'account-2',
        category: 'food',
        dateFrom: '2026-01-01',
        status: 'posted',
      })
    )
    await user.click(screen.getByRole('tab', { name: 'tabs.upcoming' }))
    expect(screen.getByTestId('upcoming')).toBeInTheDocument()
    expect(params().get('tab')).toBe('upcoming')
    expect(params().get('account')).toBe('account-2')

    await user.click(screen.getByRole('tab', { name: 'tabs.all' }))
    expect(params().get('tab')).toBeNull()
    expect(params().get('account')).toBe('account-2')
    expect(screen.getByLabelText('filters.account')).toHaveValue('account-2')
  })

  it('moves between tabs with arrow keys', async () => {
    const user = userEvent.setup()
    renderPage()
    screen.getByRole('tab', { name: 'tabs.all' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'tabs.upcoming' })).toHaveFocus()
    expect(params().get('tab')).toBe('upcoming')
  })

  it.each([
    ['/transactions?view=review', 'all'],
    ['/transactions?view=review&reviewReason=unclassified', 'unclassified'],
  ])(
    'rewrites the retired review mode %s to its reason filter without a history entry',
    (url, reason) => {
      const push = vi.spyOn(window.history, 'pushState')
      renderPage(url)
      expect(params().get('view')).toBeNull()
      expect(params().get('reviewReason')).toBe(reason)
      expect(push).not.toHaveBeenCalled()
      expect(mockUseQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({ reviewReason: reason })
      )
      push.mockRestore()
    }
  )

  it('drops the retired timeline and ledger modes while keeping their filters', () => {
    window.localStorage.setItem('shikin.transactions.view', 'review')
    renderPage('/transactions?view=ledger&type=income&page=0&pageSize=7')
    expect(window.location.search).toBe('?type=income')
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'income', page: 1, pageSize: 50, reviewReason: undefined })
    )
  })

  it('summarizes and removes collapsed extra filters as chips', async () => {
    const user = userEvent.setup()
    renderPage('/transactions?account=account-2&status=pending&currency=USD')

    const more = screen.getByRole('button', { name: /filters\.more/ })
    expect(more).toHaveAttribute('aria-expanded', 'true')
    await user.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'false')
    const chips = screen.getByLabelText('filters.activeMore')
    expect(within(chips).getAllByRole('button')).toHaveLength(2)

    await user.click(within(chips).getAllByRole('button')[0])
    expect(params().get('status')).toBeNull()
    expect(params().get('currency')).toBe('USD')
    expect(params().get('account')).toBe('account-2')
  })

  it('selects real calendar windows and keeps legacy URL labels', async () => {
    setRows([makeRow()])
    const user = userEvent.setup()
    renderPage()
    const period = screen.getByLabelText('filters.period') as HTMLSelectElement
    for (const preset of ['this-month', 'three-months', 'six-months', 'this-year', 'all']) {
      await user.selectOptions(period, preset)
      expect(period.value).toBe(preset)
      expect(mockUseQuery).toHaveBeenLastCalledWith(
        expect.objectContaining(
          transactionDateBounds(preset as Parameters<typeof transactionDateBounds>[0])
        )
      )
    }

    const legacy = transactionDateBounds('90-days')
    act(() => {
      window.history.pushState(
        null,
        '',
        `/transactions?dateFrom=${legacy.dateFrom}&dateTo=${legacy.dateTo}`
      )
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(period.value).toBe('90-days')
    expect(params().get('datePreset')).toBeNull()
  })

  it('commits only valid typed custom dates and explains invalid or reversed ones', async () => {
    setRows([makeRow()])
    const user = userEvent.setup()
    renderPage()
    await user.selectOptions(screen.getByLabelText('filters.period'), 'custom')
    const push = vi.spyOn(window.history, 'pushState')

    const from = screen.getByLabelText('filters.from')
    const to = screen.getByLabelText('filters.to')
    await user.type(from, '2026-02-30')
    expect(from).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('filters.dateInvalid')).toBeInTheDocument()
    expect(params().get('dateFrom')).toBeNull()

    await user.clear(from)
    await user.type(from, '2026-03-10')
    expect(params().get('dateFrom')).toBe('2026-03-10')
    expect(params().get('dateTo')).toBeNull()

    await user.type(to, '2026-03-01')
    expect(to).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('filters.dateReversed')).toBeInTheDocument()
    expect(params().get('dateTo')).toBeNull()

    await user.clear(to)
    await user.type(to, '2026-03-31')
    expect(params().get('dateTo')).toBe('2026-03-31')
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ dateFrom: '2026-03-10', dateTo: '2026-03-31' })
    )
    // Typed bounds replace the entry, so Back never steps through half-typed ranges.
    expect(push).not.toHaveBeenCalled()

    // An emptied field is still mid-edit: no all-time query until it is left.
    await user.clear(from)
    expect(params().get('dateFrom')).toBe('2026-03-10')
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ dateFrom: '2026-03-10', dateTo: '2026-03-31' })
    )
    await user.tab()
    expect(params().get('dateFrom')).toBeNull()
    expect(params().get('dateTo')).toBe('2026-03-31')
    expect(push).not.toHaveBeenCalled()
    push.mockRestore()
  })

  it('shows Spending, Income and Matching tabs with per-currency totals that are never added', () => {
    setRows([makeRow()], 74)
    pageResult.money = {
      income: { complete: true, amounts: [{ currency: 'MXN', centavos: 500000 }] },
      spending: {
        complete: true,
        amounts: [
          { currency: 'EUR', centavos: 2500 },
          { currency: 'USD', centavos: 1234 },
        ],
      },
    }
    renderPage()

    const totals = screen.getByRole('region', { name: 'totals.label' })
    const tabs = within(totals).getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('data-kpi-tab'))).toEqual([
      'spending',
      'income',
      'matching',
    ])
    expect(within(totals).getByRole('tab', { name: 'totals.spending' })).toBe(tabs[0])
    expect(totals.closest('[data-totals-modules]')).toHaveAttribute('data-totals-count', '74')
    expect(tabs[2]).toHaveTextContent('74 totals.countUnit')
    // Income is green and signed; spending stays plain and unsigned.
    expect(within(tabs[1]).getByText(`+${native(500000, 'MXN')}`)).toHaveClass('text-income')
    expect(tabs[0]).toHaveTextContent(native(2500, 'EUR'))
    expect(tabs[0]).toHaveTextContent(native(1234, 'USD'))
    expect(tabs[0]).not.toHaveTextContent('−')
    expect(tabs[0]).not.toHaveTextContent(native(3734, 'USD'))
    // Only the scope matters to the series; paging and sorting do not refetch it.
    expect(mockDailyTotals).toHaveBeenCalledWith(
      expect.not.objectContaining({ page: expect.anything() }),
      true
    )
  })

  it('withholds incomplete totals with their reason and hides figures while loading or failed', () => {
    setRows([makeRow()])
    pageResult.money = {
      income: { complete: false, reason: 'currency' },
      spending: { complete: true, amounts: [] },
    }
    renderPage()
    const income = screen.getByRole('tab', { name: 'totals.income' })
    expect(income).toHaveTextContent('kpi.incomplete')
    expect(income).toHaveTextContent('totals.incompleteReason.currency')
    expect(income).not.toHaveTextContent('0.00')
    expect(screen.getByRole('tab', { name: 'totals.spending' })).toHaveTextContent('kpi.none')
    expect(document.querySelector('[data-totals-modules]')).toHaveAttribute(
      'data-totals-incomplete',
      'income:currency'
    )

    // A re-read of another scope keeps the figures on screen, marked busy, never as current.
    pageResult = { ...pageResult, isLoading: true, totalsLoading: true }
    rerenderPage()
    expect(screen.queryByText('kpi.loading')).not.toBeInTheDocument()
    expect(income).toHaveTextContent('kpi.incomplete')
    expect(income.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(document.querySelector('[data-transaction-rows]')).toHaveAttribute('aria-busy', 'true')
    expect(document.querySelector('[data-totals-modules]')).not.toHaveAttribute('data-totals-count')

    // The first read has nothing to keep: only then the figures are placeholders.
    pageResult = { ...pageResult, hasResult: false, isLoading: true, totalsLoading: true }
    rerenderPage()
    expect(screen.getAllByText('kpi.loading')).toHaveLength(3)
    expect(document.querySelector('[data-totals-modules]')).not.toHaveAttribute('data-totals-count')
    expect(screen.queryByText('totals.countUnit')).not.toBeInTheDocument()

    pageResult = {
      ...pageResult,
      hasResult: true,
      isLoading: false,
      totalsLoading: false,
      error: 'read failed',
    }
    rerenderPage()
    expect(screen.getAllByText('kpi.unavailable')).toHaveLength(3)
    expect(screen.queryByText('totals.countUnit')).not.toBeInTheDocument()
  })

  it('never shows the empty ledger or zero totals for a failed read, also while it is retried', () => {
    pageResult = { ...pageResult, hasResult: false, error: 'read failed' }
    renderPage()
    expect(screen.getAllByText('loadError.title').length).toBeGreaterThan(0)
    expect(screen.queryByText('empty.title')).not.toBeInTheDocument()
    expect(screen.getAllByText('kpi.unavailable')).toHaveLength(3)

    // Retrying clears the error before the read settles: placeholders, never "no transactions".
    pageResult = { ...pageResult, error: null, isLoading: true, totalsLoading: true }
    rerenderPage()
    expect(screen.queryByText('empty.title')).not.toBeInTheDocument()
    expect(screen.getAllByText('kpi.loading')).toHaveLength(3)
    expect(screen.queryByText('totals.countUnit')).not.toBeInTheDocument()
  })

  it('marks the docked record, pager and currency options busy while a new filter reads', () => {
    dock(true)
    setRows([makeRow({ id: 'first' })], 60)
    renderPage()
    const pager = screen.getByText('pagination.range').parentElement!
    const currency = screen.getByLabelText('filters.currency')
    const pane = () => screen.getByRole('complementary').querySelector(':scope > .refresh-hold')
    expect(pager).not.toHaveAttribute('aria-busy')
    expect(currency).not.toHaveAttribute('aria-busy')
    expect(pane()).not.toHaveAttribute('aria-busy')

    pageResult = { ...pageResult, isLoading: true, totalsLoading: true }
    rerenderPage()
    expect(pager).toHaveAttribute('aria-busy', 'true')
    expect(currency).toHaveAttribute('aria-busy', 'true')
    expect(pane()).toHaveAttribute('aria-busy', 'true')
  })

  it('compares a bounded period with its complete previous period only', () => {
    // A ready series draws the chart, which measures its container.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    setRows([makeRow()], 3)
    pageResult.money = {
      income: { complete: true, amounts: [] },
      spending: { complete: true, amounts: [{ currency: 'MXN', centavos: 9000 }] },
    }
    const bounds = transactionDateBounds('this-month')
    const previous = previousTransactionDateBounds('this-month')!
    mockDailyTotals.mockImplementation((request: TransactionPageRequest, enabled: boolean) => ({
      data: !enabled
        ? null
        : request.dateFrom === previous.dateFrom
          ? dailyTotals({ MXN: 10000 }, previous.dateFrom)
          : dailyTotals({ MXN: 9000 }),
      isLoading: false,
      error: null,
    }))
    renderPage(
      `/transactions?dateFrom=${bounds.dateFrom}&dateTo=${bounds.dateTo}&datePreset=this-month`
    )
    expect(mockDailyTotals).toHaveBeenCalledWith(
      expect.objectContaining({ dateFrom: previous.dateFrom, dateTo: previous.dateTo }),
      true
    )
    expect(screen.getByRole('tab', { name: 'totals.spending' })).toHaveTextContent(
      'totals.delta.less'
    )
    cleanup()

    // An incomplete previous period is never compared.
    mockDailyTotals.mockImplementation((request: TransactionPageRequest, enabled: boolean) => ({
      data: !enabled
        ? null
        : request.dateFrom === previous.dateFrom
          ? { ...dailyTotals(), spending: { complete: false, reason: 'currency' } }
          : dailyTotals({ MXN: 9000 }),
      isLoading: false,
      error: null,
    }))
    renderPage(
      `/transactions?dateFrom=${bounds.dateFrom}&dateTo=${bounds.dateTo}&datePreset=this-month`
    )
    expect(screen.getByRole('tab', { name: 'totals.spending' })).not.toHaveTextContent(
      'totals.delta'
    )
    cleanup()

    // All time has no previous period to read.
    mockDailyTotals.mockClear()
    renderPage('/transactions')
    const reads = mockDailyTotals.mock.calls.filter(([, enabled]) => enabled)
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every(([request]) => !(request as TransactionPageRequest).dateFrom)).toBe(true)
    expect(screen.getByRole('tab', { name: 'totals.spending' })).not.toHaveTextContent(
      'totals.delta'
    )
  })

  it.each([
    ['no reason', '', true],
    ['the pending reason', '?reviewReason=pending', true],
    ['another reason', '?reviewReason=placeholder', false],
  ])(
    'notes uncounted pending rows under %s only when they are among the shown rows',
    (_name, query, shown) => {
      setRows([makeRow()], 5)
      pageResult.reviewCounts = { ...pageResult.reviewCounts, all: 5, pending: 5, placeholder: 2 }
      renderPage(`/transactions${query}`)
      const matching = screen.getByRole('tab', { name: 'totals.matching' })
      expect(matching.textContent?.includes('totals.pendingDetail')).toBe(shown)
    }
  )

  it('marks the chart unavailable after a failed series read, keeping the page figures', () => {
    setRows([makeRow()], 1)
    pageResult.money = {
      income: { complete: true, amounts: [] },
      spending: { complete: true, amounts: [{ currency: 'MXN', centavos: 500000 }] },
    }
    mockDailyTotals.mockImplementation((_request: TransactionPageRequest, enabled: boolean) => ({
      data: enabled ? dailyTotals({ MXN: 50000 }) : null,
      isLoading: false,
      error: enabled ? 'read failed' : null,
    }))
    renderPage()
    expect(screen.getByText('kpi.chartUnavailable')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'totals.spending' })).toHaveTextContent(
      native(500000, 'MXN')
    )
  })

  it('points unclassified work to the assistant and filters to it without a bulk action', async () => {
    setRows([makeRow({ is_consumption_unclassified: 1 })], 10)
    pageResult.reviewCounts = { ...pageResult.reviewCounts, all: 4, unclassified: 3 }
    const user = userEvent.setup()
    renderPage('/transactions?type=expense&page=2')

    const pointer = screen.getByTestId('classification-pointer')
    // A short phone line and the assistant hint from `sm` up.
    expect(within(pointer).getByText('pointer.needClassifyingShort')).toHaveClass('sm:hidden')
    expect(within(pointer).getByText('pointer.needClassifying')).toHaveClass('max-sm:hidden')
    await user.click(within(pointer).getByRole('button', { name: 'pointer.showThem' }))
    expect(params().get('reviewReason')).toBe('unclassified')
    expect(params().get('type')).toBe('expense')
    expect(params().get('page')).toBeNull()

    expect(screen.getByTestId('classification-pointer')).toHaveTextContent('pointer.showing')
    await user.click(screen.getByRole('button', { name: 'pointer.clear' }))
    expect(params().get('reviewReason')).toBeNull()
  })

  it.each([
    ['loading', { hasResult: false, isLoading: true, totalsLoading: true }],
    ['failed', { error: 'read failed' }],
    ['a union smaller than a reason', { reviewCounts: { all: 1, unclassified: 3 } }],
    ['a union larger than the result', { total: 2, reviewCounts: { all: 5, unclassified: 3 } }],
  ])('hides the pointer and reason counts when %s', async (_name, patch) => {
    setRows([makeRow()], 10)
    const { reviewCounts, ...rest } = patch as {
      reviewCounts?: Partial<TransactionPageResult['reviewCounts']>
    }
    pageResult = {
      ...pageResult,
      ...rest,
      reviewCounts: { ...pageResult.reviewCounts, ...reviewCounts },
    }
    renderPage()
    expect(screen.queryByTestId('classification-pointer')).not.toBeInTheDocument()
    const reason = screen.getByLabelText('filters.reason') as HTMLSelectElement
    expect(Array.from(reason.options).map((option) => option.text)).not.toContain(
      'filters.reasonCount'
    )
  })

  it('never invites classifying when nothing needs it', () => {
    setRows([makeRow()], 10)
    renderPage()
    expect(screen.queryByTestId('classification-pointer')).not.toBeInTheDocument()
  })

  it('shows overlapping reason counts only for a settled consistent result', () => {
    setRows([makeRow()], 10)
    pageResult.reviewCounts = {
      all: 5,
      'needs-category': 4,
      pending: 1,
      placeholder: 0,
      staged: 2,
      unclassified: 3,
    }
    renderPage()
    const reason = screen.getByLabelText('filters.reason') as HTMLSelectElement
    expect(
      Array.from(reason.options).filter((option) => option.text === 'filters.reasonCount')
    ).toHaveLength(6)
    expect(screen.getByText('filters.reasonOverlap')).toBeInTheDocument()
  })

  it('renders stored identity, signed amounts, and exception flags only when true', () => {
    const note = 'Private note that stays out of rows'
    setRows([
      makeRow({
        id: 'clean',
        description: 'Plain coffee',
        status: ' ' as never,
        category_name: 'Groceries',
        category_color: '#18783c',
        is_placeholder: 1,
        placeholder_status: 'resolved',
        source: 'manual',
        notes: note,
        import_fingerprint: 'fp-hidden',
        import_content_fingerprint: 'content-fp-hidden',
        staging_batch_id: 'batch-hidden',
        import_external_id: 'ext-hidden',
        matched_transaction_id: 'linked',
      }),
      makeRow({
        id: 'flagged',
        description: 'Flagged payee',
        amount: 123456789012,
        currency: 'EUR',
        date: '2026-03-01T00:00:00Z',
        status: 'pending',
        type: 'transfer',
        transfer_to_account_name: 'Savings',
        category_name: 'Parent Category',
        has_splits: 1,
        ledger_treatment: 'staged_no_balance_impact',
        reporting_treatment: 'exclude_from_cashflow',
        is_placeholder: 1,
        placeholder_status: 'unresolved',
        is_consumption_unclassified: 1,
        source: 'bank_import',
      }),
      makeRow({
        id: 'cleared',
        description: 'Paycheck',
        amount: 5000,
        currency: 'MXN',
        status: 'cleared',
        type: 'income',
        source: null,
        import_source: 'ofx',
        category_name: 'Salary',
      }),
    ])
    renderPage()

    expect(document.body.textContent?.toLowerCase()).not.toContain('approved')
    for (const secret of ['fp-hidden', 'content-fp-hidden', 'batch-hidden', 'ext-hidden', note])
      expect(document.body.textContent).not.toContain(secret)
    expect(document.querySelectorAll('[data-transaction-item="clean"]')).toHaveLength(1)

    const clean = row('clean')
    expect(clean.querySelectorAll('[data-transaction-flag]')).toHaveLength(0)
    expect(within(clean).getAllByText('Groceries').length).toBeGreaterThan(0)
    expect(clean.querySelector('[data-transaction-figure]')).toHaveTextContent(
      `−${native(1234, 'USD')}`
    )
    expect(clean.querySelector('[data-transaction-figure]')).toHaveClass('text-foreground')
    expect(clean.querySelector('[data-transaction-money]')).toHaveClass(
      'shrink-0',
      'whitespace-nowrap',
      'tabular-nums'
    )
    expect(within(clean).queryByRole('button', { name: 'list.edit' })).not.toBeInTheDocument()

    const flagged = row('flagged')
    expect(flagged).not.toHaveTextContent('T00:00:00Z')
    expect(flagged.textContent).toContain('Checking → Savings')
    for (const flag of ['status-pending', 'staged', 'placeholder', 'excluded'])
      expect(flagged.querySelector(`[data-transaction-flag="${flag}"]`)).not.toBeNull()
    // Classification work and import-source labels are not row chips.
    expect(flagged.querySelector('[data-transaction-flag="unclassified"]')).toBeNull()
    expect(flagged.querySelector('[data-transaction-flag="source"]')).toBeNull()
    expect(within(flagged).queryByText('bank import')).not.toBeInTheDocument()
    expect(within(flagged).queryByText('Parent Category')).not.toBeInTheDocument()
    const transferFigure = flagged.querySelector('[data-transaction-figure]')
    expect(transferFigure).toHaveClass('text-muted-foreground')
    expect(transferFigure).toHaveTextContent(native(123456789012, 'EUR'))
    expect(transferFigure?.textContent).not.toMatch(/^[+−-]/)
    expect(flagged.querySelector('[data-transaction-money]')).toHaveTextContent('EUR')
    const payee = within(flagged).getByTitle('Flagged payee')
    expect(payee.tagName).toBe('BUTTON')
    // The stretched title button makes the whole two-line row its target.
    expect(payee).toHaveClass('after:inset-0', 'focus-visible:ring-2', 'col-span-2')
    expect(payee.querySelector('span')).toHaveClass('line-clamp-2')

    const cleared = row('cleared')
    expect(cleared.querySelector('[data-transaction-figure]')).toHaveClass('text-success')
    expect(cleared.querySelector('[data-transaction-figure]')).toHaveTextContent(
      `+${native(5000, 'MXN')}`
    )
    // One visible currency marker; the code follows as screen-reader text for the bare symbol.
    expect(cleared.querySelector('[data-transaction-figure]')?.textContent).toBe('+MX$50.00')
    expect(cleared.querySelector('[data-transaction-money] .sr-only')).toHaveTextContent('MXN')
    expect(clean.querySelector('[data-transaction-figure]')?.textContent).toBe('\u2212$12.34')
    expect(clean.querySelector('[data-transaction-money] .sr-only')).toHaveTextContent('USD')
    // Cleared is the ordinary case: no chip.
    expect(cleared.querySelector('[data-transaction-flag]')).toBeNull()
    expect(cleared.querySelector('[data-transaction-flag="source"]')).toBeNull()
    expect(within(cleared).queryByText('ofx')).not.toBeInTheDocument()
    // Phones open the detail from the row; the pencil is a wider-screen shortcut.
    expect(within(cleared).getByRole('button', { name: 'list.edit' }).parentElement).toHaveClass(
      'max-md:hidden'
    )
    // The narrow second line is one ellipsized line beside the unwrapped amount.
    const meta = cleared.querySelector('[data-transaction-meta]')
    expect(meta).toHaveTextContent('Checking · Salary')
    expect(meta).toHaveClass('truncate', 'min-w-0', 'flex-1')
    expect(meta).toHaveAttribute('title', 'Checking · Salary')
  })

  it('groups by day only for date order and shows the date in each row otherwise', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 3, 2, 12))
    try {
      setRows([
        makeRow({ id: 'a', description: 'A', date: '2026-04-02' }),
        makeRow({ id: 'b', description: 'B', date: '2026-04-02' }),
        makeRow({ id: 'c', description: 'C', date: '2026-04-01' }),
        makeRow({ id: 'd', description: 'D', date: '2026-03-30' }),
        makeRow({ id: 'e', description: 'E', date: '2026-02-30' }),
      ])
      const user = userEvent.setup()
      renderPage()
      expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
        'dateHeaders.today',
        'dateHeaders.yesterday',
        'Monday, March 30, 2026',
        '2026-02-30',
      ])

      await user.selectOptions(screen.getByLabelText('list.sort'), 'amount:desc')
      expect(params().get('sort')).toBe('amount')
      expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0)
      expect(row('a')).toHaveTextContent('Apr 2, 2026')
      expect(row('e')).toHaveTextContent('2026-02-30')
    } finally {
      vi.useRealTimers()
    }
  })

  describe('editing in place', () => {
    const twoRows = () =>
      setRows([
        makeRow({ id: 'first', description: 'First' }),
        makeRow({ id: 'second', description: 'Second' }),
      ])
    const detail = () => screen.getByTestId('transaction-detail')
    const discardQuestion = () => screen.queryByRole('dialog', { name: 'dialog.discardTitle' })

    it('never edits the record a newer selection is replacing in the dock', async () => {
      dock(true)
      twoRows()
      renderPage()
      const staleEdit = screen.getByRole('button', { name: 'detail edit' })
      // The second click lands before the new selection has rendered, on the old record's Edit.
      act(() => {
        screen.getByRole('button', { name: 'Second' }).click()
        staleEdit.click()
      })
      await waitFor(() => expect(detail()).toHaveAttribute('data-id', 'second'))
      expect(params().get('selected')).toBe('second')
      expect(detail()).toHaveAttribute('data-editing', 'false')

      await userEvent.setup().click(screen.getByRole('button', { name: 'detail edit' }))
      expect(detail()).toHaveAttribute('data-id', 'second')
      expect(detail()).toHaveAttribute('data-editing', 'true')
      expect(params().get('selected')).toBe('second')
    })

    it('never edits the record a newer selection is replacing in the sheet', async () => {
      twoRows()
      renderPage('/transactions?selected=first')
      const sheet = await screen.findByRole('dialog', { name: 'detail.heading' })
      const staleEdit = within(sheet).getByRole('button', { name: 'detail edit' })
      act(() => {
        within(sheet).getByRole('button', { name: 'open related' }).click()
        staleEdit.click()
      })
      await waitFor(() => expect(detail()).toHaveAttribute('data-id', 'related-1'))
      expect(params().get('selected')).toBe('related-1')
      expect(detail()).toHaveAttribute('data-editing', 'false')
    })

    it('shows the newly chosen record before the browser can paint, not the previous one', async () => {
      dock(true)
      twoRows()
      renderPage()
      expect(detail()).toHaveAttribute('data-id', 'first')
      // Outside act, as in the browser: a transition would wait for a scheduler task, while a
      // flushSync navigation renders within the click's microtasks, before the next paint.
      const actEnvironment = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
      Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false)
      try {
        screen.getByRole('button', { name: 'Second' }).click()
        for (let tick = 0; tick < 50; tick += 1) await Promise.resolve()
        expect(detail()).toHaveAttribute('data-id', 'second')
      } finally {
        Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actEnvironment)
      }
      expect(params().get('selected')).toBe('second')
    })

    it('opens the row pencil record in the sheet in edit mode below 1920px, not in a modal', async () => {
      setRows([makeRow({ id: 'page-2-row', description: 'Page two record' })], 75)
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'list.edit' }))
      expect(params().get('selected')).toBe('page-2-row')
      const sheet = await screen.findByRole('dialog', { name: 'detail.heading' })
      expect(within(sheet).getByTestId('transaction-detail')).toHaveAttribute(
        'data-editing',
        'true'
      )
      expect(mockOpenTransactionDialog).not.toHaveBeenCalled()
    })

    it('switches the docked record to edit mode from its pencil and pins that record', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getAllByRole('button', { name: 'list.edit' })[1])
      expect(detail()).toHaveAttribute('data-id', 'second')
      expect(detail()).toHaveAttribute('data-editing', 'true')
      expect(params().get('selected')).toBe('second')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(mockOpenTransactionDialog).not.toHaveBeenCalled()

      await user.click(screen.getByRole('button', { name: 'detail cancel' }))
      expect(detail()).toHaveAttribute('data-editing', 'false')
      expect(detail()).toHaveAttribute('data-id', 'second')
    })

    it('asks before discarding unsaved edits when another row is selected', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      // The docked default record is pinned so a list refresh cannot swap it mid-edit.
      expect(params().get('selected')).toBe('first')

      // A clean editor gives way at once.
      await user.click(screen.getByRole('button', { name: 'Second' }))
      expect(discardQuestion()).not.toBeInTheDocument()
      expect(detail()).toHaveAttribute('data-id', 'second')
      expect(detail()).toHaveAttribute('data-editing', 'false')

      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      await user.click(screen.getByRole('button', { name: 'detail change' }))
      await user.click(screen.getByRole('button', { name: 'First' }))
      const question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })

      // Keep editing: nothing moves.
      await user.click(within(question).getByRole('button', { name: 'actions.cancel' }))
      await waitFor(() => expect(discardQuestion()).not.toBeInTheDocument())
      expect(detail()).toHaveAttribute('data-id', 'second')
      expect(detail()).toHaveAttribute('data-editing', 'true')
      expect(params().get('selected')).toBe('second')

      // Discard: the other record opens in view mode.
      await user.click(screen.getByRole('button', { name: 'First' }))
      await user.click(
        within(await screen.findByRole('dialog', { name: 'dialog.discardTitle' })).getByRole(
          'button',
          { name: 'dialog.discard' }
        )
      )
      await waitFor(() => expect(discardQuestion()).not.toBeInTheDocument())
      expect(params().get('selected')).toBe('first')
      expect(detail()).toHaveAttribute('data-id', 'first')
      expect(detail()).toHaveAttribute('data-editing', 'false')
    })

    it('leaves a clean edit on Escape at once and asks first when there are unsaved changes', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      await user.click(screen.getByRole('button', { name: 'detail escape' }))
      expect(discardQuestion()).not.toBeInTheDocument()
      expect(detail()).toHaveAttribute('data-editing', 'false')

      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      await user.click(screen.getByRole('button', { name: 'detail change' }))
      await user.click(screen.getByRole('button', { name: 'detail escape' }))
      const question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      expect(detail()).toHaveAttribute('data-editing', 'true')
      await user.click(within(question).getByRole('button', { name: 'dialog.discard' }))
      await waitFor(() => expect(detail()).toHaveAttribute('data-editing', 'false'))
      expect(detail()).toHaveAttribute('data-id', 'first')
    })

    it('edits in the sheet: Escape leaves edit mode first, and closing asks while changes are unsaved', async () => {
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'Second' }))
      const sheet = await screen.findByRole('dialog', { name: 'detail.heading' })
      await user.click(within(sheet).getByRole('button', { name: 'detail edit' }))
      expect(detail()).toHaveAttribute('data-editing', 'true')

      await user.keyboard('{Escape}')
      expect(detail()).toHaveAttribute('data-editing', 'false')
      expect(screen.getByRole('dialog', { name: 'detail.heading' })).toBeInTheDocument()

      await user.click(within(sheet).getByRole('button', { name: 'detail edit' }))
      await user.click(within(sheet).getByRole('button', { name: 'detail change' }))
      await user.click(within(sheet).getByRole('button', { name: 'actions.close' }))
      const question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      await user.click(within(question).getByRole('button', { name: 'actions.cancel' }))
      await waitFor(() => expect(discardQuestion()).not.toBeInTheDocument())
      expect(screen.getByRole('dialog', { name: 'detail.heading' })).toBeInTheDocument()
      expect(detail()).toHaveAttribute('data-editing', 'true')
      expect(params().get('selected')).toBe('second')

      await user.click(within(sheet).getByRole('button', { name: 'actions.close' }))
      await user.click(
        within(await screen.findByRole('dialog', { name: 'dialog.discardTitle' })).getByRole(
          'button',
          { name: 'dialog.discard' }
        )
      )
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'detail.heading' })).not.toBeInTheDocument()
      )
      expect(params().get('selected')).toBeNull()
    })

    it('asks before a tab switch or filter change and before leaving the page', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      await user.click(screen.getByRole('button', { name: 'detail change' }))

      await user.click(screen.getByRole('tab', { name: 'tabs.upcoming' }))
      let question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      await user.click(within(question).getByRole('button', { name: 'actions.cancel' }))
      await waitFor(() => expect(discardQuestion()).not.toBeInTheDocument())
      expect(params().get('tab')).toBeNull()

      await user.selectOptions(screen.getByLabelText('filters.type'), 'income')
      question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      await user.click(within(question).getByRole('button', { name: 'actions.cancel' }))
      await waitFor(() => expect(discardQuestion()).not.toBeInTheDocument())
      expect(params().get('type')).toBeNull()

      // A sidebar link or the command palette navigates through the router.
      navigateFromOutside('/accounts')
      question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      expect(window.location.pathname).toBe('/transactions')
      await user.click(within(question).getByRole('button', { name: 'dialog.discard' }))
      await waitFor(() => expect(window.location.pathname).toBe('/accounts'))
    })

    it('holds Back with unsaved edits: Cancel stays on the record, Discard goes back', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'Second' }))
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      await user.click(screen.getByRole('button', { name: 'detail change' }))

      navigateFromOutside(-1)
      let question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      await user.click(within(question).getByRole('button', { name: 'actions.cancel' }))
      await waitFor(() => expect(discardQuestion()).not.toBeInTheDocument())
      await waitFor(() => expect(params().get('selected')).toBe('second'))
      expect(detail()).toHaveAttribute('data-id', 'second')
      expect(detail()).toHaveAttribute('data-editing', 'true')

      navigateFromOutside(-1)
      question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      await user.click(within(question).getByRole('button', { name: 'dialog.discard' }))
      await waitFor(() => expect(params().get('selected')).toBeNull())
      await waitFor(() => expect(detail()).toHaveAttribute('data-id', 'first'))
      expect(detail()).toHaveAttribute('data-editing', 'false')
    })

    it('ends the edit when the Transactions link clears a docked default record', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      // Clean: nothing to ask; the edit still ends with the selection.
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      expect(params().get('selected')).toBe('first')
      navigateFromOutside('/transactions')
      await waitFor(() => expect(params().get('selected')).toBeNull())
      expect(discardQuestion()).not.toBeInTheDocument()
      expect(detail()).toHaveAttribute('data-id', 'first')
      expect(detail()).toHaveAttribute('data-editing', 'false')

      // Unsaved: asked first, and Discard ends the edit although the same record stays shown.
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      await user.click(screen.getByRole('button', { name: 'detail change' }))
      navigateFromOutside('/transactions')
      const question = await screen.findByRole('dialog', { name: 'dialog.discardTitle' })
      await user.click(within(question).getByRole('button', { name: 'dialog.discard' }))
      await waitFor(() => expect(params().get('selected')).toBeNull())
      expect(detail()).toHaveAttribute('data-id', 'first')
      expect(detail()).toHaveAttribute('data-editing', 'false')
    })

    it('holds every way out of the edit while a save is in flight', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      await user.click(screen.getByRole('button', { name: 'detail change' }))
      await user.click(screen.getByRole('button', { name: 'detail saving' }))

      await user.click(screen.getByRole('button', { name: 'Second' }))
      await user.click(screen.getByRole('tab', { name: 'tabs.upcoming' }))
      await user.click(screen.getByRole('button', { name: 'detail escape' }))
      navigateFromOutside('/accounts')
      await waitFor(() => expect(window.location.pathname).toBe('/transactions'))
      expect(discardQuestion()).not.toBeInTheDocument()
      expect(params().get('selected')).toBe('first')
      expect(params().get('tab')).toBeNull()
      expect(detail()).toHaveAttribute('data-id', 'first')
      expect(detail()).toHaveAttribute('data-editing', 'true')

      // A refused save leaves the edit open with its changes, and the guards ask again.
      await user.click(screen.getByRole('button', { name: 'detail save settled' }))
      await user.click(screen.getByRole('button', { name: 'Second' }))
      expect(await screen.findByRole('dialog', { name: 'dialog.discardTitle' })).toBeVisible()
    })

    it('keeps the docked editor through a resize below 1920px until the edit ends', async () => {
      dock(true)
      twoRows()
      const user = userEvent.setup()
      renderPage()
      await user.click(screen.getByRole('button', { name: 'detail edit' }))
      const pane = () => screen.getByRole('complementary', { name: 'detail.heading' })
      // Live docked, the page itself is bounded at 1920px; the pane just fills its row.
      expect(pane()).not.toHaveAttribute('data-dock-frozen')
      expect(pane()).not.toHaveClass('sticky')
      dock(false)
      // Any re-render reads the new width; the draft's editor stays where it is.
      await user.click(screen.getByRole('button', { name: 'detail change' }))
      expect(pane()).toContainElement(detail())
      expect(detail()).toHaveAttribute('data-editing', 'true')
      // Below 1920px the page is no longer bounded, so the pane bounds itself by the viewport
      // and sticks while the page scrolls: its middle scrolls and its actions stay in view.
      expect(pane()).toHaveAttribute('data-dock-frozen')
      expect(pane()).toHaveClass(
        'sticky',
        'top-0',
        'self-start',
        'flex-col',
        'overflow-hidden',
        'lg:h-[calc(100dvh-3.75rem)]'
      )
      // The list squeezes; the pane never makes the page wider than the window.
      const panel = screen.getByRole('tabpanel', { name: 'tabs.all' })
      expect(panel).toHaveClass(
        'min-w-0',
        'grid-cols-[minmax(0,1fr)_min(clamp(420px,26vw,600px),60%)]'
      )
      expect(panel).not.toHaveClass('flex-1')
      expect(screen.queryByRole('dialog', { name: 'detail.heading' })).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'detail cancel' }))
      // Once the edit ends, the narrow layout takes over with the same record in a sheet.
      const sheet = await screen.findByRole('dialog', { name: 'detail.heading' })
      expect(within(sheet).getByTestId('transaction-detail')).toHaveAttribute('data-id', 'first')
      expect(
        screen.queryByRole('complementary', { name: 'detail.heading' })
      ).not.toBeInTheDocument()
    })
  })

  it('shows the selected record in a sheet below 1920px and returns focus to its row', async () => {
    setRows([
      makeRow({ id: 'first', description: 'First' }),
      makeRow({ id: 'second', description: 'Second' }),
    ])
    const push = vi.spyOn(window.history, 'pushState')
    const user = userEvent.setup()
    renderPage()
    expect(screen.queryByTestId('transaction-detail')).not.toBeInTheDocument()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()

    const second = screen.getByRole('button', { name: 'Second' })
    await user.click(second)
    expect(push).toHaveBeenCalledTimes(1)
    expect(params().get('selected')).toBe('second')
    const sheet = await screen.findByRole('dialog', { name: 'detail.heading' })
    expect(within(sheet).getByTestId('transaction-detail')).toHaveAttribute('data-id', 'second')
    expect(second).toHaveAttribute('aria-current', 'true')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(params().get('selected')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Second' })).toHaveFocus())
    push.mockRestore()
  })

  it('restores a shared selection link and closes the sheet when the record is done', async () => {
    setRows([makeRow()])
    const user = userEvent.setup()
    renderPage('/transactions?selected=elsewhere')
    const sheet = await screen.findByRole('dialog', { name: 'detail.heading' })
    expect(within(sheet).getByTestId('transaction-detail')).toHaveAttribute('data-id', 'elsewhere')
    await user.click(within(sheet).getByRole('button', { name: 'detail done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(params().get('selected')).toBeNull()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'list.heading' })).toHaveFocus())
  })

  it('docks the first record beside the list at 1920px without writing history', async () => {
    dock(true)
    setRows([
      makeRow({ id: 'first', description: 'First' }),
      makeRow({ id: 'second', description: 'Second' }),
    ])
    const push = vi.spyOn(window.history, 'pushState')
    const user = userEvent.setup()
    renderPage()
    expect(window.location.search).toBe('')

    const aside = screen.getByRole('complementary', { name: 'detail.heading' })
    expect(within(aside).getByTestId('transaction-detail')).toHaveAttribute('data-id', 'first')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(push).not.toHaveBeenCalled()
    // The detail pane is clamped; the list takes the rest of the width.
    expect(screen.getByRole('tabpanel', { name: 'tabs.all' })).toHaveClass(
      'grid-cols-[minmax(0,1fr)_clamp(420px,26vw,600px)]'
    )

    await user.click(screen.getByRole('button', { name: 'Second' }))
    expect(push).toHaveBeenCalledTimes(1)
    expect(within(aside).getByTestId('transaction-detail')).toHaveAttribute('data-id', 'second')

    push.mockClear()
    screen.getByRole('button', { name: 'Second' }).focus()
    await user.keyboard('k')
    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus()
    expect(params().get('selected')).toBe('first')
    expect(push).not.toHaveBeenCalled()
    push.mockRestore()
  })

  it('ends a docked record that was deleted without a history entry Back could reopen', async () => {
    dock(true)
    setRows([
      makeRow({ id: 'first', description: 'First' }),
      makeRow({ id: 'second', description: 'Second' }),
    ])
    const user = userEvent.setup()
    renderPage('/transactions?type=expense')
    const push = vi.spyOn(window.history, 'pushState')

    // Showing the default first row: ending it writes nothing.
    await user.click(screen.getByRole('button', { name: 'detail done' }))
    expect(push).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?type=expense')

    await user.click(screen.getByRole('button', { name: 'Second' }))
    expect(push).toHaveBeenCalledTimes(1)
    expect(params().get('selected')).toBe('second')
    const entries = window.history.length

    push.mockClear()
    await user.click(screen.getByRole('button', { name: 'detail done' }))
    expect(push).not.toHaveBeenCalled()
    expect(window.history.length).toBe(entries)
    expect(params().get('selected')).toBeNull()
    expect(params().get('type')).toBe('expense')
    push.mockRestore()
  })

  it('opens the first row that was not just deleted while the list still shows the deleted one', async () => {
    const events = await vi.importActual<typeof QueryEvents>('@/lib/transaction-query-events')
    dock(true)
    setRows([
      makeRow({ id: 'just-deleted', description: 'Gone' }),
      makeRow({ id: 'still-here', description: 'Kept' }),
    ])
    events.invalidateTransactionPage('delete', 'just-deleted')
    renderPage()
    expect(screen.getByTestId('transaction-detail')).toHaveAttribute('data-id', 'still-here')
  })

  it('does not dock an empty result', () => {
    dock(true)
    renderPage()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })

  it('does not read the All page behind the Upcoming tab', async () => {
    const user = userEvent.setup()
    renderPage('/transactions?tab=upcoming&type=expense')
    expect(screen.getByTestId('upcoming')).toBeInTheDocument()
    expect(mockUseQuery).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: 'tabs.all' }))
    expect(mockUseQuery).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'expense' }))
  })

  it('moves row focus with J/K below 1920px without selecting, and never while typing', async () => {
    setRows([
      makeRow({ id: 'first', description: 'First' }),
      makeRow({ id: 'second', description: 'Second' }),
    ])
    const user = userEvent.setup()
    renderPage()

    screen.getByRole('button', { name: 'First' }).focus()
    await user.keyboard('j')
    expect(screen.getByRole('button', { name: 'Second' })).toHaveFocus()
    expect(params().get('selected')).toBeNull()

    const search = screen.getByLabelText('filters.search')
    await user.click(search)
    await user.keyboard('j')
    expect(search).toHaveFocus()
    expect(search).toHaveValue('j')
  })

  it('supports numbered paging and page sizes; a scope change restarts paging and selection', async () => {
    dock(true)
    setRows([makeRow()], 150)
    const user = userEvent.setup()
    renderPage('/transactions?selected=tx-1')

    await user.click(screen.getAllByRole('button', { name: 'pagination.page' })[1])
    expect(params().get('page')).toBe('2')
    expect(params().get('selected')).toBe('tx-1')

    await user.selectOptions(screen.getByLabelText('pagination.rows'), '25')
    expect(params().get('pageSize')).toBe('25')
    expect(params().get('page')).toBeNull()
    expect(params().get('selected')).toBeNull()
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, pageSize: 25 })
    )
  })

  it('reads 25 rows by default on phones unless the address names a page size', async () => {
    matchScreens('(max-width: 47.99rem)')
    setRows([makeRow()], 150)
    const user = userEvent.setup()
    const view = renderPage()
    expect(mockUseQuery).toHaveBeenLastCalledWith(expect.objectContaining({ pageSize: 25 }))
    expect(params().get('pageSize')).toBeNull()

    await user.selectOptions(screen.getByLabelText('pagination.rows'), '50')
    expect(params().get('pageSize')).toBe('50')
    expect(mockUseQuery).toHaveBeenLastCalledWith(expect.objectContaining({ pageSize: 50 }))

    await user.selectOptions(screen.getByLabelText('pagination.rows'), '25')
    expect(params().get('pageSize')).toBeNull()
    view.unmount()

    renderPage('/transactions?pageSize=50')
    expect(mockUseQuery).toHaveBeenLastCalledWith(expect.objectContaining({ pageSize: 50 }))
    expect(params().get('pageSize')).toBe('50')
  })

  it('folds the filter fields behind one Filters button with an active count on phones', async () => {
    setRows([makeRow()])
    const user = userEvent.setup()
    renderPage('/transactions?type=expense&account=account-1&search=coffee')

    const toggle = screen.getByRole('button', { name: /^filters\.phoneToggle/ })
    expect(toggle).toHaveClass('md:hidden')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    // Search stays visible; it is not counted behind the button.
    expect(toggle).toHaveTextContent('2')
    const typeField = screen.getByLabelText('filters.type').closest('label')
    expect(typeField).toHaveClass('max-md:hidden')
    expect(screen.getByRole('searchbox').closest('label')).not.toHaveClass('max-md:hidden')

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(typeField).not.toHaveClass('max-md:hidden')
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')).toContainElement(
      typeField
    )
  })

  it('pages from the list header on phones and keeps the end pager in the flow', async () => {
    setRows([makeRow()], 150)
    const user = userEvent.setup()
    renderPage()
    const pager = screen.getByRole('navigation', { name: 'pagination.label' })
    expect(pager.closest('.max-md\\:sticky')).toBeNull()

    const quick = screen.getByRole('navigation', { name: 'pagination.quick' })
    expect(quick).toHaveClass('sm:hidden')
    expect(within(quick).getByRole('button', { name: 'pagination.previous' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await user.click(within(quick).getByRole('button', { name: 'pagination.next' }))
    expect(params().get('page')).toBe('2')
  })

  it('has no header paging when everything fits on one page', () => {
    setRows([makeRow()])
    renderPage()
    expect(screen.queryByRole('navigation', { name: 'pagination.quick' })).not.toBeInTheDocument()
  })

  it('formats amounts and totals in the UI language while keeping native codes', () => {
    uiLanguage = 'es'
    setRows([makeRow({ id: 'es-row', amount: 123456, currency: 'MXN' })])
    pageResult.money = {
      income: { complete: true, amounts: [] },
      spending: { complete: true, amounts: [{ currency: 'MXN', centavos: 123456 }] },
    }
    renderPage()

    // Spanish separators may use no-break spaces; text matchers collapse whitespace.
    const spanish = formatNativeMoney(123456, 'MXN', 'es', 'separate').replace(/\s+/g, ' ')
    expect(spanish).not.toBe(native(123456, 'MXN'))
    expect(row('es-row').querySelector('[data-transaction-figure]')).toHaveTextContent(
      `−${spanish}`
    )
    // The code is shown exactly once, whether the formatter wrote it or a label adds it.
    expect(
      row('es-row').querySelector('[data-transaction-money]')?.textContent?.match(/MXN/g)
    ).toHaveLength(1)
    // The spending figure stays plain: the UI-language amount without a sign.
    const spending = within(screen.getByRole('region', { name: 'totals.label' })).getByRole('tab', {
      name: 'totals.spending',
    })
    expect(spending).toHaveTextContent(spanish)
    expect(spending).not.toHaveTextContent('−')
  })

  it('opens a related record and shows all related records through the list filters', async () => {
    setRows([makeRow()])
    const user = userEvent.setup()
    renderPage('/transactions?selected=tx-1')
    const sheet = await screen.findByRole('dialog', { name: 'detail.heading' })

    await user.click(within(sheet).getByRole('button', { name: 'open related' }))
    expect(params().get('selected')).toBe('related-1')

    await user.click(
      within(screen.getByRole('dialog', { name: 'detail.heading' })).getByRole('button', {
        name: 'show all related',
      })
    )
    expect(params().get('search')).toBe('Coffee')
    expect(params().get('account')).toBe('account-1')
    expect(params().get('selected')).toBeNull()
  })

  it('clamps to the last real page once the current result settles', async () => {
    setRows([makeRow({ id: 'last-row' })], 26)
    renderPage('/transactions?page=2&pageSize=25')
    setRows([], 25)
    rerenderPage()
    await waitFor(() => expect(params().get('page')).toBeNull())
    expect(mockUseQuery).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }))
  })

  it('does not clamp from a loading or failed result', () => {
    setRows([], 0)
    pageResult = { ...pageResult, hasResult: false, isLoading: true, totalsLoading: true }
    renderPage('/transactions?page=3')
    expect(params().get('page')).toBe('3')
  })

  it('keeps keyboard focus on Next when it reaches the last page', async () => {
    const user = userEvent.setup()
    setRows([makeRow()], 40)
    renderPage('/transactions?pageSize=25')
    const next = screen.getAllByRole('button', { name: 'pagination.next' })[0]
    next.focus()
    await user.keyboard('{Enter}')
    expect(params().get('page')).toBe('2')
    await waitFor(() => expect(next).toHaveAttribute('aria-disabled', 'true'))
    expect(next).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(params().get('page')).toBe('2')
    expect(next).toHaveFocus()
  })

  it('pushes one history entry per filter under StrictMode, replaces while typing, and restores Back', async () => {
    const push = vi.spyOn(window.history, 'pushState')
    const replace = vi.spyOn(window.history, 'replaceState')
    const user = userEvent.setup()
    renderPage('/transactions', { strict: true })
    expect(push).not.toHaveBeenCalled()

    await user.selectOptions(screen.getByLabelText('filters.type'), 'expense')
    expect(push).toHaveBeenCalledTimes(1)
    expect(params().get('type')).toBe('expense')

    push.mockClear()
    await act(async () => {
      window.history.back()
    })
    // Back changes window.location before the router commits the new selection.
    await waitFor(() => {
      expect(params().get('type')).toBeNull()
      expect(screen.getByLabelText('filters.type')).toHaveValue('all')
    })
    expect(push).not.toHaveBeenCalled()

    replace.mockClear()
    await user.type(screen.getByLabelText('filters.search'), 'a')
    expect(push).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalled()
    expect(params().get('search')).toBe('a')

    setRows([makeRow({ description: 'Round trip' })], 80)
    push.mockClear()
    replace.mockClear()
    act(() => {
      window.history.pushState(
        null,
        '',
        '/transactions?search=cafe&type=income&account=account-9&category=food&dateFrom=2026-01-01&dateTo=2026-02-01&status=pending&currency=EUR&page=2&pageSize=25&sort=amount&direction=asc'
      )
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    push.mockClear()
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: 'cafe',
        type: 'income',
        account: 'account-9',
        category: 'food',
        dateFrom: '2026-01-01',
        dateTo: '2026-02-01',
        status: 'pending',
        currency: 'EUR',
        sort: 'amount',
        direction: 'asc',
        page: 2,
        pageSize: 25,
      })
    )
    expect(screen.getByLabelText('filters.search')).toHaveValue('cafe')
    expect(replace).not.toHaveBeenCalled()
    push.mockRestore()
    replace.mockRestore()
  })

  it('keeps both of two address changes made before the page re-renders', () => {
    setRows([makeRow()], 150)
    renderPage()
    const type = screen.getByLabelText('filters.type')
    const sort = screen.getByLabelText('list.sort')
    // Captured now: the selection sheet below hides the page from the accessibility tree.
    const upcomingTab = screen.getByRole('tab', { name: 'tabs.upcoming' })
    const rowsSelect = screen.getByLabelText('pagination.rows') as HTMLSelectElement
    // Both changes land in one batch: the second must build on the first, not the stale render.
    act(() => {
      ;(type as HTMLSelectElement).value = 'income'
      type.dispatchEvent(new Event('change', { bubbles: true }))
      ;(sort as HTMLSelectElement).value = 'amount:desc'
      sort.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(params().get('type')).toBe('income')
    expect(params().get('sort')).toBe('amount')

    act(() => {
      within(screen.getByRole('navigation', { name: 'pagination.label' }))
        .getByRole('button', { name: 'pagination.next' })
        .click()
      screen.getByRole('button', { name: 'Coffee' }).click()
    })
    expect(params().get('page')).toBe('2')
    expect(params().get('selected')).toBe('tx-1')
    expect(params().get('type')).toBe('income')

    act(() => {
      upcomingTab.click()
      rowsSelect.value = '100'
      rowsSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(params().get('tab')).toBe('upcoming')
    expect(params().get('pageSize')).toBe('100')
    expect(params().get('type')).toBe('income')
  })

  it('keeps archived accounts available for historical filters', () => {
    accounts = [{ id: 'live', name: 'Live', is_archived: 0 }]
    archivedAccounts = [{ id: 'old', name: 'Old', is_archived: 1 }]
    renderPage()
    const account = screen.getByLabelText('filters.account') as HTMLSelectElement
    expect(Array.from(account.options).map((option) => option.value)).toEqual([
      'all',
      'live',
      'old',
    ])
    expect(account.options[2].text).toBe('filters.archivedAccount')
  })

  it('shows a retryable error when the first read fails and a no-match state with Clear', async () => {
    pageResult.error = 'read failed'
    renderPage('/transactions?type=income')
    expect(screen.getByRole('alert')).toHaveTextContent('read failed')

    setRows([])
    rerenderPage()
    expect(screen.getByText('noMatching')).toBeInTheDocument()
    await userEvent.setup().click(
      within(screen.getByRole('region', { name: 'list.heading' })).getByRole('button', {
        name: 'filters.clear',
      })
    )
    expect(window.location.search).toBe('')
  })
})

function row(id: string): HTMLElement {
  return document.querySelector(`[data-transaction-item="${id}"]`) as HTMLElement
}
