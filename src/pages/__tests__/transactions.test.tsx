import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter } from 'react-router'
import { Transactions } from '../transactions'
import { transactionDateBounds } from '@/lib/transaction-date-presets'
import { formatNativeMoney } from '@/lib/money'
import type { TransactionPageResult, TransactionPageRow } from '@/lib/transaction-query'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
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
  TransactionDetail: ({ id, onClose }: { id: string; onClose: () => void }) => (
    <div data-testid="transaction-detail" data-id={id}>
      <button type="button" onClick={onClose}>
        detail done
      </button>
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
let pageResult: TransactionPageResult & { isLoading: boolean; error: string | null }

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
vi.mock('@/lib/transaction-query-events', () => ({
  invalidateTransactionPage: (reason: string) => mockInvalidate(reason),
}))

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
    isLoading: false,
    error: null,
  }
}

function renderPage(url = '/transactions', { strict = false } = {}) {
  window.history.replaceState(null, '', url)
  const page = (
    <BrowserRouter>
      <Transactions />
    </BrowserRouter>
  )
  return render(strict ? <StrictMode>{page}</StrictMode> : page)
}

function params(): URLSearchParams {
  return new URLSearchParams(window.location.search)
}

const native = (centavos: number, currency: string) =>
  formatNativeMoney(centavos, currency, undefined, 'separate')

function dock(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: matches && query === '(min-width: 1920px)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
}

