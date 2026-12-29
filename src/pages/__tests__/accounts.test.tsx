import { afterEach, describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest'
import { instrumentIdentityKey, type HoldingValuationInput } from '@shikin/finance-core/valuation'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router'
import { Accounts } from '../accounts'
import { useCurrencyStore } from '@/stores/currency-store'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

function CurrentLocation() {
  const location = useLocation()
  return <div data-testid="location">{location.pathname + location.search}</div>
}

function renderAccounts(path = '/accounts') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Accounts />
      <CurrentLocation />
    </MemoryRouter>
  )
}

async function openAccount(user: ReturnType<typeof userEvent.setup>, name: string) {
  const detail = screen.queryByRole('article', { name })
  if (detail) return detail
  // Below 1920px the pane is a modal sheet; close it to reach the table again.
  const close = screen.queryByRole('button', { name: 'actions.close' })
  if (close) {
    await user.click(close)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  }
  await user.click(screen.getByRole('link', { name }))
  return screen.findByRole('article', { name })
}

/** A window that starts `wide` (1920px or more) or narrower; the returned function resizes it. */
function screenWidth(wide: boolean) {
  const listeners = new Set<() => void>()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      get matches() {
        return query === '(min-width: 1920px)' && wide
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }),
  })
  onTestFinished(() => {
    Reflect.deleteProperty(window, 'matchMedia')
  })
  return (next: boolean) =>
    act(() => {
      wide = next
      for (const listener of listeners) listener()
    })
}

async function chooseAccountAction(
  user: ReturnType<typeof userEvent.setup>,
  accountName: string,
  actionName: string
) {
  const card = await openAccount(user, accountName)
  await user.click(within(card).getByRole('button', { name: `actions.more — ${accountName}` }))
  await user.click(within(card).getByRole('button', { name: actionName }))
}

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

vi.mock('@/components/ui/safe-chart', () => ({
  SafeChart: (props: { children: React.ReactNode }) => <div>{props.children}</div>,
}))

vi.mock('recharts', () => ({
  LineChart: ({
    children,
    data,
  }: {
    children?: React.ReactNode
    data?: Array<{ sourceIndex?: number; amountCentavos?: number; utcTimestamp?: number }>
  }) => (
    <div
      data-testid="line-chart"
      data-count={data?.length ?? 0}
      data-source-indexes={data?.map((point) => point.sourceIndex).join(',')}
      data-utc={data?.map((point) => point.utcTimestamp).join(',')}
      data-cents={data?.map((point) => point.amountCentavos).join(',')}
    >
      {children}
    </div>
  ),
  AreaChart: ({ children, data }: { children?: React.ReactNode; data?: unknown[] }) => (
    <div data-testid="area-chart" data-count={data?.length ?? 0}>
      {children}
    </div>
  ),
  Line: (props: { strokeWidth?: number }) => (
    <div data-testid="line-series" data-stroke-width={props.strokeWidth} />
  ),
  Area: (props: { baseValue?: number }) => (
    <div data-testid="area-series" data-base={String(props.baseValue)} />
  ),
  XAxis: (props: {
    scale?: string
    dataKey?: string
    type?: string
    domain?: number[]
    ticks?: number[]
  }) => (
    <div
      data-testid="x-axis"
      data-scale={props.scale}
      data-key={String(props.dataKey)}
      data-type={props.type}
      data-domain={props.domain?.join(',')}
      data-ticks={props.ticks?.join(',')}
    />
  ),
  YAxis: (props: { domain?: number[]; ticks?: number[]; width?: number }) => (
    <div
      data-testid="y-axis"
      data-domain={props.domain?.join(',')}
      data-ticks={props.ticks?.join(',')}
      data-width={props.width}
    />
  ),
  ComposedChart: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="kpi-composed-chart">{children}</div>
  ),
  Bar: () => null,
  CartesianGrid: () => <div data-testid="h-grid" />,
  Tooltip: () => null,
  ReferenceLine: (props: { y?: number }) => <div data-testid="zero-line" data-y={props.y} />,
}))

const i18nLanguage = vi.hoisted(() => ({ current: 'en' }))

vi.mock('react-i18next', () => ({
  useTranslation: (namespace: string) => ({
    t: (key: string, options?: Record<string, unknown>) =>
      key === 'action' && namespace === 'cardPayments'
        ? 'statements.action'
        : key.startsWith('activity.') && options
          ? `${key} ${Object.values(options).join(' ')}`
          : key,
    i18n: { language: i18nLanguage.current, changeLanguage: vi.fn() },
  }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

vi.mock('@/components/accounts/account-maintenance-dialog', () => ({
  AccountMaintenanceDialog: ({
    account,
    open,
    onOpenChange,
  }: {
    account: { name: string }
    open: boolean
    onOpenChange: (open: boolean) => void
  }) => (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent>
          <DialogTitle>{`Maintain ${account.name}`}</DialogTitle>
          <DialogDescription>Maintenance actions</DialogDescription>
          <span role="status">errors.savedRefreshFailed</span>
          <label>
            Draft note
            <input />
          </label>
          <button onClick={() => onOpenChange(false)}>Close maintenance</button>
        </DialogContent>
      )}
    </Dialog>
  ),
}))
vi.mock('@/components/accounts/card-statements-dialog', async () => {
  const { Dialog, DialogContent, DialogDescription, DialogTitle } =
    await import('@/components/ui/dialog')
  return {
    CardStatementsDialog: ({
      account,
      open,
      onOpenChange,
      onChanged,
    }: {
      account: { name: string }
      open: boolean
      onOpenChange: (open: boolean) => void
      onChanged: () => void
    }) => (
      <Dialog open={open} onOpenChange={onOpenChange}>
        {open && (
          <DialogContent>
            <DialogTitle>{`Statements ${account.name}`}</DialogTitle>
            <DialogDescription>Statement actions</DialogDescription>
            <button onClick={onChanged}>Change statement</button>
            <button onClick={() => onOpenChange(false)}>Close statements</button>
          </DialogContent>
        )}
      </Dialog>
    ),
  }
})

vi.mock('@/components/shared/confirm-dialog', async () => {
  const { Dialog, DialogContent, DialogDescription, DialogTitle } =
    await import('@/components/ui/dialog')
  return {
    ConfirmDialog: ({
      open,
      onOpenChange,
      onConfirm,
      title,
    }: {
      open: boolean
      onOpenChange: (open: boolean) => void
      onConfirm: () => void
      title: string
    }) => (
      <Dialog open={open} onOpenChange={onOpenChange}>
        {open ? (
          <DialogContent data-testid="confirm-dialog">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>Confirmation</DialogDescription>
            <button onClick={() => onOpenChange(false)}>Cancel</button>
            <button onClick={onConfirm}>Confirm</button>
          </DialogContent>
        ) : null}
      </Dialog>
    ),
  }
})

const mockFetch = vi.fn().mockResolvedValue(undefined)
const mockRemove = vi.fn()
const mockArchive = vi.fn()
const mockUnarchive = vi.fn()
const mockSetPrimary = vi.fn()
const mockOpenAccountDialog = vi.fn()
const mockOpenTransactionDialog = vi.fn()
const mockActivity = vi.hoisted(() => vi.fn())
const mockQuery = vi.hoisted(() => vi.fn())

vi.mock('@/lib/database', () => ({
  query: (sql: string, params?: unknown[]) => mockQuery(sql, params),
}))

vi.mock('@/lib/transaction-query', () => ({
  queryAccountActivityPage: mockActivity,
}))

let mockAccounts: unknown[] = []
let mockArchivedAccounts: unknown[] = []
let mockIsLoading = false
let mockFetchError: string | null = null
let mockBalanceHistory = new Map<string, Array<{ date: string; balance: number }>>()
const mockLoadBalanceHistory = vi.fn().mockResolvedValue([])

vi.mock('@/stores/ui-store', () => ({
  useUIStore: (
    selector?: (state: { openTransactionDialog: typeof mockOpenTransactionDialog }) => unknown
  ) => {
    const state = {
      openAccountDialog: mockOpenAccountDialog,
      openTransactionDialog: mockOpenTransactionDialog,
    }
    return selector ? selector(state) : state
  },
}))

vi.mock('@/stores/account-store', () => ({
  useAccountStore: (selector?: (state: { fetch: typeof mockFetch }) => unknown) => {
    const state = {
      accounts: mockAccounts,
      isLoading: mockIsLoading,
      fetchError: mockFetchError,
      fetch: mockFetch,
      archivedAccounts: mockArchivedAccounts,
      archive: mockArchive,
      unarchive: mockUnarchive,
      setPrimary: mockSetPrimary,
      remove: mockRemove,
      balanceHistory: mockBalanceHistory,
      loadBalanceHistory: mockLoadBalanceHistory,
    }
    return selector ? selector(state) : state
  },
}))

let mockInvestments: unknown[] = []
let mockValuationInputs: HoldingValuationInput[] | null = []
const mockFetchInvestments = vi.fn().mockResolvedValue(undefined)

vi.mock('@/stores/investment-store', () => {
  const state = () => ({
    investments: mockInvestments,
    valuationInputs: mockValuationInputs,
    isLoading: false,
    loaded: true,
    fetchError: null,
    fetch: mockFetchInvestments,
    remove: vi.fn(),
    getById: () => undefined,
    refreshFailures: {},
    setRefreshFailures: vi.fn(),
  })
  return {
    useInvestmentStore: Object.assign(
      (selector?: (value: ReturnType<typeof state>) => unknown) =>
        selector ? selector(state()) : state(),
      { getState: state }
    ),
  }
})

/** A priced holding, valued in its own currency, which is also the main currency. */
const holding = (id: string, accountId: string | null, symbol: string) => ({
  id,
  account_id: accountId,
  symbol,
  name: `${symbol} Inc.`,
  type: 'stock',
  currency: 'USD',
  quantityDecimal: '2',
  currentPriceDecimal: '50',
  currentPriceCurrency: 'USD',
  lastPriceDate: '2026-09-21',
  marketValue: 10_000,
  convertedMarketValue: 10_000,
  costBasis: 8_000,
  convertedCostBasis: 8_000,
  gainLoss: 2_000,
  gainLossPercent: 25,
  priceProvider: 'manual',
  valuationComplete: true,
  valuationReasons: [],
})

/** The same holding as the ownership valuation reads it: `quantity` USD units at `price`. */
const valuationInput = (
  id: string,
  accountId: string | null,
  quantity: string,
  price: string | null
): HoldingValuationInput => {
  const identity = {
    assetType: 'stock' as const,
    provider: 'manual' as const,
    instrumentId: id,
    exchange: '',
    quoteCurrency: 'USD',
  }
  const instrumentKey = instrumentIdentityKey(identity)
  return {
    id,
    accountId,
    assetType: 'stock',
    quantityDecimal: quantity,
    costCurrency: 'USD',
    costBasisKnown: false,
    avgCostBasisDecimal: null,
    instrumentKey,
    price:
      price === null
        ? null
        : { ...identity, instrumentKey, unitPriceDecimal: price, quoteDate: '2026-09-21' },
  }
}

const fxRate = (fromCurrency: string, toCurrency: string, rateDecimal: string) => ({
  id: `${fromCurrency}-${toCurrency}-${rateDecimal}`,
  fromCurrency,
  toCurrency,
  rateDecimal,
  effectiveFrom: '2000-01-01',
  supersedesRateId: null,
  createdAt: '2000-01-01T00:00:00Z',
  sourceNote: null,
})

describe('Accounts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRemove.mockReset()
    mockArchive.mockReset()
    mockUnarchive.mockReset()
    mockSetPrimary.mockReset()
    mockAccounts = []
    mockArchivedAccounts = []
    mockInvestments = []
    mockValuationInputs = []
    mockIsLoading = false
    mockFetchError = null
    mockBalanceHistory = new Map()
    mockLoadBalanceHistory.mockReset()
    mockLoadBalanceHistory.mockResolvedValue([])
    mockQuery.mockReset()
    mockQuery.mockResolvedValue([])
    mockActivity.mockReset()
    mockActivity.mockResolvedValue({ rows: [], hasNext: false })
    useCurrencyStore.setState({ mainCurrency: 'USD', preferredCurrency: 'USD', manualRates: [] })
    // History windows count back from the LOCAL calendar day; pin local noon on 2026-09-21 so
    // every time zone (UTC-11 to UTC+14) has the same "today" and window starts.
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date(2026, 8, 21, 12, 0, 0),
      shouldAdvanceTime: true,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('calls fetch on mount', () => {
    renderAccounts()

    expect(mockFetch).toHaveBeenCalled()
  })

  it('renders loading state', () => {
    mockIsLoading = true

    const { container } = renderAccounts()

    // Loading state renders skeleton, not the account cards
    expect(screen.queryByText('empty.title')).not.toBeInTheDocument()
    expect(container.querySelector('.skeleton')).toBeInTheDocument()
    expect(container.querySelector('[class*="xl:grid-cols-"]')).not.toBeInTheDocument()
    expect(container.querySelector('[data-kpi-chart]')).not.toBeInTheDocument()
  })

  it('keeps the account rows visible during background refresh', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-1',
        name: 'Checking',
        type: 'checking',
        currency: 'USD',
        balance: 250000,
        account_mode: 'transactional',
      },
    ]
    mockIsLoading = true

    renderAccounts()

    expect(screen.getByRole('link', { name: 'Checking' })).toBeInTheDocument()
    // The page skeleton is gone; only the KPI may still be loading its history.
    expect(screen.queryByText('load.loading')).not.toBeInTheDocument()
    await chooseAccountAction(user, 'Checking', 'action')
    expect(
      within(screen.getByRole('dialog', { name: 'Maintain Checking' })).getByRole('status')
    ).toHaveTextContent('errors.savedRefreshFailed')
  })

  it('renders empty state with add button and reads holdings for the panes', () => {
    renderAccounts()

    expect(screen.getByText('empty.title')).toBeInTheDocument()
    expect(screen.getByText('empty.description')).toBeInTheDocument()
    expect(mockFetchInvestments).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /unlinked\.button/ })).not.toBeInTheDocument()
  })

  it('offers holdings that belong to no listed account from the footer', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]
    mockArchivedAccounts = [
      { id: 'acc-old', name: 'Old broker', type: 'investment', currency: 'USD', balance: 0 },
    ]
    mockInvestments = [
      holding('inv-free', null, 'FREE'),
      holding('inv-gone', 'acc-deleted', 'GONE'),
      holding('inv-archived', 'acc-old', 'ARCH'),
    ]

    renderAccounts()

    const button = screen.getByRole('button', { name: /unlinked\.button/ })
    expect(button).toHaveTextContent('(2)')
    await user.click(button)
    const dialog = screen.getByRole('dialog', { name: 'unlinked.title' })
    expect(
      within(dialog)
        .getAllByTestId('holding-row')
        .map((row) => row.textContent)
    ).toEqual([expect.stringContaining('FREE'), expect.stringContaining('GONE')])
  })

  it('renders dedicated load error state instead of empty CTA', () => {
    mockFetchError = 'Accounts unavailable'

    renderAccounts()

    expect(screen.getByText('load.error')).toBeInTheDocument()
    expect(screen.getByText('Accounts unavailable')).toBeInTheDocument()
    expect(screen.queryByText('empty.title')).not.toBeInTheDocument()
  })

  it('renders grouped account rows with native balances and currency codes', async () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
      { id: 'acc-2', name: 'Savings', type: 'savings', currency: 'EUR', balance: 100000 },
    ]

    renderAccounts()

    const bankGroup = screen.getByRole('region', { name: 'groups.bank' })
    const checking = within(bankGroup).getByRole('link', { name: 'Checking' })
    const savings = within(bankGroup).getByRole('link', { name: 'Savings' })
    expect(checking).toHaveAccessibleDescription(/types.checking.*\$2,500\.00.*USD/)
    expect(savings).toHaveAccessibleDescription(/types.savings.*€1,000\.00.*EUR/)
    expect(within(checking).getByText('$2,500.00')).not.toHaveClass('truncate')
    expect(within(savings).getByText('€1,000.00')).not.toHaveClass('truncate')
    expect(bankGroup).toHaveTextContent('groups.count')
    // Group totals stay per native currency: never converted, never added across currencies.
    expect(bankGroup).toHaveTextContent('€1,000.00 EUR · $2,500.00 USD')
    expect(bankGroup).not.toHaveTextContent('$3,500.00')
    await waitFor(() => expect(checking).toHaveAccessibleDescription(/pane.notRecorded/))
    // One history read covers every listed account.
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(mockQuery.mock.calls[0][1]).toEqual(['acc-1', 'acc-2', '2026-03-21', '2026-03-21'])
  })

  it('tints type marks from persisted color without inventing account metadata', () => {
    mockAccounts = [
      {
        id: 'acc-1',
        name: 'Everyday Checking',
        type: 'checking',
        currency: 'USD',
        balance: 250000,
        color: '#3d6ea8',
      },
      {
        id: 'acc-2',
        name: 'Emergency Savings',
        type: 'savings',
        currency: 'USD',
        balance: 100000,
        color: null,
      },
    ]

    renderAccounts()

    const checking = screen.getByRole('link', { name: 'Everyday Checking' })
    expect(checking.getAttribute('style') ?? '').not.toContain('color-mix')
    expect(checking.getAttribute('style') ?? '').not.toContain('background')
    expect(checking.querySelector('.account-type-mark')?.getAttribute('style')).toContain('#3d6ea8')
    expect(checking).not.toHaveTextContent(/\*\*\*\*|••••|1234/)
    expect(checking.querySelector('.account-visual-slot')).toBeNull()
    expect(checking.querySelector('[data-account-history-plot]')).toBeNull()

    const savings = screen.getByRole('link', { name: 'Emergency Savings' })
    expect(savings.querySelector('.account-type-mark')).toHaveClass('text-accent')
    expect(savings.querySelector('.account-type-mark')?.getAttribute('style') ?? '').not.toContain(
      'color-mix'
    )
  })

  it('uses native panels and leaves the route heading to the frame', () => {
    mockAccounts = [{ id: 'acc-1', name: 'Test', type: 'checking', currency: 'USD', balance: 0 }]

    const { container } = renderAccounts()

    expect(container.querySelector('.native-panel')).toBeInTheDocument()
    expect(container.querySelector('.page-toolbar')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument()
  })

  it('sets table columns below the container that queries them and draws no ring on the pane', async () => {
    const user = userEvent.setup()
    mockAccounts = [{ id: 'acc-1', name: 'Test', type: 'checking', currency: 'USD', balance: 0 }]

    renderAccounts()

    // A container query never matches its own element: the four-column rule must sit inside it.
    const table = screen.getByRole('region', { name: 'list.active' })
    expect(table).toHaveClass('@container')
    expect(table.className).not.toContain('--table-columns')
    const row = screen.getByRole('link', { name: 'Test' })
    const columns = row.closest<HTMLElement>('[class*="@3xl:[--table-columns"]')
    expect(columns).not.toBeNull()
    expect(table).toContainElement(columns)
    expect(columns).not.toBe(table)

    // The pane is focused by script to move the reading position; only controls show a ring.
    const detail = await openAccount(user, 'Test')
    expect(detail).toHaveFocus()
    expect(detail.className).not.toMatch(/ring/)
  })

  it('shows one KPI tab per group with native totals above the grouped account table', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
      { id: 'acc-2', name: 'Travel Card', type: 'credit_card', currency: 'USD', balance: -10000 },
    ]
    mockQuery.mockResolvedValue([
      { account_id: 'acc-1', date: '2026-02-28', balance: 200000 },
      { account_id: 'acc-1', date: '2026-06-01', balance: 250000 },
      { account_id: 'acc-2', date: '2026-01-31', balance: -5000 },
    ])

    renderAccounts()
    const kpi = screen.getByRole('region', { name: 'kpi.label' })
    const bankTab = within(kpi).getByRole('tab', { name: 'groups.bank' })
    const cardsTab = within(kpi).getByRole('tab', { name: 'groups.cards' })
    expect(within(kpi).queryByRole('tab', { name: 'groups.investments' })).not.toBeInTheDocument()
    expect(bankTab).toHaveAttribute('aria-selected', 'true')
    expect(bankTab).toHaveAccessibleDescription(/\$2,500\.00.*groups\.count/)
    expect(cardsTab).toHaveAccessibleDescription(/−\$100\.00.*groups\.count/)
    expect(kpi).not.toHaveTextContent('$2,400.00')
    expect(await within(kpi).findByRole('img', { name: /kpi\.caption/ })).toBeInTheDocument()

    const table = screen.getByRole('region', { name: 'list.active' })
    const bank = within(table).getByRole('region', { name: 'groups.bank' })
    const cards = within(table).getByRole('region', { name: 'groups.cards' })
    expect(within(bank).getByRole('link', { name: 'Checking' })).toHaveAccessibleDescription(
      /types.checking.*Jun 1, 2026.*\$2,500\.00.*USD/
    )
    expect(within(cards).getByRole('link', { name: 'Travel Card' })).toHaveTextContent('−$100.00')
    expect(kpi.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await user.click(within(kpi).getByRole('button', { name: 'range.1y' }))
    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(2))
    expect(mockQuery.mock.calls[1][1]).toEqual(['acc-1', 'acc-2', '2025-09-21', '2025-09-21'])
  })

  it('names a currency without opening evidence instead of plotting or zero-filling it', async () => {
    mockAccounts = [
      { id: 'usd', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
      { id: 'eur', name: 'Euro Savings', type: 'savings', currency: 'EUR', balance: 100000 },
      { id: 'eur-2', name: 'Euro Cash', type: 'cash', currency: 'EUR', balance: 0 },
    ]
    mockQuery.mockResolvedValue([
      { account_id: 'usd', date: '2026-02-28', balance: 200000 },
      { account_id: 'eur', date: '2026-02-28', balance: 90000 },
      // Euro Cash has no record at the window start: EUR stays out of the plot.
      { account_id: 'eur-2', date: '2026-05-01', balance: 0 },
    ])

    renderAccounts()
    const kpi = screen.getByRole('region', { name: 'kpi.label' })
    const bankTab = within(kpi).getByRole('tab', { name: 'groups.bank' })
    await waitFor(() => expect(bankTab).toHaveAccessibleDescription(/kpi\.historyIncompleteShort/))
    expect(bankTab).toHaveAccessibleDescription(/\$2,500\.00.*€1,000\.00/)
    expect(kpi).toHaveAttribute('data-chart-currency', 'USD')
  })

  it('says an unreadable history record is unreadable, never a missing opening balance', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
    ]
    mockQuery.mockResolvedValue([
      { account_id: 'acc-1', date: '2026-02-28', balance: 200000 },
      { account_id: 'acc-1', date: '2026-05-01', balance: 10.5 },
    ])

    renderAccounts()
    const kpi = screen.getByRole('region', { name: 'kpi.label' })
    expect(await within(kpi).findByText('kpi.historyInvalid')).toBeInTheDocument()
    expect(kpi).not.toHaveTextContent('kpi.historyIncomplete')
    expect(within(kpi).queryByRole('img')).not.toBeInTheDocument()

    const checking = await openAccount(user, 'Checking')
    expect(await within(checking).findAllByText('history.unreadable')).not.toHaveLength(0)
    expect(within(checking).queryByTestId('line-chart')).not.toBeInTheDocument()
  })

  it('filters account groups and returns keyboard focus to the selected account row', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'checking', name: 'Daily Checking', type: 'checking', currency: 'USD', balance: 12500 },
      {
        id: 'card&travel',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -2500,
      },
    ]
    renderAccounts()

    await user.click(screen.getByRole('button', { name: 'filters.debts' }))
    expect(screen.getByRole('button', { name: 'filters.debts' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.queryByRole('link', { name: 'Daily Checking' })).not.toBeInTheDocument()
    const row = screen.getByRole('link', { name: 'Travel Card' })
    expect(row).toHaveTextContent('−$25.00')
    expect(mockQuery).toHaveBeenCalledTimes(1)
    row.focus()
    await user.keyboard('{Enter}')

    const detail = await screen.findByRole('article', { name: 'Travel Card' })
    expect(detail).toHaveFocus()
    expect(screen.getByTestId('location')).toHaveTextContent('/accounts?account=card%26travel')
    await user.click(screen.getByRole('button', { name: 'actions.close' }))

    expect(screen.getByRole('link', { name: 'Travel Card' })).toHaveFocus()
    expect(screen.queryByRole('link', { name: 'Daily Checking' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'filters.assets' }))
    expect(screen.getByRole('link', { name: 'Daily Checking' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Travel Card' })).not.toBeInTheDocument()
  })

  it('edit button calls openAccountDialog with id', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-edit', name: 'Editable', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Editable', 'actions.edit')

    expect(mockOpenAccountDialog).toHaveBeenCalledWith('acc-edit')
  })

  it('delete flow: click delete → confirm → remove → toast', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockRemove.mockResolvedValueOnce(undefined)

    mockAccounts = [
      { id: 'acc-del', name: 'Deletable', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Deletable', 'actions.delete')

    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument()

    await user.click(screen.getByText('Confirm'))

    await waitFor(() => {
      expect(mockRemove).toHaveBeenCalledWith('acc-del')
      expect(toast.success).toHaveBeenCalledWith('toast.deleted')
    })
  })

  it('restores focus to the persistent account actions trigger after confirmation closes', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-focus', name: 'Focus Account', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts()
    await openAccount(user, 'Focus Account')

    const more = screen.getByRole('button', { name: 'actions.more — Focus Account' })
    await user.click(more)
    await user.click(screen.getByRole('button', { name: 'actions.delete' }))
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(more).toHaveFocus())
  })

  it('shows a specific error toast when deleting an account fails', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockRemove.mockRejectedValueOnce(new Error('Account delete DB error'))

    mockAccounts = [
      {
        id: 'acc-delete-fail',
        name: 'Delete Fails',
        type: 'checking',
        currency: 'USD',
        balance: 0,
      },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Delete Fails', 'actions.delete')
    await user.click(screen.getByText('Confirm'))

    await waitFor(() => {
      expect(mockRemove).toHaveBeenCalledWith('acc-delete-fail')
      expect(toast.error).toHaveBeenCalledWith('Account delete DB error')
    })
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('archives an active account from the account card actions', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockArchive.mockResolvedValueOnce(undefined)
    mockAccounts = [
      { id: 'acc-archive', name: 'Archive Me', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Archive Me', 'archiveAccount')

    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument()

    await user.click(screen.getByText('Confirm'))

    await waitFor(() => {
      expect(mockArchive).toHaveBeenCalledWith('acc-archive')
      expect(toast.success).toHaveBeenCalledWith('toast.archived')
    })
  })

  it('shows a specific error toast when archiving an account fails', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockArchive.mockRejectedValueOnce(new Error('Archive DB error'))
    mockAccounts = [
      {
        id: 'acc-archive-fail',
        name: 'Archive Fails',
        type: 'checking',
        currency: 'USD',
        balance: 0,
      },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Archive Fails', 'archiveAccount')
    await user.click(screen.getByText('Confirm'))

    await waitFor(() => {
      expect(mockArchive).toHaveBeenCalledWith('acc-archive-fail')
      expect(toast.error).toHaveBeenCalledWith('Archive DB error')
    })
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('shows a specific error toast when restoring an account fails', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockUnarchive.mockRejectedValueOnce(new Error('Restore DB error'))
    mockArchivedAccounts = [
      {
        id: 'acc-restore-fail',
        name: 'Restore Fails',
        type: 'checking',
        currency: 'USD',
        balance: 0,
      },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Restore Fails', 'unarchiveAccount')

    await waitFor(() => {
      expect(mockUnarchive).toHaveBeenCalledWith('acc-restore-fail')
      expect(toast.error).toHaveBeenCalledWith('Restore DB error')
    })
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('marks the explicitly primary account in the group', () => {
    mockAccounts = [
      { id: 'acc-1', name: 'High Balance', type: 'checking', currency: 'USD', balance: 500000 },
      {
        id: 'acc-2',
        name: 'Daily Checking',
        type: 'checking',
        currency: 'USD',
        balance: 10000,
        is_primary: 1,
      },
    ]

    renderAccounts()

    expect(screen.getByRole('link', { name: 'Daily Checking' })).toHaveTextContent(
      'actions.primaryBadge'
    )
    expect(screen.getByRole('link', { name: 'High Balance' })).not.toHaveTextContent(
      'actions.primaryBadge'
    )
  })

  it('sets a non-credit account as primary from its card action', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockSetPrimary.mockResolvedValueOnce(undefined)
    mockAccounts = [
      { id: 'acc-primary', name: 'Daily Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Daily Checking', 'actions.setPrimary')

    await waitFor(() => {
      expect(mockSetPrimary).toHaveBeenCalledWith('acc-primary')
      expect(toast.success).toHaveBeenCalledWith('toast.primaryUpdated')
    })
  })

  it('shows a specific error toast when setting a primary account fails', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockSetPrimary.mockRejectedValueOnce(new Error('Primary DB error'))
    mockAccounts = [
      {
        id: 'acc-primary-fail',
        name: 'Primary Fails',
        type: 'checking',
        currency: 'USD',
        balance: 0,
      },
    ]

    renderAccounts()

    await chooseAccountAction(user, 'Primary Fails', 'actions.setPrimary')

    await waitFor(() => {
      expect(mockSetPrimary).toHaveBeenCalledWith('acc-primary-fail')
      expect(toast.error).toHaveBeenCalledWith('Primary DB error')
    })
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('does not offer primary action on credit cards', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-card', name: 'Credit Card', type: 'credit_card', currency: 'USD', balance: -1000 },
    ]

    renderAccounts()

    const card = await openAccount(user, 'Credit Card')
    await user.click(within(card).getByRole('button', { name: 'actions.more — Credit Card' }))
    expect(
      within(card).queryByRole('button', { name: 'actions.setPrimary' })
    ).not.toBeInTheDocument()
  })

  it('shows credit limit, available credit and utilization before expanding billing dates', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-card',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -100000,
        credit_limit: 2700000,
        statement_closing_day: 15,
        payment_due_day: 5,
      },
    ]

    renderAccounts()

    const card = await openAccount(user, 'Travel Card')
    expect(within(card).getByText('credit.limit')).toBeInTheDocument()
    expect(within(card).getByText('credit.available')).toBeInTheDocument()
    expect(within(card).getByText('$27,000.00 USD')).toBeInTheDocument()
    expect(within(card).getByText('$26,000.00 USD')).toBeInTheDocument()
    expect(within(card).getByText('4%')).toBeInTheDocument()
    expect(within(card).getByRole('progressbar', { name: 'utilization.label' })).toBeInTheDocument()
    expect(within(card).queryByText('form.statementClosingDay')).not.toBeInTheDocument()
    expect(within(card).queryByText('form.paymentDueDay')).not.toBeInTheDocument()
    await chooseAccountAction(user, 'Travel Card', 'credit.showDetails')
    expect(within(card).getByText('credit.limit')).toBeInTheDocument()
    expect(within(card).getByText('credit.available')).toBeInTheDocument()
    expect(within(card).getByText('$27,000.00 USD')).toBeInTheDocument()
    expect(within(card).getByText('$26,000.00 USD')).toBeInTheDocument()
    expect(within(card).getByText('form.statementClosingDay').parentElement).toHaveTextContent('15')
    expect(within(card).getByText('form.paymentDueDay').parentElement).toHaveTextContent('5')
    expect(within(card).getByText(/utilization.low.*4%/)).toBeInTheDocument()
    await chooseAccountAction(user, 'Travel Card', 'credit.hideDetails')
    expect(within(card).getByText('credit.limit')).toBeInTheDocument()
    expect(within(card).getByText('credit.available')).toBeInTheDocument()
    expect(within(card).getByText('4%')).toBeInTheDocument()
    expect(within(card).queryByText('form.statementClosingDay')).not.toBeInTheDocument()
  })

  it('shows full available credit and zero utilization for an overpaid card', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'cc-1',
        name: 'Gold',
        type: 'credit_card',
        currency: 'USD',
        balance: 5000,
        credit_limit: 100000,
      },
    ]

    renderAccounts()

    const card = await openAccount(user, 'Gold')
    expect(card.querySelector('[data-account-balance]')).toHaveTextContent('$50.00')
    expect(within(card).getByText('credit.available').nextElementSibling?.textContent).toBe(
      '$1,000.00\u00a0USD'
    )
    expect(within(card).getByText('0%')).toBeInTheDocument()
    expect(within(card).getByRole('progressbar', { name: 'utilization.label' })).toHaveAttribute(
      'aria-valuenow',
      '0'
    )
  })

  it('writes Spanish group totals, balances and credit facts with the currency once, unbroken', async () => {
    i18nLanguage.current = 'es'
    onTestFinished(() => {
      i18nLanguage.current = 'en'
    })
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-card',
        name: 'Tarjeta MXN',
        type: 'credit_card',
        currency: 'MXN',
        balance: -100000,
        credit_limit: 2700000,
      },
    ]

    renderAccounts()

    const card = await openAccount(user, 'Tarjeta MXN')
    expect(card.querySelector('p[data-account-balance]')?.parentElement).toHaveTextContent(
      /^−1,000\.00MXN$/
    )
    expect(within(card).getByText('credit.limit').nextElementSibling?.textContent).toBe(
      '27,000.00\u00a0MXN'
    )
    const total = screen.getByText('−1,000.00 MXN', { selector: 'span.whitespace-nowrap' })
    expect(total.parentElement).toHaveTextContent(/^−1,000\.00 MXN$/)
    const row = document.querySelector('span[data-account-balance]')
    expect(row?.parentElement).toHaveTextContent(/^−1,000\.00MXN$/)
    expect(document.body).not.toHaveTextContent(/MXN\s*MXN/)
  })

  it('omits the details toggle when a card has no credit details to display', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'no-limit',
        name: 'No limit card',
        type: 'credit_card',
        currency: 'USD',
        balance: -100,
      },
    ]
    renderAccounts()
    const card = await openAccount(user, 'No limit card')
    expect(within(card).queryByText('credit.limit')).not.toBeInTheDocument()
    expect(within(card).queryByText('credit.available')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'actions.more — No limit card' }))
    expect(screen.queryByRole('button', { name: 'credit.showDetails' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'statements.action' })).toBeInTheDocument()
  })

  it('offers Statements and no direct pay action in a credit card menu', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-checking',
        name: 'Daily Checking',
        type: 'checking',
        currency: 'USD',
        balance: 50000,
        is_primary: 1,
      },
      {
        id: 'acc-card',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -10000,
        credit_limit: 100000,
      },
    ]

    renderAccounts()

    const card = await openAccount(user, 'Travel Card')
    await user.click(within(card).getByRole('button', { name: 'actions.more — Travel Card' }))
    expect(within(card).getByRole('button', { name: 'statements.action' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /pay/i })).not.toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: 'statements.action' }))
    expect(screen.getByRole('dialog', { name: 'Statements Travel Card' })).toBeInTheDocument()
  })

  it('keeps card maintenance attached to the selected account after the disclosure closes', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-a', name: 'Checking', type: 'checking', currency: 'USD', balance: 100 },
      { id: 'acc-b', name: 'Savings', type: 'savings', currency: 'USD', balance: 200 },
    ]
    renderAccounts()
    await chooseAccountAction(user, 'Savings', 'action')
    expect(screen.getByRole('dialog', { name: 'Maintain Savings' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Maintain Checking' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close maintenance' }))
    expect(screen.queryByRole('dialog', { name: 'Maintain Savings' })).not.toBeInTheDocument()
  })

  it('keeps a dialog opened from the docked pane, with its draft and focus, across the breakpoint', async () => {
    const resize = screenWidth(true)
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-dock', name: 'Docked Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]
    renderAccounts()
    // Wide with nothing chosen, the pane shows the first account beside the table.
    const pane = await screen.findByRole('complementary', { name: 'pane.heading' })
    await user.click(within(pane).getByRole('button', { name: 'actions.more — Docked Checking' }))
    await user.click(within(pane).getByRole('button', { name: 'action' }))
    const draft = within(
      screen.getByRole('dialog', { name: 'Maintain Docked Checking' })
    ).getByRole('textbox', { name: 'Draft note' })
    await user.type(draft, 'Bank letter dated 3 March')

    for (const wide of [false, true, false]) {
      resize(wide)
      expect(screen.getByRole('textbox', { name: 'Draft note' })).toBe(draft)
      expect(draft).toHaveValue('Bank letter dated 3 March')
      expect(draft).toHaveFocus()
    }

    // Narrow with nothing chosen there is no pane to return to: focus lands on the account's row.
    await user.click(screen.getByRole('button', { name: 'Close maintenance' }))
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'pane.heading' })).not.toBeInTheDocument()
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(document.getElementById('account-row-acc-dock')).toHaveFocus())
  })

  it('keeps a dialog opened from the account sheet, with its draft and focus, across the breakpoint', async () => {
    const resize = screenWidth(false)
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-sheet', name: 'Sheet Savings', type: 'savings', currency: 'USD', balance: 0 },
    ]
    renderAccounts()
    await chooseAccountAction(user, 'Sheet Savings', 'action')
    const draft = within(screen.getByRole('dialog', { name: 'Maintain Sheet Savings' })).getByRole(
      'textbox',
      { name: 'Draft note' }
    )
    await user.type(draft, 'Opening slip')

    for (const wide of [true, false, true]) {
      resize(wide)
      expect(screen.getByRole('textbox', { name: 'Draft note' })).toBe(draft)
      expect(draft).toHaveValue('Opening slip')
      expect(draft).toHaveFocus()
    }

    // Closed while wide, the selection docks beside the table and the sheet gives way.
    await user.click(screen.getByRole('button', { name: 'Close maintenance' }))
    const pane = await screen.findByRole('complementary', { name: 'pane.heading' })
    expect(within(pane).getByRole('article', { name: 'Sheet Savings' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // As when the sheet closes, focus returns to the account's row.
    await waitFor(() => expect(document.getElementById('account-row-acc-sheet')).toHaveFocus())
  })

  it('opens maintenance by keyboard and restores focus to the account disclosure after closing', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-keyboard',
        name: 'Keyboard Checking',
        type: 'checking',
        currency: 'USD',
        balance: 0,
        account_mode: 'transactional',
      },
    ]
    renderAccounts()
    await openAccount(user, 'Keyboard Checking')
    const more = screen.getByRole('button', { name: 'actions.more — Keyboard Checking' })
    more.focus()
    await user.keyboard('{Enter}')
    expect(more).toHaveAttribute('aria-expanded', 'true')
    await user.tab()
    expect(screen.getByRole('button', { name: 'history.show' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'actions.edit' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'action' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: 'Maintain Keyboard Checking' })).toBeVisible()
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(more).toHaveFocus())
    expect(
      screen.queryByRole('dialog', { name: 'Maintain Keyboard Checking' })
    ).not.toBeInTheDocument()
  })

  it.each([
    ['checking', 'transactional', true, false],
    ['credit_card', 'transactional', true, true],
    ['checking', 'snapshot_only', false, false],
    ['credit_card', 'snapshot_only', false, true],
  ])(
    'pins maintenance/statements visibility for %s %s accounts',
    async (type, accountMode, maintenanceVisible, statementsVisible) => {
      const user = userEvent.setup()
      mockAccounts = [
        {
          id: 'visibility',
          name: 'Visibility Account',
          type,
          currency: 'USD',
          balance: 0,
          account_mode: accountMode,
        },
      ]
      renderAccounts()
      const card = await openAccount(user, 'Visibility Account')
      await user.click(
        within(card).getByRole('button', { name: 'actions.more — Visibility Account' })
      )
      expect(within(card).queryByRole('button', { name: 'action' }) !== null).toBe(
        maintenanceVisible
      )
      expect(within(card).queryByRole('button', { name: 'statements.action' }) !== null).toBe(
        statementsVisible
      )
    }
  )

  it('renders archived accounts behind a toggle', async () => {
    const user = userEvent.setup()
    mockAccounts = [{ id: 'acc-1', name: 'Active', type: 'checking', currency: 'USD', balance: 0 }]
    mockArchivedAccounts = [
      { id: 'acc-2', name: 'Old Account', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts()

    expect(screen.queryByRole('region', { name: 'archived.title' })).not.toBeInTheDocument()
    expect(screen.queryByText('Old Account')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /archived.show/i })).toHaveAttribute(
      'aria-expanded',
      'false'
    )

    await user.click(screen.getByRole('button', { name: /archived.show/i }))

    expect(screen.getByRole('link', { name: 'Old Account' })).toHaveTextContent('archived.badge')
    const archivedCard = await openAccount(user, 'Old Account')
    expect(within(archivedCard).getByText('archived.badge')).toBeInTheDocument()
    expect(within(archivedCard).getAllByRole('button')).toHaveLength(1)
    await user.click(
      within(archivedCard).getByRole('button', { name: 'actions.more — Old Account' })
    )
    expect(
      within(archivedCard).getByRole('button', { name: 'unarchiveAccount' })
    ).toBeInTheDocument()
    expect(
      within(archivedCard).queryByRole('button', { name: 'actions.setPrimary' })
    ).not.toBeInTheDocument()
  })

  it('shows archived accounts when there are no active accounts', () => {
    mockArchivedAccounts = [
      { id: 'acc-archived', name: 'Archived Only', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts()

    expect(screen.getByText('noActive.title')).toBeInTheDocument()
    expect(screen.getByText('Archived Only')).toBeInTheDocument()
    expect(screen.queryByText('empty.title')).not.toBeInTheDocument()
  })

  it('keeps account actions in a labelled mobile-safe disclosure', async () => {
    const user = userEvent.setup()
    mockAccounts = [{ id: 'acc-1', name: 'Test', type: 'checking', currency: 'USD', balance: 0 }]

    renderAccounts()

    const card = await openAccount(user, 'Test')
    const more = within(card).getByRole('button', { name: 'actions.more — Test' })
    expect(more).toHaveClass('min-h-11')
    expect(within(card).queryByRole('button', { name: 'actions.edit' })).not.toBeInTheDocument()

    await user.click(more)
    // The ellipsis shares a row with the name: its expanded panel must not consume that width.
    expect(document.getElementById(more.getAttribute('aria-controls') ?? '')).toHaveClass(
      'absolute'
    )
    expect(within(card).getByRole('button', { name: 'actions.setPrimary' })).toBeVisible()
    expect(within(card).getByRole('button', { name: 'archiveAccount' })).toBeVisible()
    expect(within(card).getByRole('button', { name: 'actions.edit' })).toBeVisible()
    expect(within(card).getByRole('button', { name: 'actions.delete' })).toBeVisible()
  })

  it('shows same-currency group totals natively in the KPI', () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
      { id: 'acc-2', name: 'Savings', type: 'savings', currency: 'USD', balance: 100000 },
    ]

    renderAccounts()

    expect(
      within(screen.getByRole('region', { name: 'kpi.label' })).getByRole('tab', {
        name: 'groups.bank',
      })
    ).toHaveAccessibleDescription(/\$3,500\.00/)
  })

  it('never converts or raw-sums mixed currencies, with or without exchange rates', () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
      { id: 'acc-2', name: 'Savings', type: 'savings', currency: 'EUR', balance: 100000 },
    ]

    renderAccounts()
    const bankTab = within(screen.getByRole('region', { name: 'kpi.label' })).getByRole('tab', {
      name: 'groups.bank',
    })
    expect(bankTab).toHaveAccessibleDescription(/\$2,500\.00.*€1,000\.00/)
    expect(screen.queryByText('$3,500.00')).not.toBeInTheDocument()

    act(() => useCurrencyStore.setState({ manualRates: [fxRate('EUR', 'USD', '2')] }))
    expect(screen.queryByText('$4,500.00')).not.toBeInTheDocument()
    expect(screen.queryByText('$2,000.00')).not.toBeInTheDocument()
    expect(bankTab).toHaveAccessibleDescription(/\$2,500\.00.*€1,000\.00/)
  })

  it('navigates from the disclosure to the encoded account ledger filter', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc&ledger', name: 'Daily Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]
    renderAccounts()
    const card = await openAccount(user, 'Daily Checking')
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    await user.click(within(card).getByRole('link', { name: 'activity.all' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/transactions?account=acc%26ledger')
  })

  it('shows only native amounts for both transfer directions and opens real inspection', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]
    const nativeTransfer = {
      type: 'transfer',
      amount: 1200,
      currency: 'USD',
      source_currency: 'USD',
      destination_currency: 'USD',
      date: '2026-04-04',
      status: 'posted',
    }
    mockActivity.mockResolvedValue({
      rows: [
        {
          ...nativeTransfer,
          id: 'outgoing',
          account_id: 'acc-1',
          transfer_to_account_name: 'Savings',
          description: 'Outgoing payment',
        },
        {
          ...nativeTransfer,
          id: 'incoming',
          account_id: 'savings',
          account_name: 'Savings',
          description: 'Incoming payment',
          ledger_treatment: 'staged_no_balance_impact',
        },
        {
          ...nativeTransfer,
          id: 'incoming-fx',
          account_id: 'europe',
          account_name: 'Euro bank',
          currency: 'EUR',
          source_currency: 'EUR',
          description: 'Legacy incoming FX transfer',
        },
      ],
      hasNext: false,
    })
    renderAccounts()
    expect(mockActivity).not.toHaveBeenCalled()
    await openAccount(user, 'Checking')

    const activity = within(screen.getByRole('region', { name: 'activity.title' }))
    const outgoing = await activity.findByRole('button', {
      name: 'activity.openTransaction Outgoing payment',
    })
    const incoming = activity.getByRole('button', {
      name: 'activity.openTransaction Incoming payment',
    })
    const incomingFx = activity.getByRole('button', {
      name: 'activity.openTransaction Legacy incoming FX transfer',
    })
    expect(mockActivity).toHaveBeenCalledWith(
      expect.objectContaining({ account: 'acc-1', page: 1 })
    )
    expect(outgoing).toHaveAccessibleDescription(/activity.transferTo Savings.*−\$12\.00.*USD/)
    expect(incoming).toHaveAccessibleDescription(
      /activity.transferFrom Savings.*activity.staged.*\+\$12\.00.*USD/
    )
    expect(incomingFx).toHaveAccessibleDescription(
      /activity.transferFrom Euro bank.*activity.amountUnavailable USD/
    )
    expect(incomingFx).not.toHaveTextContent(/[$€]/)
    incoming.focus()
    await user.keyboard('{Enter}')
    expect(mockOpenTransactionDialog).toHaveBeenCalledWith('incoming')
  })

  it.each([
    ['USDT', '1.01', /1\.01\s*USDT/, /\+0\.01\s*USDT/],
    ['JPY', '¥1.01', /¥1\.01\s*JPY/, /\+¥0\.01\s*JPY/],
  ])(
    'preserves %s centavos in the account balance and activity',
    async (currency, current, balance, amount) => {
      mockAccounts = [
        { id: 'native-account', name: 'Native balance', type: 'checking', currency, balance: 101 },
      ]
      mockActivity.mockResolvedValue({
        rows: [
          {
            id: 'native-income',
            account_id: 'native-account',
            description: 'Small deposit',
            type: 'income',
            amount: 1,
            currency,
            source_currency: currency,
            date: '2026-04-04',
          },
        ],
        hasNext: false,
      })
      const user = userEvent.setup()
      renderAccounts()
      expect(screen.getByRole('link', { name: 'Native balance' })).toHaveAccessibleDescription(
        balance
      )
      const detail = await openAccount(user, 'Native balance')
      expect(within(detail).getByText(current, { exact: true })).toHaveAttribute(
        'data-account-balance'
      )
      expect(
        await screen.findByRole('button', { name: 'activity.openTransaction Small deposit' })
      ).toHaveAccessibleDescription(amount)
    }
  )

  it('keeps malformed legacy records inspectable without signing invalid amounts or shifting dates', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'checking', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]
    mockActivity.mockResolvedValue({
      rows: [-100, Number.MAX_SAFE_INTEGER + 1, 12.5].map((amount, index) => ({
        id: `legacy-${index}`,
        account_id: 'checking',
        description: `Legacy expense ${index}`,
        type: 'expense',
        amount,
        currency: 'USD',
        source_currency: 'USD',
        date: '2026-02-30',
      })),
      hasNext: false,
    })
    renderAccounts('/accounts?account=checking')
    const activity = within(screen.getByRole('region', { name: 'activity.title' }))
    for (const index of [0, 1, 2]) {
      const row = await activity.findByRole('button', {
        name: `activity.openTransaction Legacy expense ${index}`,
      })
      expect(row).toHaveAccessibleDescription(/2026-02-30.*activity.amountUnavailable USD/)
      expect(row).not.toHaveTextContent(/[$+]|Mar/)
      await user.click(row)
      expect(mockOpenTransactionDialog).toHaveBeenLastCalledWith(`legacy-${index}`)
    }
  })

  it('distinguishes loading, read errors and an empty account activity result', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]
    mockActivity.mockRejectedValueOnce(new Error('Transaction read failed'))
    renderAccounts('/accounts?account=acc-1')

    const activity = within(screen.getByRole('region', { name: 'activity.title' }))
    expect(activity.getByRole('status')).toHaveTextContent('activity.loading')
    expect(await activity.findByRole('alert')).toHaveTextContent('activity.error')
    expect(activity.queryByText('activity.empty')).not.toBeInTheDocument()
    await user.click(activity.getByRole('button', { name: 'activity.retry' }))
    expect(await activity.findByText('activity.empty')).toBeInTheDocument()
    expect(activity.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('toggles exact data from the menu without requerying recorded history', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
      {
        id: 'acc-card',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -10000,
        credit_limit: 100000,
      },
    ]
    renderAccounts()
    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(1))
    const checking = await openAccount(user, 'Checking')
    const more = within(checking).getByRole('button', { name: 'actions.more — Checking' })
    expect(await within(checking).findByText('history.slotEmpty')).toBeInTheDocument()
    expect(within(checking).queryByText('history.none')).not.toBeInTheDocument()
    await user.click(more)
    expect(within(checking).getByRole('button', { name: 'history.show' })).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    await user.click(within(checking).getByRole('button', { name: 'history.show' }))
    expect(more).toHaveFocus()
    expect(await within(checking).findByText('history.none')).toBeInTheDocument()
    await user.click(more)
    expect(within(checking).getByRole('button', { name: 'history.hide' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    await user.click(within(checking).getByRole('button', { name: 'history.hide' }))
    expect(within(checking).queryByText('history.none')).not.toBeInTheDocument()
    expect(mockLoadBalanceHistory).not.toHaveBeenCalled()
    expect(mockQuery).toHaveBeenCalledTimes(1)
    const sql = String(mockQuery.mock.calls[0][0])
    expect(sql).toContain('account_balance_history')
    expect(sql).toContain('account_id IN ($1, $2)')
    expect(sql).toContain('h.date >= $3')
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i)
    expect(mockQuery.mock.calls[0][1]).toEqual([
      'acc-1',
      'acc-card',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    ])
  })

  it('announces balance-history points in original minor units', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-checking',
        name: 'Everyday Checking',
        type: 'checking',
        currency: 'USD',
        balance: 4084885,
      },
      {
        id: 'acc-card',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -157277,
        credit_limit: 500000,
      },
    ]
    mockQuery.mockResolvedValue([
      { account_id: 'acc-checking', date: '2026-03-23', balance: 2578212 },
      { account_id: 'acc-checking', date: '2026-09-20', balance: 4084885 },
      { account_id: 'acc-card', date: '2026-09-18', balance: -158277 },
      { account_id: 'acc-card', date: '2026-09-20', balance: -157277 },
    ])

    renderAccounts()

    const checking = await openAccount(user, 'Everyday Checking')
    const checkingChart = await within(checking).findByRole('img', {
      name: 'history.title Everyday Checking',
    })
    expect(checkingChart).toHaveTextContent('2026-09-20: $40,848.85')
    expect(checkingChart).toHaveTextContent('2026-03-23: $25,782.12')
    expect(checkingChart).not.toHaveTextContent('$408.49')
    expect(checkingChart).not.toHaveTextContent('$257.82')
    expect(checkingChart.querySelector('svg')).toBeNull()
    const history = checking.querySelector('[data-account-history]')
    expect(history).toHaveAttribute('data-balances', '2578212,4084885')
    expect(history).toHaveAttribute('data-point-count', '2')
    expect(history).toHaveAttribute('data-source-indexes', '0,1')
    expect(history).toHaveAttribute('data-x-scale', 'utc')
    expect(within(checking).getByTestId('x-axis')).toHaveAttribute('data-scale', 'utc')
    expect(within(checking).getByTestId('x-axis')).toHaveAttribute('data-key', 'utcTimestamp')
    expect(within(checking).getByTestId('x-axis')).toHaveAttribute('data-type', 'number')
    expect(within(checking).getByTestId('line-chart')).toHaveAttribute('data-count', '2')
    expect(within(checking).getByTestId('line-chart')).toHaveAttribute(
      'data-cents',
      '2578212,4084885'
    )
    expect(within(checking).queryByTestId('area-chart')).not.toBeInTheDocument()
    const visibleBalance = checking.querySelector('[data-account-balance]')
    expect(visibleBalance).toHaveTextContent('$40,848.85')
    expect(
      visibleBalance!.compareDocumentPosition(checkingChart) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    await chooseAccountAction(user, 'Everyday Checking', 'history.show')
    const table = within(checking).getByRole('table')
    expect(checkingChart).not.toContainElement(table)
    expect(table).toHaveTextContent('2026-09-20')
    expect(table).toHaveTextContent('$40,848.85')
    expect(table).toHaveTextContent('2026-03-23')
    expect(table).toHaveTextContent('$25,782.12')
    expect(table.querySelector('button')).toBeNull()
    expect(within(checking).getAllByTestId('line-chart')).toHaveLength(1)

    const card = await openAccount(user, 'Travel Card')
    const cardChart = await within(card).findByRole('img', { name: 'history.title Travel Card' })
    expect(cardChart).toHaveTextContent('2026-09-18: −$1,582.77')
    expect(cardChart).toHaveTextContent('2026-09-20: −$1,572.77')
    expect(cardChart.textContent ?? '').not.toMatch(/(^|\s)\$1,582\.77/)
    const cardAxis = within(card).getByTestId('y-axis')
    expect(cardAxis.getAttribute('data-domain') ?? '').toMatch(/^-/)
    expect(within(card).queryByTestId('zero-line')).not.toBeInTheDocument()
    expect(card.querySelector('[data-account-balance]')).toHaveTextContent('−$1,572.77')
  })

  it('opens the target card statements dialog from the menu and refreshes after changes', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
      {
        id: 'acc-card',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -10000,
      },
    ]
    renderAccounts()
    await chooseAccountAction(user, 'Travel Card', 'statements.action')
    expect(screen.getByRole('dialog', { name: 'Statements Travel Card' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Change statement' }))
    expect(mockFetch).toHaveBeenCalledTimes(2)
    await user.click(screen.getByRole('button', { name: 'Close statements' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'actions.more — Travel Card' })).toHaveFocus()
    )
    const checking = await openAccount(user, 'Checking')
    await user.click(within(checking).getByRole('button', { name: 'actions.more — Checking' }))
    expect(
      within(checking).queryByRole('button', { name: 'statements.action' })
    ).not.toBeInTheDocument()
  })

  it('keeps investment accounts in their own group and KPI tab, never added to cash', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 10000 },
      {
        id: 'acc-broker',
        name: 'Brokerage',
        type: 'investment',
        currency: 'USD',
        balance: 9_990_000,
        account_mode: 'transactional',
      },
    ]

    renderAccounts()

    const kpi = screen.getByRole('region', { name: 'kpi.label' })
    expect(within(kpi).getByRole('tab', { name: 'groups.bank' })).toHaveAccessibleDescription(
      /\$100\.00/
    )
    expect(
      within(kpi).getByRole('tab', { name: 'groups.investments' })
    ).toHaveAccessibleDescription(/\$99,900\.00/)
    expect(screen.queryByText('$100,000.00')).not.toBeInTheDocument()
    const investments = screen.getByRole('region', { name: 'groups.investments' })
    expect(within(investments).getByRole('link', { name: 'Brokerage' })).toHaveTextContent(
      '$99,900.00'
    )
    await user.click(screen.getByRole('button', { name: 'filters.debts' }))
    expect(screen.queryByRole('link', { name: 'Brokerage' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'filters.assets' }))
    expect(screen.getByRole('link', { name: 'Brokerage' })).toBeInTheDocument()
    const detail = await openAccount(user, 'Brokerage')
    const holdings = within(detail).getByRole('region', { name: 'holdings.title' })
    expect(within(holdings).getByRole('button', { name: 'addInvestment' })).toBeInTheDocument()
    expect(within(holdings).getByText('holdings.empty')).toBeInTheDocument()
    await user.click(within(detail).getByRole('button', { name: 'actions.more — Brokerage' }))
    expect(within(detail).getByRole('button', { name: 'action' })).toBeInTheDocument()
  })

  it('counts holdings in the investments total, the same on its tab and its group row', async () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 10000 },
      {
        id: 'acc-broker',
        name: 'Brokerage',
        type: 'investment',
        currency: 'USD',
        balance: 9_990_000,
        valuation_mode: 'cash_plus_holdings',
      },
    ]
    mockInvestments = [holding('inv-1', 'acc-broker', 'VOO'), holding('inv-2', null, 'FREE')]
    mockValuationInputs = [
      valuationInput('inv-1', 'acc-broker', '2', '50'),
      valuationInput('inv-2', null, '1', '100'),
    ]

    const { unmount } = renderAccounts()

    const kpi = screen.getByRole('region', { name: 'kpi.label' })
    const investmentsTab = within(kpi).getByRole('tab', { name: 'groups.investments' })
    // $99,900.00 balance + $100.00 held there + $100.00 held without an account.
    expect(investmentsTab).toHaveAccessibleDescription(
      /\$100,100\.00.*groups\.count · groups\.includesHoldings · groups\.unlinkedHoldings/
    )
    expect(within(kpi).getByRole('tab', { name: 'groups.bank' })).toHaveAccessibleDescription(
      /\$100\.00 groups\.count$/
    )
    const group = screen.getByRole('region', { name: 'groups.investments' })
    expect(group).toHaveTextContent('groups.includesHoldings')
    expect(group).toHaveTextContent('$100,100.00 USD')
    expect(within(group).getByRole('link', { name: 'Brokerage' })).toHaveTextContent('$99,900.00')

    // An unpriced holding leaves the total unknown, never a partial sum.
    mockValuationInputs = [valuationInput('inv-1', 'acc-broker', '2', null)]
    unmount()
    renderAccounts()
    const unpriced = within(screen.getByRole('region', { name: 'kpi.label' })).getByRole('tab', {
      name: 'groups.investments',
    })
    expect(unpriced).toHaveAccessibleDescription(/kpi\.unavailable\s*kpi\.priceMissing/)
    expect(screen.getByRole('region', { name: 'groups.investments' })).toHaveTextContent(
      'kpi.priceMissing'
    )
  })

  it('hides history maintenance on snapshot-only investment accounts', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-crypto',
        name: 'Hardware Wallet',
        type: 'crypto',
        currency: 'USD',
        balance: 5000,
        account_mode: 'snapshot_only',
      },
    ]

    renderAccounts()

    await openAccount(user, 'Hardware Wallet')
    await user.click(screen.getByRole('button', { name: 'actions.more — Hardware Wallet' }))
    expect(screen.queryByRole('button', { name: 'action' })).not.toBeInTheDocument()
  })

  it('lists archived investment accounts with the other archived accounts', () => {
    mockArchivedAccounts = [
      {
        id: 'acc-old-broker',
        name: 'Old Brokerage',
        type: 'investment',
        currency: 'USD',
        balance: 0,
      },
    ]

    renderAccounts()

    expect(screen.getByText('noActive.title')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'kpi.label' })).not.toBeInTheDocument()
    const archived = screen.getByRole('region', { name: 'archived.title' })
    expect(within(archived).getByRole('link', { name: 'Old Brokerage' })).toHaveTextContent(
      'archived.badge'
    )
  })

  it('focuses an active cash account from the account query after load', async () => {
    mockAccounts = [
      { id: 'acc-active', name: 'Daily Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts('/accounts?account=acc-active')

    const card = await screen.findByRole('article', { name: 'Daily Checking' })
    await waitFor(() => expect(card).toHaveFocus())
    expect(card).toHaveAttribute('aria-current', 'true')
    expect(screen.getByText('link.located')).toBeInTheDocument()
  })

  it('focuses a credit card from the account query', async () => {
    mockAccounts = [
      {
        id: 'acc-card',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -10000,
      },
    ]

    renderAccounts('/accounts?account=acc-card')

    const card = await screen.findByRole('article', { name: 'Travel Card' })
    await waitFor(() => expect(card).toHaveFocus())
    expect(card).toHaveAttribute('aria-current', 'true')
  })

  it('reveals and focuses a portfolio account from the account query', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
      {
        id: 'acc-broker',
        name: 'Brokerage',
        type: 'investment',
        currency: 'USD',
        balance: 0,
      },
    ]

    renderAccounts('/accounts?account=acc-broker')

    const card = await screen.findByRole('article', { name: 'Brokerage' })
    await waitFor(() => expect(card).toHaveFocus())
    expect(card).toHaveAttribute('aria-current', 'true')
    await user.click(screen.getByRole('button', { name: 'actions.close' }))
    await waitFor(() => expect(screen.getByRole('link', { name: 'Brokerage' })).toHaveFocus())
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/accounts$/)
  })

  it('reveals and focuses an archived cash account from the account query', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]
    mockArchivedAccounts = [
      { id: 'acc-archived', name: 'Old Account', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts('/accounts?account=acc-archived')

    const card = await screen.findByRole('article', { name: 'Old Account' })
    await waitFor(() => expect(card).toHaveFocus())
    expect(card).toHaveAttribute('aria-current', 'true')
    expect(card).toHaveTextContent('archived.badge')
    await user.click(screen.getByRole('button', { name: 'actions.close' }))
    await waitFor(() => expect(screen.getByRole('link', { name: 'Old Account' })).toHaveFocus())
  })

  it('does not guess a different account when the linked id is unknown', async () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Daily Checking', type: 'checking', currency: 'USD', balance: 0 },
    ]

    renderAccounts('/accounts?account=Daily%20Checking')

    expect(await screen.findByRole('alert')).toHaveTextContent('link.unknown')
    const card = screen.getByRole('link', { name: 'Daily Checking' })
    expect(card).not.toHaveAttribute('aria-current')
    expect(card).not.toHaveFocus()
    expect(screen.queryByText('link.located')).not.toBeInTheDocument()
  })

  it('reads every listed account once and plots only the selected window in native centavos', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      {
        id: 'acc-usd',
        name: 'Everyday Checking',
        type: 'checking',
        currency: 'USD',
        balance: 4084885,
      },
      { id: 'acc-eur', name: 'Euro Cash', type: 'cash', currency: 'EUR', balance: 5000 },
      {
        id: 'acc-broker',
        name: 'Brokerage',
        type: 'investment',
        currency: 'USD',
        balance: 9_990_000,
      },
    ]
    mockQuery.mockResolvedValue([
      { account_id: 'acc-usd', date: '2026-03-23', balance: 2578212 },
      { account_id: 'acc-usd', date: '2026-09-20', balance: 4084885 },
      // The carry-in: evidence of the balance at the window start, not a point inside it.
      { account_id: 'acc-eur', date: '2026-02-01', balance: 50 },
      { account_id: 'acc-eur', date: '2026-04-01', balance: 100 },
      { account_id: 'acc-eur', date: '2026-05-01', balance: 250 },
    ])

    renderAccounts()

    await waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(1))
    const [sql, params] = mockQuery.mock.calls[0]
    expect(String(sql)).toContain('account_id IN ($1, $2, $3)')
    expect(String(sql)).toContain('MAX(p.date)')
    expect(String(sql)).not.toMatch(/\b(INSERT|UPDATE|DELETE|LIMIT)\b/i)
    expect(params).toEqual(['acc-broker', 'acc-eur', 'acc-usd', '2026-03-21', '2026-03-21'])

    const euro = await openAccount(user, 'Euro Cash')
    const history = await within(euro).findByRole('img', { name: 'history.title Euro Cash' })
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(history).toHaveTextContent('€1.00')
    expect(history).toHaveTextContent('€2.50')
    expect(history).not.toHaveTextContent('€0.50')
    expect(history).not.toHaveTextContent('$1.00')
    const root = euro.querySelector('[data-account-history]')
    expect(root).toHaveAttribute('data-balances', '100,250')
    expect(root).toHaveAttribute('data-currency', 'EUR')
    expect(root).toHaveAttribute('data-window-start', '2026-03-21')
    expect(within(euro).getByText('2026-03-21')).toBeInTheDocument()
    expect(euro).toHaveTextContent('history.coverageLead')
    expect(within(euro).getByText('pane.lastRecorded').parentElement).toHaveTextContent(
      'May 1, 2026'
    )
    expect(screen.queryByRole('article', { name: 'Everyday Checking' })).not.toBeInTheDocument()
  })

  it('does not draw a history line from fewer than two recorded points', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100 },
      {
        id: 'acc-card',
        name: 'Travel Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -10000,
        credit_limit: 100000,
      },
    ]
    mockQuery.mockResolvedValue([{ account_id: 'acc-1', date: '2026-09-20', balance: 100 }])

    renderAccounts()

    const checking = await openAccount(user, 'Checking')
    expect(await within(checking).findByText('history.single')).toBeInTheDocument()
    expect(within(checking).queryByText('history.slotEmpty')).not.toBeInTheDocument()
    expect(within(checking).queryByRole('img')).not.toBeInTheDocument()
    expect(within(checking).queryByTestId('line-chart')).not.toBeInTheDocument()
    expect(within(checking).queryByTestId('zero-line')).not.toBeInTheDocument()
    expect(checking.querySelector('[data-account-balance]')).toHaveTextContent('$1.00')

    const card = await openAccount(user, 'Travel Card')
    expect(await within(card).findByText('history.slotEmpty')).toBeInTheDocument()
    expect(within(card).queryByRole('img')).not.toBeInTheDocument()
    expect(within(card).queryByTestId('line-chart')).not.toBeInTheDocument()
    expect(card.querySelector('polyline')).not.toBeInTheDocument()
    expect(within(card).getByRole('progressbar', { name: 'utilization.label' })).toBeInTheDocument()
  })

  it('keeps the selected native balance readable when the history read fails', async () => {
    const user = userEvent.setup()
    mockQuery.mockRejectedValue(new Error('history read failed'))
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
    ]

    renderAccounts()

    expect(screen.getByRole('link', { name: 'Checking' })).toHaveTextContent('$2,500.00')
    const checking = await openAccount(user, 'Checking')
    expect(await within(checking).findByText('history.slotUnavailable')).toBeInTheDocument()
    expect(within(checking).queryByRole('img', { name: /history.title/ })).not.toBeInTheDocument()
    expect(within(checking).queryByTestId('line-chart')).not.toBeInTheDocument()
    expect(within(checking).queryByTestId('zero-line')).not.toBeInTheDocument()
    expect(checking.querySelector('[data-account-history]')).toHaveAttribute('data-balances', '')
    expect(checking.querySelector('[data-account-balance]')).toHaveTextContent('$2,500.00')
  })

  it('does not turn a failed history read into a zero line or a zero KPI series', async () => {
    const user = userEvent.setup()
    mockQuery.mockRejectedValue(new Error('history read failed'))
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 250000 },
      {
        id: 'acc-broker',
        name: 'Brokerage',
        type: 'investment',
        currency: 'USD',
        balance: 9_990_000,
      },
    ]

    renderAccounts()

    const kpi = screen.getByRole('region', { name: 'kpi.label' })
    expect(await within(kpi).findByText('kpi.historyUnavailable')).toBeInTheDocument()
    expect(within(kpi).queryByRole('img')).not.toBeInTheDocument()
    expect(within(kpi).getByRole('tab', { name: 'groups.bank' })).toHaveAccessibleDescription(
      /\$2,500\.00/
    )
    expect(screen.getByRole('link', { name: 'Checking' })).not.toHaveAccessibleDescription(
      /pane.notRecorded/
    )
    const checking = await openAccount(user, 'Checking')
    expect(await within(checking).findByText('history.slotUnavailable')).toBeInTheDocument()
    expect(mockQuery).toHaveBeenCalledTimes(1)
    expect(within(checking).queryByTestId('line-chart')).not.toBeInTheDocument()
    expect(within(checking).queryByTestId('zero-line')).not.toBeInTheDocument()
    expect(checking.querySelector('[data-account-history]')).toHaveAttribute('data-balances', '')
    expect(checking.querySelector('[data-account-balance]')).toHaveTextContent('$2,500.00')
  })

  it('keeps a flat recorded balance as a fact and does not replace the current headline', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 500000 },
    ]
    mockQuery.mockResolvedValue([
      { account_id: 'acc-1', date: '2026-04-30', balance: 18000 },
      { account_id: 'acc-1', date: '2026-09-18', balance: 18000 },
    ])

    renderAccounts()

    const checking = await openAccount(user, 'Checking')
    expect(await within(checking).findByText('history.flat')).toBeInTheDocument()
    expect(within(checking).queryByTestId('line-chart')).not.toBeInTheDocument()
    expect(within(checking).queryByTestId('zero-line')).not.toBeInTheDocument()
    expect(checking.querySelector('[data-account-balance]')).toHaveTextContent('$5,000.00')
    await user.click(within(checking).getByRole('button', { name: 'history.previous' }))
    expect(checking.querySelector('[data-account-balance]')).toHaveTextContent('$5,000.00')
    const selected = checking.querySelector('[data-history-selected]')
    expect(selected).toHaveAttribute('data-source-index', '0')
    expect(selected?.querySelector('time')).toHaveAttribute('datetime', '2026-04-30')
    expect(selected).toHaveTextContent('$180.00')
    expect(selected).toHaveTextContent('USD')
  })
})