describe('Transactions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    accounts = []
    archivedAccounts = []
    categories = []
    mockFetchAccounts.mockResolvedValue(undefined)
    mockFetchCategories.mockResolvedValue(undefined)
    setRows([])
    mockUseQuery.mockImplementation(() => pageResult)
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'matchMedia')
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
    expect(screen.getAllByRole('button', { name: 'addTransaction' })[0]).toBeVisible()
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

  it('shows three equal summary modules with per-currency totals that are never added', () => {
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
    const modules = within(totals).getAllByRole('group')
    expect(modules.map((module) => module.getAttribute('aria-label'))).toEqual([
      'totals.matching',
      'totals.income',
      'totals.spending',
    ])
    expect(totals).toHaveClass('sm:grid-cols-3')
    expect(within(modules[0]).getByText('totals.count')).toBeInTheDocument()
    const income = within(modules[1]).getByText(`+${native(500000, 'MXN')}`)
    expect(income).toHaveClass('text-success')
    expect(within(modules[2]).getByText(`−${native(2500, 'EUR')}`)).toHaveClass('text-foreground')
    expect(within(modules[2]).getByText(`−${native(1234, 'USD')}`)).toBeInTheDocument()
    expect(modules[2]).not.toHaveTextContent(native(3734, 'USD'))
  })

  it('withholds incomplete totals with their reason and hides figures while loading or failed', () => {
    setRows([makeRow()])
    pageResult.money = {
      income: { complete: false, reason: 'currency' },
      spending: { complete: true, amounts: [] },
    }
    const view = renderPage()
    const income = screen.getByRole('group', { name: 'totals.income' })
    expect(income).toHaveTextContent('totals.incomplete')
    expect(income).toHaveTextContent('totals.incompleteReason.currency')
    expect(income).not.toHaveTextContent('0.00')
    expect(screen.getByRole('group', { name: 'totals.spending' })).toHaveTextContent('totals.none')

    pageResult = { ...pageResult, isLoading: true }
    view.rerender(
      <BrowserRouter>
        <Transactions />
      </BrowserRouter>
    )
    expect(screen.getByRole('region', { name: 'totals.label' })).toHaveAttribute(
      'aria-busy',
      'true'
    )
    expect(screen.queryByText('totals.count')).not.toBeInTheDocument()

    pageResult = { ...pageResult, isLoading: false, error: 'read failed' }
    view.rerender(
      <BrowserRouter>
        <Transactions />
      </BrowserRouter>
    )
    expect(screen.getAllByText('totals.unavailable')).toHaveLength(3)
    expect(screen.queryByText('totals.count')).not.toBeInTheDocument()
  })

  it('points unclassified work to the assistant and filters to it without a bulk action', async () => {
    setRows([makeRow({ is_consumption_unclassified: 1 })], 10)
    pageResult.reviewCounts = { ...pageResult.reviewCounts, all: 4, unclassified: 3 }
    const user = userEvent.setup()
    renderPage('/transactions?type=expense&page=2')

    const pointer = screen.getByTestId('classification-pointer')
    expect(pointer).toHaveTextContent('pointer.needClassifying')
    await user.click(within(pointer).getByRole('button', { name: 'pointer.showThem' }))
    expect(params().get('reviewReason')).toBe('unclassified')
    expect(params().get('type')).toBe('expense')
    expect(params().get('page')).toBeNull()

    expect(screen.getByTestId('classification-pointer')).toHaveTextContent('pointer.showing')
    await user.click(screen.getByRole('button', { name: 'pointer.clear' }))
    expect(params().get('reviewReason')).toBeNull()
  })

  it.each([
    ['loading', { isLoading: true }],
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
    for (const flag of ['status-pending', 'staged', 'placeholder', 'unclassified', 'excluded'])
      expect(flagged.querySelector(`[data-transaction-flag="${flag}"]`)).not.toBeNull()
    expect(flagged.querySelector('[data-transaction-flag="unclassified"]')).toHaveAttribute(
      'title',
      'review.reason'
    )
    expect(flagged.querySelector('[data-transaction-flag="source"]')).toHaveAttribute(
      'title',
      'bank_import'
    )
    expect(within(flagged).getByText('bank import')).toBeInTheDocument()
    expect(within(flagged).queryByText('Parent Category')).not.toBeInTheDocument()
    const transferFigure = flagged.querySelector('[data-transaction-figure]')
    expect(transferFigure).toHaveClass('text-muted-foreground')
    expect(transferFigure).toHaveTextContent(native(123456789012, 'EUR'))
    expect(transferFigure?.textContent).not.toMatch(/^[+−-]/)
    expect(flagged.querySelector('[data-transaction-money]')).toHaveTextContent('EUR')
    const payee = within(flagged).getByTitle('Flagged payee')
    expect(payee.tagName).toBe('BUTTON')
    expect(payee).toHaveClass('min-h-11', 'focus-visible:ring-2')
    expect(payee.querySelector('span')).toHaveClass('line-clamp-2')

    const cleared = row('cleared')
    expect(cleared.querySelector('[data-transaction-figure]')).toHaveClass('text-success')
    expect(cleared.querySelector('[data-transaction-figure]')).toHaveTextContent(
      `+${native(5000, 'MXN')}`
    )
    expect(cleared.querySelector('[data-transaction-flag="source"]')).toHaveTextContent('ofx')
    expect(within(cleared).getByRole('button', { name: 'list.edit' })).toHaveClass('!h-11')
  })

  it('groups by day only for date order and shows the date in each row otherwise', async () => {
    setRows([
      makeRow({ id: 'a', description: 'A', date: '2026-04-02' }),
      makeRow({ id: 'b', description: 'B', date: '2026-04-02' }),
      makeRow({ id: 'c', description: 'C', date: '2026-04-01' }),
    ])
    const user = userEvent.setup()
    renderPage()
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      '2026-04-02',
      '2026-04-01',
    ])

    await user.selectOptions(screen.getByLabelText('list.sort'), 'amount:desc')
    expect(params().get('sort')).toBe('amount')
    expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0)
    expect(row('a')).toHaveTextContent('2026-04-02')
  })

  it('opens the editor from the row pencil only for editable rows', async () => {
    setRows([makeRow({ id: 'page-2-row', description: 'Page two record' })], 75)
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'list.edit' }))
    expect(mockOpenTransactionDialog).toHaveBeenCalledExactlyOnceWith('page-2-row')
    expect(params().get('selected')).toBeNull()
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
    expect(screen.getByRole('tabpanel')).toHaveClass('grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]')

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

  it('clamps to the last real page once the current result settles', async () => {
    setRows([makeRow({ id: 'last-row' })], 26)
    const view = renderPage('/transactions?page=2&pageSize=25')
    setRows([], 25)
    view.rerender(
      <BrowserRouter>
        <Transactions />
      </BrowserRouter>
    )
    await waitFor(() => expect(params().get('page')).toBeNull())
    expect(mockUseQuery).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }))
  })

  it('does not clamp from a loading or failed result', () => {
    setRows([], 0)
    pageResult.isLoading = true
    renderPage('/transactions?page=3')
    expect(params().get('page')).toBe('3')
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
    await waitFor(() => expect(params().get('type')).toBeNull())
    expect(push).not.toHaveBeenCalled()
    expect(screen.getByLabelText('filters.type')).toHaveValue('all')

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
    const view = renderPage('/transactions?type=income')
    expect(screen.getByRole('alert')).toHaveTextContent('read failed')

    setRows([])
    view.rerender(
      <BrowserRouter>
        <Transactions />
      </BrowserRouter>
    )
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
