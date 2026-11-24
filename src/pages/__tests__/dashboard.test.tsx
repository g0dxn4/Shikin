import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import dayjs from 'dayjs'
import { createInstance, type i18n } from 'i18next'
import enDashboard from '@/i18n/locales/en/dashboard.json'
import esDashboard from '@/i18n/locales/es/dashboard.json'
import type { DatedExchangeRate } from '@shikin/finance-core/fx'
import type { RecurringRuleWithDetails } from '@/stores/recurring-store'
import { Dashboard } from '../dashboard'

// ResizeObserver polyfill for jsdom
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

let mockUpcomingI18n: i18n | null = null

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: {
        currencies?: string
        details?: string
        message?: string
        amount?: string
        count?: number
      }
    ) => {
      if (mockUpcomingI18n && key.startsWith('summarySupport.upcoming.')) {
        return mockUpcomingI18n.t(key, { ns: 'dashboard', defaultValue: key, ...options })
      }
      return options?.currencies
        ? `${key}: ${options.currencies}`
        : options?.details
          ? `${key}: ${options.details}`
          : options?.message
            ? `${key}: ${options.message}`
            : options?.amount
              ? `${options.amount} vs last month`
              : typeof options?.count === 'number'
                ? `${key}: ${options.count}`
                : key
    },
    i18n: { language: mockUpcomingI18n?.language ?? 'en', changeLanguage: vi.fn() },
  }),
}))

vi.mock('react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))

const mockFetchAccounts = vi.fn().mockResolvedValue(undefined)
const mockFetchTransactions = vi.fn().mockResolvedValue(undefined)
const mockOpenTransactionDialog = vi.fn()
const mockFetchGoals = vi.fn().mockResolvedValue(undefined)
const mockLoadRates = vi.fn().mockResolvedValue(undefined)
const mockRetrySplits = vi.fn()
const mockLoadHistory = vi.fn().mockResolvedValue(undefined)
const mockCalculateCurrent = vi.fn().mockResolvedValue(undefined)
const mockDashboardQuery = vi.fn().mockResolvedValue([])
const mockFetchRules = vi.fn<() => Promise<void>>()

vi.mock('@/lib/database', () => ({
  query: (...args: unknown[]) => mockDashboardQuery(...args),
}))

let mockNetWorthHistory: Array<{
  date: string
  netWorth: number
  assets: number
  liabilities: number
}> = []
let mockNetWorth = 0
let mockNetWorthComplete = true
let mockNetWorthCurrency = 'USD'
let mockNetWorthMissingCurrencies: string[] = []
let mockNetWorthUnresolvedAccountIds: string[] = []
let mockNetWorthIncompleteHoldingIds: string[] = []
let mockNetWorthLoading = false
let mockNetWorthHistoryComplete = true
let mockNetWorthHistoryAuthorityKey = 'USD|'
let mockNetWorthHistoryCurrency: string | null = 'USD'
let mockNetWorthHistoryRequestedPeriod = '6m'
let mockNetWorthHistoryLoading = false
let mockNetWorthHistoryError: string | null = null
let mockNetWorthHistoryMissingCurrencies: string[] = []
let mockNetWorthTotalAssets: number | null = 0
let mockNetWorthTotalLiabilities: number | null = 0
let mockNetWorthTotalInvestments: number | null = 0
let mockNetWorthAssetBreakdown: Array<{
  id: string
  name: string
  type: string
  currency: string
  balance: number
  convertedBalance: number | null
}> = []
let mockNetWorthLiabilityBreakdown: Array<{
  id: string
  name: string
  type: string
  currency: string
  balance: number
  convertedBalance: number | null
}> = []
let mockMainCurrency: string | null = 'USD'
let mockManualRates: DatedExchangeRate[] = []

function makeRate(fromCurrency: string, toCurrency: string, rateDecimal: string) {
  return {
    id: `${fromCurrency}-${toCurrency}-${rateDecimal}`,
    fromCurrency,
    toCurrency,
    rateDecimal,
    effectiveFrom: '2000-01-01',
    supersedesRateId: null,
    createdAt: '2000-01-01T00:00:00.000Z',
    sourceNote: null,
  } satisfies DatedExchangeRate
}

const mockConvertHistoricalToPreferred = vi.fn((amount: number, currency: string) => {
  if (!mockMainCurrency) {
    return {
      complete: false as const,
      preferredCurrency: 'USD',
      missingCurrencies: [] as string[],
      reason: 'main_currency_unconfigured' as const,
    }
  }
  if (currency === mockMainCurrency) {
    return {
      complete: true as const,
      preferredCurrency: mockMainCurrency,
      amountCentavos: amount,
      missingCurrencies: [] as const,
    }
  }
  const rate = mockManualRates.find(
    (item) => item.fromCurrency === currency && item.toCurrency === mockMainCurrency
  )
  return rate
    ? {
        complete: true as const,
        preferredCurrency: mockMainCurrency,
        amountCentavos: Math.round(amount * Number(rate.rateDecimal)),
        missingCurrencies: [] as const,
      }
    : {
        complete: false as const,
        preferredCurrency: mockMainCurrency,
        missingCurrencies: [currency],
        reason: 'missing_exchange_rates' as const,
      }
})

vi.mock('@/stores/ui-store', () => ({
  useUIStore: () => ({
    openTransactionDialog: mockOpenTransactionDialog,
  }),
}))

let mockAccounts: unknown[] = []
let mockInvestments: unknown[] = []
let mockTransactions: unknown[] = []
let mockGoals: unknown[] = []
let mockAccountError: string | null = null
let mockTransactionError: string | null = null
let mockGoalError: string | null = null
let mockCurrencyError: string | null = null
let mockSplitsError: string | null = null
let mockRecurringRules: RecurringRuleWithDetails[] = []
let mockRecurringRulesError: string | null = null
let mockLinkedPaymentIds: ReadonlySet<string> | null = new Set()
let mockLinkedPaymentsError: string | null = null

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: mockAccounts,
    isLoading: false,
    fetchError: mockAccountError,
    error: mockAccountError,
    fetch: mockFetchAccounts,
  }),
}))

vi.mock('@/stores/investment-store', () => ({
  useInvestmentStore: () => ({
    investments: mockInvestments,
  }),
}))

vi.mock('@/stores/transaction-store', () => ({
  useTransactionStore: () => ({
    transactions: mockTransactions,
    isLoading: false,
    fetchError: mockTransactionError,
    error: mockTransactionError,
    fetch: mockFetchTransactions,
  }),
}))

vi.mock('@/stores/recurring-store', () => ({
  useRecurringStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      rules: mockRecurringRules,
      isLoading: false,
      fetchError: mockRecurringRulesError,
      fetch: mockFetchRules,
    }),
}))

vi.mock('@/stores/goal-store', () => ({
  useGoalStore: () => ({
    goals: mockGoals,
    fetchError: mockGoalError,
    fetch: mockFetchGoals,
  }),
}))

vi.mock('@/stores/currency-store', () => ({
  useCurrencyStore: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      mainCurrency: mockMainCurrency,
      preferredCurrency: mockMainCurrency ?? 'USD',
      manualRates: mockManualRates,
      error: mockCurrencyError,
      loadRates: mockLoadRates,
      convertHistoricalToPreferred: mockConvertHistoricalToPreferred,
    }
    return selector ? selector(state) : state
  },
}))

vi.mock('@/stores/spending-insights-store', () => ({
  useSpendingInsightsStore: () => ({
    insights: [],
    momComparisons: [],
    isLoading: false,
    loadComparisons: vi.fn(),
  }),
}))

vi.mock('@/stores/net-worth-store', () => ({
  useNetWorthStore: () => ({
    history: mockNetWorthHistory,
    historyComplete: mockNetWorthHistoryComplete,
    historyAuthorityKey: mockNetWorthHistoryAuthorityKey,
    historyCurrency: mockNetWorthHistoryCurrency,
    historyRequestedPeriod: mockNetWorthHistoryRequestedPeriod,
    historyLoading: mockNetWorthHistoryLoading,
    historyError: mockNetWorthHistoryError,
    historyMissingCurrencies: mockNetWorthHistoryMissingCurrencies,
    isLoading: mockNetWorthLoading,
    loadHistory: mockLoadHistory,
    calculateCurrent: mockCalculateCurrent,
    totalsComplete: mockNetWorthComplete,
    netWorth: mockNetWorth,
    preferredCurrency: mockNetWorthCurrency,
    totalAssets: mockNetWorthTotalAssets,
    totalLiabilities: mockNetWorthTotalLiabilities,
    totalInvestments: mockNetWorthTotalInvestments,
    assetBreakdown: mockNetWorthAssetBreakdown,
    liabilityBreakdown: mockNetWorthLiabilityBreakdown,
    missingCurrencies: mockNetWorthMissingCurrencies,
    unresolvedAccountIds: mockNetWorthUnresolvedAccountIds,
    incompleteHoldingIds: mockNetWorthIncompleteHoldingIds,
  }),
}))

vi.mock('@/components/dashboard/use-dashboard-splits', () => ({
  useDashboardSplits: () => ({
    splits: [],
    linkedPaymentIds: mockLinkedPaymentIds,
    isLoading: false,
    error: mockSplitsError,
    linkedPaymentsError: mockLinkedPaymentsError,
    retry: mockRetrySplits,
  }),
}))

vi.mock('@/components/ui/safe-chart', () => ({
  SafeChart: (props: { children: React.ReactNode }) => <div>{props.children}</div>,
}))

vi.mock('recharts', () => ({
  LineChart: () => null,
  Line: () => null,
  BarChart: () => null,
  Bar: () => null,
  ComposedChart: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
  Legend: () => null,
  ResponsiveContainer: () => null,
  PieChart: () => null,
  Pie: () => null,
  Cell: () => null,
  AreaChart: () => null,
  Area: () => null,
}))

describe('Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    mockAccounts = []
    mockInvestments = []
    mockTransactions = []
    mockGoals = []
    mockAccountError = null
    mockTransactionError = null
    mockGoalError = null
    mockCurrencyError = null
    mockSplitsError = null
    mockLinkedPaymentIds = new Set()
    mockLinkedPaymentsError = null
    mockNetWorthHistory = []
    mockNetWorth = 0
    mockNetWorthComplete = true
    mockNetWorthCurrency = 'USD'
    mockNetWorthMissingCurrencies = []
    mockNetWorthUnresolvedAccountIds = []
    mockNetWorthIncompleteHoldingIds = []
    mockNetWorthLoading = false
    mockNetWorthHistoryComplete = true
    mockNetWorthHistoryAuthorityKey = 'USD|'
    mockNetWorthHistoryCurrency = 'USD'
    mockNetWorthHistoryRequestedPeriod = '6m'
    mockNetWorthHistoryLoading = false
    mockNetWorthHistoryError = null
    mockNetWorthHistoryMissingCurrencies = []
    mockNetWorthTotalAssets = 0
    mockNetWorthTotalLiabilities = 0
    mockNetWorthTotalInvestments = 0
    mockNetWorthAssetBreakdown = []
    mockNetWorthLiabilityBreakdown = []
    mockMainCurrency = 'USD'
    mockManualRates = []
    mockDashboardQuery.mockReset()
    mockDashboardQuery.mockResolvedValue([])
    mockCalculateCurrent.mockReset()
    mockCalculateCurrent.mockImplementation(() => new Promise<void>(() => {}))
    mockRecurringRules = []
    mockRecurringRulesError = null
    mockFetchRules.mockReset()
    mockFetchRules.mockImplementation(() => new Promise<void>(() => {}))
  })

  it('fails category analytics closed when split allocations cannot be loaded', async () => {
    const user = userEvent.setup()
    mockSplitsError = 'Split query failed'
    render(<Dashboard />)

    const outflows = within(screen.getByRole('region', { name: 'summarySupport.outflows.title' }))
    expect(outflows.getByRole('status')).toHaveTextContent('analytics.categoriesUnavailable')
    expect(outflows.queryByRole('img')).not.toBeInTheDocument()

    await user.click(screen.getByText('analytics.categories'))

    expect(screen.getAllByText(/analytics.categoriesUnavailable/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Split query failed/).length).toBeGreaterThan(0)
    expect(screen.queryByLabelText('analytics.categoriesChartLabel')).not.toBeInTheDocument()
  })

  it('calls fetchAccounts and fetchTransactions on mount', () => {
    render(<Dashboard />)

    expect(mockFetchAccounts).toHaveBeenCalled()
    expect(mockFetchTransactions).toHaveBeenCalled()
  })

  it('shows recorded snapshots on summary and switches to history and comparison views', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'nu', name: 'Nu Card', type: 'credit_card', currency: 'USD', balance: -12000 },
      { id: 'bbva', name: 'BBVA', type: 'checking', currency: 'USD', balance: 85000 },
    ]
    mockNetWorthHistory = [
      { date: '2026-01-01', netWorth: 60000, assets: 80000, liabilities: 20000 },
      { date: '2026-02-01', netWorth: 73000, assets: 85000, liabilities: 12000 },
    ]
    mockDashboardQuery.mockImplementation((_sql: string, params: unknown[]) =>
      Promise.resolve(
        params[0] === 'nu'
          ? [{ date: '2026-02-01', balance: -12000 }]
          : [{ date: '2026-02-01', balance: 85000 }]
      )
    )

    render(<Dashboard />)

    expect(screen.getByRole('tab', { name: 'overview.views.summary' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    const summary = document.getElementById('overview-summary-panel')!
    const recorded = document.getElementById('overview-summary-recorded-snapshots')
    expect(recorded).toHaveTextContent('Jan 1, 2026')
    expect(recorded).toHaveTextContent('Feb 1, 2026')
    expect(recorded).toHaveTextContent('$600.00')
    expect(recorded).toHaveTextContent('$730.00')
    expect(recorded?.closest('details')).toBeTruthy()
    expect(recorded?.closest('[role="img"]')).toBeNull()
    expect(recorded?.closest('.sr-only')).toBeNull()
    expect(
      summary.querySelector('[aria-describedby="overview-summary-recorded-snapshots"]')
    ).toBeNull()
    expect(screen.getByRole('group', { name: 'overview.summaryRange.label' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'overview.summaryRange.names.6m' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByRole('button', { name: 'overview.summaryRange.names.6m' })).toHaveClass(
      'min-h-11'
    )
    expect(screen.queryByRole('img', { name: 'overview.chartTitle' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'overview.views.history' }))
    expect(screen.getByLabelText('overview.chartTitle')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'overview.views.comparison' }))
    expect(screen.getByLabelText('overview.comparison.firstAccount')).toBeInTheDocument()
    expect(screen.getByLabelText('overview.comparison.secondAccount')).toBeInTheDocument()
    await waitFor(() => expect(mockDashboardQuery).toHaveBeenCalledTimes(2))
  })

  it('withholds the history chart, table, and delta when its authority is stale', async () => {
    mockNetWorthHistory = [
      { date: '2026-01-01', netWorth: 12_345, assets: 12_345, liabilities: 0 },
      { date: '2026-02-01', netWorth: 67_890, assets: 67_890, liabilities: 0 },
    ]
    mockNetWorthHistoryAuthorityKey = 'USD|obsolete-rate'

    render(<Dashboard />)
    await userEvent.setup().click(screen.getByRole('tab', { name: 'overview.views.history' }))

    expect(screen.getByRole('alert')).toHaveTextContent('overview.historyUnavailable')
    expect(screen.queryByRole('img', { name: 'overview.chartTitle' })).not.toBeInTheDocument()
    expect(document.getElementById('overview-summary-recorded-snapshots')).toBeNull()
    expect(document.getElementById('overview-summary-composition')).toBeNull()
    expect(screen.queryByText('$123.45')).not.toBeInTheDocument()
    expect(screen.queryByText('$678.90')).not.toBeInTheDocument()
  })

  it('withholds the history chart, table, and delta when its requested period is stale', async () => {
    mockNetWorthHistory = [
      { date: '2026-01-01', netWorth: 12_345, assets: 12_345, liabilities: 0 },
      { date: '2026-02-01', netWorth: 67_890, assets: 67_890, liabilities: 0 },
    ]
    mockNetWorthHistoryRequestedPeriod = '1y'

    render(<Dashboard />)
    await userEvent.setup().click(screen.getByRole('tab', { name: 'overview.views.history' }))

    expect(screen.getByRole('alert')).toHaveTextContent('overview.historyUnavailable')
    expect(screen.queryByRole('img', { name: 'overview.chartTitle' })).not.toBeInTheDocument()
    expect(document.getElementById('overview-summary-recorded-snapshots')).toBeNull()
    expect(document.getElementById('overview-summary-composition')).toBeNull()
    expect(screen.queryByText('$123.45')).not.toBeInTheDocument()
    expect(screen.queryByText('$678.90')).not.toBeInTheDocument()
  })

  it('draws current composition from the net-worth breakdown, not account liquid totals', async () => {
    const user = userEvent.setup()
    mockAccounts = [
      { id: 'checking', name: 'Checking', type: 'checking', currency: 'USD', balance: 9_999_999 },
    ]
    mockNetWorth = 87_500
    mockNetWorthComplete = true
    mockNetWorthTotalAssets = 112_500
    mockNetWorthTotalLiabilities = 25_000
    mockNetWorthTotalInvestments = 20_000
    mockNetWorthAssetBreakdown = [
      {
        id: 'checking',
        name: 'Checking',
        type: 'checking',
        currency: 'USD',
        balance: 9_999_999,
        convertedBalance: 80_000,
      },
      {
        id: 'credit-plus',
        name: 'Card with positive credit',
        type: 'credit_card',
        currency: 'USD',
        balance: 12_500,
        convertedBalance: 12_500,
      },
    ]
    mockNetWorthLiabilityBreakdown = [
      {
        id: 'card',
        name: 'Card',
        type: 'credit_card',
        currency: 'MXN',
        balance: -1,
        convertedBalance: 25_000,
      },
    ]
    mockNetWorthHistory = []
    mockCalculateCurrent.mockResolvedValue(undefined)

    render(<Dashboard />)

    const table = await screen.findByRole('table', { name: 'overview.summaryComposition' })
    expect(
      within(document.getElementById('overview-summary-panel')!).getByText('$875.00', {
        selector: 'strong',
      })
    ).toBeInTheDocument()
    expect(table).toHaveTextContent('Checking')
    expect(table).toHaveTextContent('overview.summaryHoldings')
    expect(table).toHaveTextContent('$800.00')
    expect(table).toHaveTextContent('$200.00')
    expect(table).toHaveTextContent('$250.00')
    expect(screen.queryByText('$99,999.99')).not.toBeInTheDocument()
    const balance = within(screen.getByRole('region', { name: 'summarySupport.balance.title' }))
    expect(balance.getByRole('button', { name: /groups\.cashAndBank/ })).toHaveTextContent(
      '$800.00'
    )
    expect(balance.getByRole('button', { name: /groups\.investments/ })).toHaveTextContent(
      '$200.00'
    )
    const cardCredit = balance.getByRole('button', { name: /groups\.cardCredit/ })
    expect(cardCredit).toHaveTextContent('$125.00')
    expect(cardCredit).not.toHaveTextContent('-$125.00')
    const liabilities = balance.getByRole('button', { name: /balance\.liabilities/ })
    expect(liabilities).toHaveTextContent('-$250.00')
    expect(balance.queryByText('Checking')).not.toBeInTheDocument()
    expect(balance.getByRole('link')).toHaveAttribute('href', '/net-worth')
    expect(document.getElementById('overview-summary-recorded-snapshots')).toBeNull()

    await user.click(liabilities)
    const debtList = screen.getByRole('dialog', { name: 'summarySupport.balance.liabilities' })
    const debtAccount = within(debtList).getByRole('link', { name: /Card/ })
    expect(debtAccount).toHaveAttribute('href', '/accounts?account=card')
    expect(debtAccount).toHaveTextContent('-$250.00')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(liabilities).toHaveFocus())

    await user.click(cardCredit)
    const creditList = screen.getByRole('dialog', {
      name: 'summarySupport.balance.groups.cardCredit',
    })
    const creditAccount = within(creditList).getByRole('link', {
      name: /Card with positive credit/,
    })
    expect(creditAccount).toHaveAttribute('href', '/accounts?account=credit-plus')
    expect(creditAccount).toHaveTextContent('$125.00')
    expect(creditAccount).not.toHaveTextContent('-$125.00')
  })

  it.each(['en', 'es'] as const)('previews bills in %s using stored evidence', async (language) => {
    mockUpcomingI18n = createInstance()
    await mockUpcomingI18n.init({
      lng: language,
      fallbackLng: false,
      resources: { en: { dashboard: enDashboard }, es: { dashboard: esDashboard } },
      defaultNS: 'dashboard',
    })
    const today = dayjs('2026-05-23')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(today.toDate())
    try {
      mockAccounts = [{ id: 'active', name: 'Cash', type: 'cash', currency: 'USD' }]
      mockMainCurrency = null
      const date = (days: number) => today.add(days, 'day').format('YYYY-MM-DD')
      const rule: RecurringRuleWithDetails = {
        id: 'rule',
        description: 'Scheduled bill',
        amount: 4_500,
        currency: 'USD',
        type: 'expense',
        frequency: 'weekly',
        next_date: date(0),
        end_date: date(13),
        account_id: 'active',
        to_account_id: null,
        category_id: null,
        subcategory_id: null,
        tags: '',
        notes: null,
        active: 1,
        anchor_kind: null,
        anchor_day: null,
        created_at: '',
        updated_at: '',
      }
      mockRecurringRules = [
        rule,
        {
          ...rule,
          id: 'unknown-currency',
          description: 'Undenominated bill',
          currency: null,
          account_currency: 'USD',
          frequency: 'yearly',
          next_date: date(11),
        },
        {
          ...rule,
          id: 'token',
          description: 'Token subscription',
          currency: 'USDT',
          amount: 1_234,
          frequency: 'yearly',
          next_date: date(12),
        },
        ...[1, 2].map((n) => ({
          ...rule,
          id: `late-${n}`,
          description: `Later bill ${n}`,
          next_date: date(13),
        })),
        { ...rule, id: 'paused', description: 'Paused bill', active: 0 },
        { ...rule, id: 'archived', description: 'Archived bill', account_id: 'archived' },
        {
          ...rule,
          id: 'out-of-window',
          description: 'Outside the window',
          next_date: date(14),
          end_date: null,
        },
      ]
      mockTransactions = [
        {
          id: 'paid',
          account_id: 'active',
          recurring_rule_id: 'rule',
          description: 'Paid bill',
          date: date(0),
          type: 'expense',
          status: 'posted',
          currency: 'USD',
          amount: 4_500,
        },
        {
          id: 'pending',
          account_id: 'active',
          recurring_rule_id: 'rule',
          description: 'Pending bill',
          date: date(7),
          type: 'expense',
          status: 'pending',
          currency: 'EUR',
          amount: 6_500,
        },
      ]
      mockFetchRules.mockResolvedValue(undefined)
      render(<Dashboard />)

      const upcoming = within(
        screen.getByRole('region', { name: language === 'en' ? 'Coming up' : 'Próximos pagos' })
      )
      expect(upcoming.getByRole('status')).toHaveTextContent(
        language === 'en' ? 'Loading scheduled bills' : 'Cargando pagos programados'
      )
      const pending = await upcoming.findByText('Pending bill')
      expect(pending.closest('li')).toHaveTextContent(language === 'en' ? '€65.00' : /65,00\s*€/)
      expect(pending.closest('li')).toHaveTextContent('EUR')
      expect(pending.closest('li')).toHaveTextContent(
        language === 'en' ? 'Pending charge' : 'Cargo pendiente'
      )
      expect(pending.closest('li')?.querySelector('time')).toHaveAttribute('datetime', date(7))
      expect(upcoming.getByText('Undenominated bill').closest('li')).toHaveTextContent(
        language === 'en' ? 'Amount unavailable' : 'Importe no disponible'
      )
      const token = upcoming.getByText('Token subscription').closest('li')
      expect(token).toHaveTextContent(language === 'en' ? '12.34 USDT' : '12,34 USDT')
      expect(token).toHaveTextContent(language === 'en' ? 'Projected' : 'Previsto')
      expect(upcoming.getByText(language === 'en' ? '5 bills' : '5 pagos')).toBeInTheDocument()
      expect(upcoming.getAllByRole('listitem')).toHaveLength(4)
      expect(upcoming.queryByText('Later bill 2')).not.toBeInTheDocument()
      expect(upcoming.getByRole('link')).toHaveAttribute('href', '/bill-calendar')
      expect(mockFetchRules).toHaveBeenCalledTimes(1)
      expect(mockDashboardQuery).not.toHaveBeenCalled()
    } finally {
      mockUpcomingI18n = null
      vi.useRealTimers()
    }
  })

  it('keeps the bill calendar reachable when reading recurring rules fails', async () => {
    mockRecurringRulesError = 'Read failed'
    mockFetchRules.mockRejectedValue(new Error(mockRecurringRulesError))
    render(<Dashboard />)
    const upcoming = within(screen.getByRole('region', { name: 'summarySupport.upcoming.title' }))
    expect(await upcoming.findByText('summarySupport.upcoming.readError')).toBeInTheDocument()
    expect(upcoming.getByRole('link')).toHaveAttribute('href', '/bill-calendar')
    expect(upcoming.queryByText('summarySupport.upcoming.empty')).not.toBeInTheDocument()

    mockRecurringRulesError = null
    mockFetchRules.mockResolvedValue(undefined)
    await userEvent
      .setup()
      .click(upcoming.getByRole('button', { name: 'summarySupport.upcoming.retry' }))
    expect(await upcoming.findByText('summarySupport.upcoming.empty')).toBeInTheDocument()
  })

  it('does not draw a composition bar when the breakdown does not reconcile', async () => {
    mockNetWorth = 75_000
    mockNetWorthComplete = true
    mockNetWorthTotalAssets = 100_001
    mockNetWorthTotalLiabilities = 25_000
    mockNetWorthTotalInvestments = 20_000
    mockNetWorthAssetBreakdown = [
      {
        id: 'checking',
        name: 'Checking',
        type: 'checking',
        currency: 'USD',
        balance: 80_000,
        convertedBalance: 80_000,
      },
    ]
    mockNetWorthLiabilityBreakdown = [
      {
        id: 'card',
        name: 'Card',
        type: 'credit_card',
        currency: 'USD',
        balance: -25_000,
        convertedBalance: 25_000,
      },
    ]
    mockNetWorthHistory = []
    mockCalculateCurrent.mockResolvedValue(undefined)

    render(<Dashboard />)

    expect(await screen.findByText('$750.00')).toBeInTheDocument()
    expect(document.getElementById('overview-summary-composition')).toBeNull()
    expect(screen.queryByText('$800.00')).not.toBeInTheDocument()
    expect(document.getElementById('overview-summary-panel')).toHaveTextContent(
      'overview.summaryCompositionUnproven'
    )
  })

  it('removes only the Overview toolbar add action', () => {
    const { container } = render(<Dashboard />)

    expect(container.querySelector('.page-toolbar')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'addTransaction' })).toBeInTheDocument()
  })

  describe('without accounts', () => {
    it('keeps dashboard intelligence visible', () => {
      render(<Dashboard />)

      expect(screen.getAllByText('analytics.spendingAndCashFlow').length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText('recentActivity')).toBeInTheDocument()
      expect(screen.queryByText('empty.addAccount')).not.toBeInTheDocument()
    })
  })

  it('does not render dashboard alerts or forecasts', () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
    ]
    mockTransactions = [
      {
        id: 'tx-1',
        description: 'Coffee',
        type: 'expense',
        amount: 500,
        currency: 'USD',
        date: dayjs().format('YYYY-MM-DD'),
        category_color: null,
        category_name: null,
        account_name: 'Checking',
      },
    ]

    render(<Dashboard />)

    expect(screen.queryByText('alerts.title')).not.toBeInTheDocument()
    expect(screen.queryByText('forecast.title')).not.toBeInTheDocument()
  })

  it('shows a visible error banner when core dashboard data fails', () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 1000 },
    ]
    mockTransactions = [
      {
        id: 'tx-1',
        description: 'Coffee',
        type: 'expense',
        amount: 500,
        currency: 'USD',
        date: dayjs().format('YYYY-MM-DD'),
        category_color: null,
        category_name: null,
        account_name: 'Checking',
      },
    ]
    mockAccountError = 'Accounts unavailable'
    mockTransactionError = 'Transactions unavailable'

    render(<Dashboard />)

    expect(screen.getByText('errors.title')).toBeInTheDocument()
    expect(screen.getByText('errors.accounts: Accounts unavailable')).toBeInTheDocument()
    expect(screen.getByText('errors.transactions: Transactions unavailable')).toBeInTheDocument()
  })

  it('keeps goal and exchange rate partial failures visible', () => {
    mockAccounts = [
      { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 1000 },
    ]
    mockGoalError = 'Goals unavailable'
    mockCurrencyError = 'Rates unavailable'

    render(<Dashboard />)

    expect(screen.getByText('errors.title')).toBeInTheDocument()
    expect(screen.getByText('errors.goals: Goals unavailable')).toBeInTheDocument()
    expect(screen.getByText('errors.rates: Rates unavailable')).toBeInTheDocument()
  })

  it('shows account load failures in the dashboard error banner', () => {
    mockAccountError = 'Accounts unavailable'

    render(<Dashboard />)

    expect(screen.getByText('errors.title')).toBeInTheDocument()
    expect(screen.getByText('errors.accounts: Accounts unavailable')).toBeInTheDocument()
    expect(screen.queryByText('empty.addAccount')).not.toBeInTheDocument()
  })

  describe('with accounts', () => {
    beforeEach(() => {
      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 150000 },
        { id: 'acc-2', name: 'Savings', type: 'savings', currency: 'USD', balance: 50000 },
        { id: 'acc-3', name: 'Credit', type: 'credit_card', currency: 'USD', balance: -10000 },
        { id: 'acc-4', name: 'Extra', type: 'cash', currency: 'USD', balance: 5000 },
      ]
    })

    it('shows the complete net-worth-store calculation in the hero card', async () => {
      mockNetWorth = 195000
      mockCalculateCurrent.mockResolvedValue(undefined)

      render(<Dashboard />)

      expect(await screen.findByText('$1,950.00')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('withholds a previously complete current value while corrected manual-rate authority recalculates', async () => {
      mockNetWorth = 195000
      mockCalculateCurrent.mockResolvedValue(undefined)
      const { rerender } = render(<Dashboard />)
      expect(await screen.findByText('$1,950.00')).toBeInTheDocument()

      mockCalculateCurrent.mockImplementationOnce(() => new Promise<void>(() => {}))
      mockManualRates = [makeRate('EUR', 'USD', '1.25')]
      rerender(<Dashboard />)

      expect(screen.getByRole('alert')).toHaveTextContent('currency.totalUnavailable')
      expect(screen.queryByText('$1,950.00')).not.toBeInTheDocument()
    })

    it('withholds an incomplete current net worth and identifies missing rates', async () => {
      mockNetWorthComplete = false
      mockCalculateCurrent.mockResolvedValue(undefined)
      mockNetWorthMissingCurrencies = ['EUR']

      render(<Dashboard />)

      const warning = await screen.findByRole('alert')
      expect(warning).toHaveTextContent('currency.totalUnavailable')
      expect(warning).toHaveTextContent('currency.missingRates: EUR')
      expect(screen.queryByText('$1,950.00')).not.toBeInTheDocument()
      const balance = within(screen.getByRole('region', { name: 'summarySupport.balance.title' }))
      expect(balance.queryByText('overview.summaryAssets')).not.toBeInTheDocument()
      expect(await balance.findByText('currency.missingRates: EUR')).toBeInTheDocument()
    })

    it('names unvalued holdings instead of an empty FX sentence', async () => {
      mockNetWorthComplete = false
      mockNetWorthMissingCurrencies = []
      mockNetWorthIncompleteHoldingIds = ['hold-unvalued-1', 'hold-unvalued-2']

      render(<Dashboard />)

      const warning = await screen.findByRole('alert')
      expect(warning).toHaveTextContent('currency.totalUnavailable')
      expect(warning).toHaveTextContent('netWorth.incompleteHoldings: 2')
      expect(warning).not.toHaveTextContent('currency.missingRates')
      expect(warning).not.toHaveTextContent('hold-unvalued-1')
      expect(warning).not.toHaveTextContent('quote')
    })

    it('names unresolved ownership instead of an empty FX sentence', async () => {
      mockNetWorthComplete = false
      mockNetWorthMissingCurrencies = []
      mockNetWorthUnresolvedAccountIds = ['acct-unresolved-ownership']

      render(<Dashboard />)

      const warning = await screen.findByRole('alert')
      expect(warning).toHaveTextContent('netWorth.unresolvedOwnership: 1')
      expect(warning).not.toHaveTextContent('currency.missingRates')
      expect(warning).not.toHaveTextContent('acct-unresolved-ownership')
    })

    it('combines real FX names with holding and ownership counts', async () => {
      mockNetWorthComplete = false
      mockNetWorthMissingCurrencies = ['EUR', 'MXN']
      mockNetWorthIncompleteHoldingIds = ['hold-a']
      mockNetWorthUnresolvedAccountIds = ['acct-a', 'acct-b']

      render(<Dashboard />)

      const warning = await screen.findByRole('alert')
      expect(warning).toHaveTextContent('currency.missingRates: EUR, MXN')
      expect(warning).toHaveTextContent('netWorth.incompleteHoldings: 1')
      expect(warning).toHaveTextContent('netWorth.unresolvedOwnership: 2')
      expect(warning).not.toHaveTextContent('hold-a')
      expect(warning).not.toHaveTextContent('acct-a')
    })

    it('falls back to a generic unavailable reason when incomplete lists are empty', async () => {
      mockNetWorthComplete = false
      mockNetWorthMissingCurrencies = []
      mockNetWorthIncompleteHoldingIds = []
      mockNetWorthUnresolvedAccountIds = []

      render(<Dashboard />)

      const warning = await screen.findByRole('alert')
      expect(warning).toHaveTextContent('netWorth.unavailable')
      expect(warning).not.toHaveTextContent('currency.missingRates')
    })

    it('does not render account preview cards', async () => {
      render(<Dashboard />)
      await waitFor(() =>
        expect(
          within(document.getElementById('overview-comparison-panel')!).queryByText(
            'overview.comparison.loading'
          )
        ).not.toBeInTheDocument()
      )

      expect(screen.queryByRole('heading', { name: 'Checking' })).not.toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Savings' })).not.toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Credit' })).not.toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Extra' })).not.toBeInTheDocument()
    })

    it('renders zero and negative complete net worth without inventing a mixed total', async () => {
      mockCalculateCurrent.mockResolvedValue(undefined)
      const { unmount } = render(<Dashboard />)
      expect(await screen.findAllByText('$0.00')).not.toHaveLength(0)
      unmount()

      mockNetWorth = -1250
      render(<Dashboard />)
      expect(await screen.findByText('-$12.50')).toBeInTheDocument()
    })
  })

  describe('with transactions', () => {
    beforeEach(() => {
      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      ]
    })

    it('renders recent transactions (up to 8)', () => {
      mockTransactions = Array.from({ length: 10 }, (_, i) => ({
        id: `tx-${i}`,
        description: `Transaction ${i}`,
        type: 'expense',
        amount: 1000,
        currency: 'USD',
        date: '2024-01-15',
        category_color: null,
        category_name: null,
        account_name: 'Checking',
      }))

      render(<Dashboard />)

      // Only first 8 shown
      expect(screen.getByText('Transaction 0')).toBeInTheDocument()
      expect(screen.getByText('Transaction 7')).toBeInTheDocument()
      expect(screen.queryByText('Transaction 8')).not.toBeInTheDocument()
    })

    it('income shown in success color, expense in destructive', () => {
      mockTransactions = [
        {
          id: 'tx-inc',
          description: 'Salary',
          type: 'income',
          amount: 500000,
          currency: 'USD',
          date: '2024-01-15',
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
        {
          id: 'tx-exp',
          description: 'Rent',
          type: 'expense',
          amount: 200000,
          currency: 'USD',
          date: '2024-01-15',
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
      ]

      const { container } = render(<Dashboard />)

      // Find the transaction amount spans (font-heading text-sm font-semibold)
      const amountSpans = container.querySelectorAll('span.font-heading.text-sm.font-semibold')
      const successSpan = Array.from(amountSpans).find((el) =>
        el.classList.contains('text-success')
      )
      const destructiveSpan = Array.from(amountSpans).find((el) =>
        el.classList.contains('text-destructive')
      )

      expect(successSpan).toBeInTheDocument()
      expect(successSpan!.textContent).toContain('+')
      expect(destructiveSpan).toBeInTheDocument()
      expect(destructiveSpan!.textContent).toContain('-')
    })

    it('"Add Transaction" button calls openTransactionDialog', async () => {
      const user = userEvent.setup()
      mockTransactions = []

      render(<Dashboard />)

      // Empty transaction state shows add button
      const addBtn = screen.getByText('addTransaction')
      await user.click(addBtn)

      expect(mockOpenTransactionDialog).toHaveBeenCalled()
    })
  })

  describe('metrics', () => {
    it('computes monthly income/expenses and savings rate', () => {
      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      ]
      const today = dayjs().format('YYYY-MM-DD')
      mockTransactions = [
        {
          id: 'tx-1',
          description: 'Salary',
          type: 'income',
          amount: 500000,
          currency: 'USD',
          date: today,
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
        {
          id: 'tx-2',
          description: 'Rent',
          type: 'expense',
          amount: 200000,
          currency: 'USD',
          date: today,
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
      ]

      render(<Dashboard />)

      // Monthly income: $5,000.00 (may appear in multiple places)
      expect(screen.getAllByText('$5,000.00').length).toBeGreaterThanOrEqual(1)
      // Monthly expenses: $2,000.00
      expect(screen.getAllByText('$2,000.00').length).toBeGreaterThanOrEqual(1)
      // Savings rate: (5000-2000)/5000*100 = 60%
      expect(screen.getByText('60%')).toBeInTheDocument()
    })

    it('leaves a card payment linked to a statement out of monthly spending', () => {
      const today = dayjs().format('YYYY-MM-DD')
      const row = (id: string, type: string, amount: number) => ({
        id,
        description: id,
        type,
        amount,
        currency: 'USD',
        date: today,
        category_color: null,
        category_name: null,
        account_name: 'Checking',
      })
      mockTransactions = [
        row('salary', 'income', 500000),
        row('rent', 'expense', 200000),
        row('card-payment', 'expense', 150000),
      ]
      mockLinkedPaymentIds = new Set(['card-payment'])

      render(<Dashboard />)

      expect(screen.getAllByText('$2,000.00').length).toBeGreaterThanOrEqual(1)
      expect(screen.queryByText('$3,500.00')).not.toBeInTheDocument()
      expect(screen.getByText('60%')).toBeInTheDocument()
    })

    it('withholds cash-flow figures while card payment links cannot be loaded', () => {
      mockTransactions = [
        {
          id: 'rent',
          description: 'Rent',
          type: 'expense',
          amount: 200000,
          currency: 'USD',
          date: dayjs().format('YYYY-MM-DD'),
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
      ]
      mockLinkedPaymentIds = null
      mockLinkedPaymentsError = 'Link query failed'

      render(<Dashboard />)

      expect(screen.getAllByText(/errors.cardPaymentLinks: Link query failed/).length).toBe(1)
      expect(screen.queryByText('$2,000.00')).not.toBeInTheDocument()
      expect(screen.getAllByText('currency.sourceUnavailable').length).toBeGreaterThan(0)
    })

    it('keeps the page skeleton until card payment links are known', () => {
      mockTransactions = [
        {
          id: 'rent',
          description: 'Rent',
          type: 'expense',
          amount: 200000,
          currency: 'USD',
          date: dayjs().format('YYYY-MM-DD'),
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
      ]
      mockLinkedPaymentIds = null

      const { rerender } = render(<Dashboard />)

      expect(screen.queryByText('summarySupport.outflows.title')).not.toBeInTheDocument()
      expect(screen.queryByText('$2,000.00')).not.toBeInTheDocument()
      expect(screen.queryByText('currency.sourceUnavailable')).not.toBeInTheDocument()

      mockLinkedPaymentIds = new Set()
      rerender(<Dashboard />)

      expect(screen.getByText('summarySupport.outflows.title')).toBeInTheDocument()
      expect(screen.getAllByText('$2,000.00').length).toBeGreaterThanOrEqual(1)
    })

    it('recomputes dashboard cash flow after deferred rates and a preferred-currency switch', () => {
      mockTransactions = [
        {
          id: 'tx-usd-income',
          description: 'USD income',
          type: 'income',
          amount: 10000,
          currency: 'USD',
          date: dayjs().format('YYYY-MM-DD'),
          status: 'posted',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
          category_color: null,
          category_name: null,
          account_name: 'Dollar account',
        },
        {
          id: 'tx-eur-income',
          description: 'EUR income',
          type: 'income',
          amount: 10000,
          currency: 'EUR',
          date: dayjs().format('YYYY-MM-DD'),
          status: 'posted',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
          category_color: null,
          category_name: null,
          account_name: 'Euro account',
        },
      ]

      const { rerender } = render(<Dashboard />)
      expect(screen.getAllByText(/currency\.missingDatedRates: EUR/).length).toBeGreaterThan(0)

      mockManualRates = [makeRate('EUR', 'USD', '2')]
      rerender(<Dashboard />)
      expect(screen.getAllByText('$300.00').length).toBeGreaterThan(0)

      mockMainCurrency = 'EUR'
      mockManualRates = [makeRate('USD', 'EUR', '0.5')]
      rerender(<Dashboard />)
      expect(screen.getAllByText('€150.00').length).toBeGreaterThan(0)
      expect(screen.queryByText('€300.00')).not.toBeInTheDocument()
    })

    it('applies migration-019 cash-flow eligibility to every aggregate', async () => {
      const user = userEvent.setup()
      const today = dayjs().format('YYYY-MM-DD')
      const previousMonth = dayjs().subtract(1, 'month').format('YYYY-MM-DD')
      const transaction = (
        id: string,
        type: string,
        amount: number,
        date = today,
        overrides: Record<string, unknown> = {}
      ) => ({
        id,
        description: id,
        type,
        amount,
        currency: 'USD',
        date,
        status: 'posted',
        reporting_treatment: 'normal',
        transaction_kind: 'standard',
        is_archived: 0,
        category_id: type === 'expense' ? 'cat-food' : null,
        category_color: '#f97316',
        category_name: type === 'expense' ? 'Food' : null,
        account_name: 'Checking',
        ...overrides,
      })

      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      ]
      mockTransactions = [
        transaction('posted-income', 'income', 100_000),
        transaction('cleared-income', 'income', 50_000, today, { status: 'cleared' }),
        transaction('posted-food', 'expense', 20_000),
        transaction('cleared-transport', 'expense', 10_000, today, {
          status: 'cleared',
          category_id: 'cat-transport',
          category_name: 'Transport',
          category_color: '#38bdf8',
        }),
        transaction('previous-income', 'income', 90_000, previousMonth),
        transaction('previous-food', 'expense', 5_000, previousMonth),
        transaction('pending', 'expense', 901_000, today, { status: 'pending' }),
        transaction('reconciliation-bridge', 'expense', 902_000, today, {
          reporting_treatment: 'exclude_from_cashflow',
          transaction_kind: 'reconciliation_bridge',
        }),
        transaction('archived-mirror', 'expense', 903_000, today, {
          transaction_kind: 'archived_transfer_mirror',
        }),
        transaction('archived-standard', 'expense', 904_000, today, { is_archived: 1 }),
        transaction('transfer', 'transfer', 905_000),
        transaction('malformed-status', 'expense', 906_000, today, { status: 'unknown' }),
        transaction('malformed-reporting', 'expense', 907_000, today, {
          reporting_treatment: 'unknown',
        }),
        transaction('malformed-kind', 'expense', 908_000, today, {
          transaction_kind: 'unknown',
        }),
        transaction('malformed-type', 'refund', 909_000),
        transaction('malformed-archive', 'expense', 910_000, today, { is_archived: 'yes' }),
      ]

      render(<Dashboard />)

      expect(screen.getAllByText('$1,500.00').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByText('$300.00').length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText('80%')).toBeInTheDocument()
      expect(screen.getAllByText('+$600.00 vs last month').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByText('+$250.00 vs last month').length).toBeGreaterThanOrEqual(1)

      await user.click(screen.getByRole('button', { name: 'overview.showAllCategories' }))

      const categories = within(
        screen.getByRole('dialog', { name: 'summarySupport.outflows.chart' })
      )
      expect(categories.getAllByRole('listitem')).toHaveLength(2)
      const food = within(categories.getByRole('link', { name: /^Food / }))
      const transport = within(categories.getByRole('link', { name: /^Transport / }))
      expect(food.getByText('$200.00', { exact: true })).toBeInTheDocument()
      expect(transport.getByText('$100.00', { exact: true })).toBeInTheDocument()
    })
  })

  describe('goals', () => {
    it('groups up to three distinct goal sections with a single internal heading and action', () => {
      mockGoals = Array.from({ length: 4 }, (_, index) => ({
        id: `goal-${index}`,
        name: `Goal ${index}`,
        icon: 'target',
        progress: 25,
        current_amount: 10_000,
        target_amount: 40_000,
        currency: 'USD',
      }))
      render(<Dashboard />)
      const card = screen.getByRole('heading', { name: 'goals.title' }).closest('section')!
      expect(card).toContainElement(screen.getByRole('link', { name: 'goals.viewAll' }))
      expect(card.querySelectorAll('.native-panel')).toHaveLength(0)
      expect(card).toHaveTextContent('Goal 0')
      expect(card).toHaveTextContent('Goal 2')
      expect(card).not.toHaveTextContent('Goal 3')
    })

    it('keeps progress in the goal durable native denomination across authority changes', () => {
      mockGoals = [
        {
          id: 'goal-mxn',
          name: 'Emergency fund',
          icon: 'target',
          progress: 25,
          current_amount: 10_000,
          target_amount: 40_000,
          currency: 'MXN',
          mainConversion: {
            complete: true,
            toCurrency: 'USD',
          },
        },
      ]

      const { rerender } = render(<Dashboard />)
      expect(screen.getByText('MX$100.00')).toBeInTheDocument()
      expect(
        screen.getByRole('heading', { name: 'Emergency fund' }).closest('section')
      ).toHaveTextContent('MX$400.00')

      mockMainCurrency = 'EUR'
      rerender(<Dashboard />)

      expect(screen.getByText('MX$100.00')).toBeInTheDocument()
      expect(screen.queryByText('€100.00')).not.toBeInTheDocument()
    })
  })

  describe('spending intelligence', () => {
    it('keeps the compact view tabs keyboard-accessible and removes the budgets action', async () => {
      const user = userEvent.setup()
      render(<Dashboard />)

      const paceTab = screen.getByRole('tab', { name: 'analytics.pace' })
      paceTab.focus()
      await user.keyboard('{ArrowRight}')

      expect(screen.getByRole('tab', { name: 'analytics.trend' })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      expect(window.localStorage.getItem('shikin_dashboard_spending_mode')).toBe('trend')
      expect(document.querySelector('a[href="/budgets"]')).not.toBeInTheDocument()
    })

    it('exposes four spending modes with wraparound arrow, Home, and End keys', async () => {
      const user = userEvent.setup()
      render(<Dashboard />)

      const paceTab = screen.getByRole('tab', { name: 'analytics.pace' })
      const trendTab = screen.getByRole('tab', { name: 'analytics.trend' })
      const categoriesTab = screen.getByRole('tab', { name: 'analytics.categories' })
      const cashFlowTab = screen.getByRole('tab', { name: 'analytics.cashflow' })

      expect(paceTab).toHaveAttribute('aria-controls', 'spending-pace-panel')
      expect(trendTab).toHaveAttribute('aria-controls', 'spending-trend-panel')
      expect(categoriesTab).toHaveAttribute('aria-controls', 'spending-categories-panel')
      expect(cashFlowTab).toHaveAttribute('aria-controls', 'spending-cashflow-panel')

      paceTab.focus()
      await user.keyboard('{End}')
      expect(cashFlowTab).toHaveAttribute('aria-selected', 'true')
      expect(cashFlowTab).toHaveFocus()
      expect(window.localStorage.getItem('shikin_dashboard_spending_mode')).toBe('cashflow')

      await user.keyboard('{ArrowRight}')
      expect(paceTab).toHaveAttribute('aria-selected', 'true')
      expect(paceTab).toHaveFocus()

      await user.keyboard('{ArrowLeft}')
      expect(cashFlowTab).toHaveAttribute('aria-selected', 'true')

      await user.keyboard('{Home}')
      expect(paceTab).toHaveAttribute('aria-selected', 'true')
      expect(window.localStorage.getItem('shikin_dashboard_spending_mode')).toBe('pace')
    })

    it('restores persisted pace, trend, categories, and cashflow modes', () => {
      for (const mode of ['pace', 'trend', 'categories', 'cashflow'] as const) {
        window.localStorage.setItem('shikin_dashboard_spending_mode', mode)
        const { unmount } = render(<Dashboard />)
        expect(screen.getByRole('tab', { name: `analytics.${mode}` })).toHaveAttribute(
          'aria-selected',
          'true'
        )
        unmount()
      }
    })

    it('keeps the detailed cash-flow view in spending intelligence alongside the Home preview', async () => {
      const user = userEvent.setup()
      render(<Dashboard />)

      expect(
        within(screen.getByRole('tabpanel', { name: 'overview.views.summary' })).getByRole(
          'region',
          { name: 'summarySupport.outflows.title' }
        )
      ).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'overview.cashFlow' })).not.toBeInTheDocument()
      await user.click(screen.getByRole('tab', { name: 'analytics.cashflow' }))

      expect(screen.getByRole('heading', { name: 'overview.cashFlow' })).toBeInTheDocument()
      expect(screen.getByRole('table', { name: 'overview.cashFlow' })).toBeInTheDocument()
      expect(document.querySelector('#overview-cashflow-data')?.closest('.native-panel')).toBe(
        document.getElementById('spending-cashflow-panel')?.closest('.native-panel')
      )
    })

    it('shows a deliberate main-currency setup state instead of converted zeroes', () => {
      mockMainCurrency = null
      mockTransactions = [
        {
          id: 'native-only',
          description: 'Native expense',
          type: 'expense',
          amount: 12_345,
          currency: 'MXN',
          date: dayjs().format('YYYY-MM-DD'),
          status: 'posted',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
          category_color: null,
          category_name: null,
          account_name: 'Cash',
        },
      ]

      render(<Dashboard />)

      const panel = document.getElementById('spending-pace-panel')
      expect(panel).not.toBeNull()
      expect(within(panel!).getByRole('alert')).toHaveTextContent('currency.mainRequired')
      expect(within(panel!).queryByRole('table')).not.toBeInTheDocument()
    })

    it('withholds spending charts when the transaction source fails', () => {
      mockTransactionError = 'Transaction read failed'
      mockTransactions = [
        {
          id: 'stale-row',
          description: 'Previously loaded',
          type: 'expense',
          amount: 10_000,
          currency: 'USD',
          date: dayjs().format('YYYY-MM-DD'),
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
      ]

      render(<Dashboard />)

      expect(screen.getByText(/analytics.sourceUnavailable/)).toHaveTextContent(
        'Transaction read failed'
      )
      expect(
        screen.queryByRole('table', { name: 'analytics.paceChartLabel' })
      ).not.toBeInTheDocument()
    })

    it('builds graph modes from transaction data', async () => {
      const user = userEvent.setup()
      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      ]
      mockTransactions = [
        {
          id: 'tx-food-current',
          description: 'Groceries',
          type: 'expense',
          amount: 10000,
          currency: 'USD',
          date: dayjs().format('YYYY-MM-DD'),
          category_id: 'cat-food',
          category_color: '#f97316',
          category_name: 'Food',
          account_name: 'Checking',
        },
        {
          id: 'tx-transport-current',
          description: 'Taxi',
          type: 'expense',
          amount: 2000,
          currency: 'USD',
          date: dayjs().format('YYYY-MM-DD'),
          category_id: 'cat-transport',
          category_color: '#38bdf8',
          category_name: 'Transport',
          account_name: 'Checking',
        },
        {
          id: 'tx-food-previous',
          description: 'Previous groceries',
          type: 'expense',
          amount: 6000,
          currency: 'USD',
          date: dayjs().subtract(1, 'month').format('YYYY-MM-DD'),
          category_id: 'cat-food',
          category_color: '#f97316',
          category_name: 'Food',
          account_name: 'Checking',
        },
      ]

      render(<Dashboard />)

      expect(screen.getAllByText('analytics.spendingAndCashFlow').length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText('analytics.pace')).toBeInTheDocument()
      expect(screen.getByText('analytics.trend')).toBeInTheDocument()
      expect(screen.getByText('analytics.categories')).toBeInTheDocument()
      expect(screen.getByText('analytics.cashflow')).toBeInTheDocument()
      expect(screen.getAllByText('$120.00').length).toBeGreaterThanOrEqual(1)
      expect(screen.getByRole('table', { name: 'analytics.paceChartLabel' })).toBeInTheDocument()

      await user.click(screen.getByText('analytics.categories'))

      expect(
        screen.getByRole('table', { name: 'analytics.categoriesChartLabel' })
      ).toBeInTheDocument()
      expect(screen.getAllByText('Food').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByText('Transport').length).toBeGreaterThanOrEqual(1)

      await user.click(screen.getByText('analytics.trend'))

      expect(screen.getByRole('table', { name: 'analytics.trendChartLabel' })).toBeInTheDocument()
      expect(screen.getAllByText('analytics.income').length).toBeGreaterThan(0)

      await user.click(screen.getByText('analytics.cashflow'))

      const cashFlowTable = screen.getByRole('table', { name: 'overview.cashFlow' })
      expect(cashFlowTable).toBeInTheDocument()
      expect(within(cashFlowTable).getAllByRole('row')).toHaveLength(7)
    })
  })

  describe('net worth current calculation', () => {
    it('recalculates after an in-session account balance refresh', async () => {
      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 195000 },
      ]
      mockNetWorth = 1195000
      mockCalculateCurrent.mockResolvedValue(undefined)

      const { rerender } = render(<Dashboard />)
      expect(await screen.findByText('$11,950.00')).toBeInTheDocument()

      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 205000 },
      ]
      mockNetWorth = 1205000
      rerender(<Dashboard />)

      expect(screen.queryByText('$11,950.00')).not.toBeInTheDocument()
      expect(await screen.findByText('$12,050.00')).toBeInTheDocument()
      expect(mockCalculateCurrent).toHaveBeenCalledTimes(2)
    })

    it('recalculates after an in-session investment refresh', async () => {
      mockInvestments = [{ id: 'inv-1', shares: 1, currentPrice: 100000 }]
      mockNetWorth = 1195000
      mockCalculateCurrent.mockResolvedValue(undefined)

      const { rerender } = render(<Dashboard />)
      expect(await screen.findByText('$11,950.00')).toBeInTheDocument()

      mockInvestments = [{ id: 'inv-1', shares: 2, currentPrice: 100000 }]
      mockNetWorth = 1295000
      rerender(<Dashboard />)

      expect(screen.queryByText('$11,950.00')).not.toBeInTheDocument()
      expect(await screen.findByText('$12,950.00')).toBeInTheDocument()
      expect(mockCalculateCurrent).toHaveBeenCalledTimes(2)
    })

    it('starts each rapid revision and only publishes the latest completion', async () => {
      const pending: Array<{
        resolve: () => void
        promise: Promise<void>
      }> = []
      mockAccounts = [{ id: 'acc-1', balance: 100000 }]
      mockNetWorth = 1195000
      mockCalculateCurrent.mockImplementation(() => {
        let resolve = () => {}
        const promise = new Promise<void>((resolvePromise) => {
          resolve = resolvePromise
        })
        pending.push({ resolve, promise })
        return promise
      })

      const { rerender } = render(<Dashboard />)
      await waitFor(() => expect(mockCalculateCurrent).toHaveBeenCalledTimes(1))

      mockAccounts = [{ id: 'acc-1', balance: 200000 }]
      rerender(<Dashboard />)
      mockAccounts = [{ id: 'acc-1', balance: 300000 }]
      mockNetWorth = 1395000
      rerender(<Dashboard />)

      expect(screen.queryByText('$11,950.00')).not.toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent('currency.totalUnavailable')
      expect(mockCalculateCurrent).toHaveBeenCalledTimes(3)

      await act(async () => pending[0].resolve())
      await act(async () => pending[1].resolve())
      expect(screen.queryByText('$13,950.00')).not.toBeInTheDocument()

      await act(async () => pending[2].resolve())
      expect(await screen.findByText('$13,950.00')).toBeInTheDocument()
      expect(mockCalculateCurrent).toHaveBeenCalledTimes(3)
    })

    it('does not publish a pending calculation error after unmount', async () => {
      let rejectFirst: ((error: Error) => void) | undefined
      mockAccounts = [{ id: 'acc-1', balance: 100000 }]
      mockCalculateCurrent.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject
          })
      )

      const { rerender, unmount } = render(<Dashboard />)
      await waitFor(() => expect(mockCalculateCurrent).toHaveBeenCalledTimes(1))

      mockAccounts = [{ id: 'acc-1', balance: 200000 }]
      rerender(<Dashboard />)
      unmount()
      await act(async () => rejectFirst?.(new Error('Late net worth failure')))

      expect(mockCalculateCurrent).toHaveBeenCalledTimes(2)
    })

    it('withholds stale data while pending, then keeps a $10k unlinked holding in headline and chart current value', async () => {
      let resolveCalculation: (() => void) | undefined
      mockNetWorth = 195000
      mockNetWorthHistory = [
        { date: '2026-01-01', netWorth: 195000, assets: 195000, liabilities: 0 },
        { date: '2026-02-01', netWorth: 1195000, assets: 1195000, liabilities: 0 },
      ]
      mockCalculateCurrent.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveCalculation = resolve
          })
      )

      const { rerender } = render(<Dashboard />)

      const pendingWarning = screen.getByRole('alert')
      expect(pendingWarning).toHaveTextContent('currency.totalUnavailable')
      expect(pendingWarning.parentElement).toHaveTextContent('overview.netWorth')
      await waitFor(() => expect(mockCalculateCurrent).toHaveBeenCalledTimes(1))

      // The complete calculation includes a valid $10,000 holding with no accountId.
      mockNetWorth = 1195000
      rerender(<Dashboard />)
      await act(async () => resolveCalculation?.())

      await waitFor(() => {
        expect(
          within(screen.getByRole('tabpanel', { name: 'overview.views.summary' })).getByText(
            '$11,950.00',
            { selector: 'strong' }
          )
        ).toBeInTheDocument()
      })

      await userEvent.setup().click(screen.getByRole('tab', { name: 'overview.views.history' }))
      expect(
        within(screen.getByRole('tabpanel', { name: 'overview.views.history' })).getAllByText(
          '$11,950.00'
        )
      ).toHaveLength(2)
    })

    it('withholds a stale current amount when calculation fails', async () => {
      mockNetWorth = 500000
      mockCalculateCurrent.mockRejectedValueOnce(new Error('Net worth query failed'))

      render(<Dashboard />)

      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent('Net worth query failed')
      )
      expect(screen.queryByText('$5,000.00')).not.toBeInTheDocument()
    })
  })

  describe('category drill-down and history period', () => {
    it('links named categories to dated transactions without mislinking uncategorized expenses', async () => {
      const user = userEvent.setup()
      const today = dayjs()
      mockAccounts = [
        { id: 'acc-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      ]
      mockTransactions = [
        {
          id: 'tx-food',
          description: 'Groceries',
          type: 'expense',
          amount: 10000,
          currency: 'USD',
          date: today.format('YYYY-MM-DD'),
          status: 'posted',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
          category_id: 'cat-food',
          category_color: '#f97316',
          category_name: 'Food',
          account_name: 'Checking',
        },
        {
          id: 'tx-none',
          description: 'Unknown',
          type: 'expense',
          amount: 4000,
          currency: 'USD',
          date: today.format('YYYY-MM-DD'),
          status: 'posted',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
          category_id: null,
          category_color: null,
          category_name: null,
          account_name: 'Checking',
        },
      ]

      render(<Dashboard />)

      await user.click(screen.getByRole('button', { name: 'overview.showAllCategories' }))

      const categories = within(
        screen.getByRole('dialog', { name: 'summarySupport.outflows.chart' })
      )
      const foodLink = categories.getByRole('link', { name: /^Food / })
      expect(foodLink).toHaveAttribute(
        'href',
        `/transactions?type=expense&category=cat-food&dateFrom=${today.startOf('month').format('YYYY-MM-DD')}&dateTo=${today.format('YYYY-MM-DD')}`
      )
      expect(within(foodLink).getByText('$100.00', { exact: true })).toBeInTheDocument()

      const uncategorized = categories.getByText('analytics.uncategorized', { exact: true })
      const uncategorizedRow = within(uncategorized.closest('li')!)
      expect(uncategorizedRow.getByText('$40.00', { exact: true })).toBeInTheDocument()
      expect(uncategorizedRow.queryByRole('link')).not.toBeInTheDocument()
    })

    it('loads net worth history for the selected period without writing snapshots', async () => {
      const user = userEvent.setup()
      mockNetWorthHistory = [
        { date: '2024-01-01', netWorth: 100000, assets: 100000, liabilities: 0 },
        { date: '2024-06-01', netWorth: 120000, assets: 120000, liabilities: 0 },
      ]

      render(<Dashboard />)

      await waitFor(() => expect(mockCalculateCurrent).toHaveBeenCalled())
      expect(mockLoadHistory).toHaveBeenCalledWith('6m')

      await user.click(screen.getByRole('tab', { name: 'overview.views.history' }))
      await user.click(screen.getByRole('button', { name: 'overview.period.3m' }))
      expect(mockLoadHistory).toHaveBeenCalledWith('3m')
    })

    it('requests this month and all recorded snapshots from Summary without a fake 1m range', async () => {
      const user = userEvent.setup()
      mockNetWorth = 195_000
      mockCalculateCurrent.mockResolvedValue(undefined)
      mockAccounts = [
        { id: 'nu', name: 'Nu', type: 'checking', currency: 'USD', balance: 1 },
        { id: 'bbva', name: 'BBVA', type: 'checking', currency: 'USD', balance: 2 },
      ]
      mockNetWorthHistory = [
        { date: '2026-01-01', netWorth: 60_000, assets: 80_000, liabilities: 20_000 },
        { date: '2026-02-01', netWorth: 73_000, assets: 85_000, liabilities: 12_000 },
      ]

      const { rerender } = render(<Dashboard />)
      expect(await screen.findByText('$1,950.00')).toBeInTheDocument()
      const summary = document.getElementById('overview-summary-panel')!
      expect(document.getElementById('overview-summary-recorded-snapshots')).toHaveTextContent(
        'Jan 1, 2026'
      )
      expect(document.getElementById('overview-summary-recorded-snapshots')).toHaveTextContent(
        '$600.00'
      )

      await user.click(screen.getByRole('button', { name: 'overview.summaryRange.names.month' }))
      expect(mockLoadHistory).toHaveBeenCalledWith('month')
      expect(mockLoadHistory).not.toHaveBeenCalledWith('1m')
      expect(document.getElementById('overview-summary-recorded-snapshots')).toBeNull()
      expect(summary).not.toHaveTextContent('$600.00')
      expect(summary.querySelector('[data-testid="overview-summary-plain"]')).toHaveAttribute(
        'data-reason',
        'history-loading'
      )
      expect(screen.getByText('$1,950.00')).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'overview.summaryRange.names.month' })
      ).toHaveAttribute('aria-pressed', 'true')

      await user.click(screen.getByRole('button', { name: 'overview.summaryRange.names.all' }))
      expect(mockLoadHistory).toHaveBeenCalledWith('all')
      expect(summary).not.toHaveTextContent('$600.00')
      expect(screen.getByText('$1,950.00')).toBeInTheDocument()

      mockNetWorthHistoryRequestedPeriod = 'all'
      mockNetWorthHistoryComplete = true
      mockNetWorthHistoryLoading = false
      mockNetWorthHistory = [
        { date: '2020-05-04', netWorth: 10_000, assets: 10_000, liabilities: 0 },
        { date: '2026-02-01', netWorth: 73_000, assets: 85_000, liabilities: 12_000 },
      ]
      rerender(<Dashboard />)
      expect(document.getElementById('overview-summary-recorded-snapshots')).toHaveTextContent(
        'May 4, 2020'
      )
      expect(document.getElementById('overview-summary-recorded-snapshots')).toHaveTextContent(
        '$100.00'
      )
      expect(document.getElementById('overview-summary-recorded-snapshots')).toHaveTextContent(
        '$730.00'
      )
      expect(screen.getByText('$1,950.00')).toBeInTheDocument()

      await user.click(screen.getByRole('tab', { name: 'overview.views.history' }))
      expect(screen.getByRole('button', { name: 'overview.period.all' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      await user.click(screen.getByRole('tab', { name: 'overview.views.comparison' }))
      expect(screen.getByRole('button', { name: 'overview.period.6m' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getByRole('button', { name: 'overview.period.all' })).toHaveAttribute(
        'aria-pressed',
        'false'
      )
    })

    it('keeps Summary ranges usable when currency, FX, or authority is not settled', async () => {
      const user = userEvent.setup()
      mockMainCurrency = null
      mockNetWorthHistory = [
        { date: '2026-01-01', netWorth: 12_345, assets: 12_345, liabilities: 0 },
        { date: '2026-02-01', netWorth: 67_890, assets: 67_890, liabilities: 0 },
      ]
      const { rerender } = render(<Dashboard />)
      const summary = document.getElementById('overview-summary-panel')!
      expect(summary).toHaveTextContent('currency.mainRequired')
      expect(summary).not.toHaveTextContent('$123.45')
      expect(screen.getByRole('group', { name: 'overview.summaryRange.label' })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'overview.summaryRange.names.all' }))
      expect(mockLoadHistory).toHaveBeenCalledWith('all')
      expect(summary).not.toHaveTextContent('$123.45')

      mockMainCurrency = 'USD'
      mockNetWorthHistoryComplete = false
      mockNetWorthHistoryLoading = false
      mockNetWorthHistoryRequestedPeriod = 'all'
      mockNetWorthHistoryMissingCurrencies = ['EUR']
      rerender(<Dashboard />)
      expect(summary.querySelector('[data-testid="overview-summary-plain"]')).toHaveAttribute(
        'data-reason',
        'history-unavailable'
      )
      expect(summary).toHaveTextContent('currency.missingDatedRates: EUR')
      expect(summary).not.toHaveTextContent('$123.45')
      expect(
        screen.getByRole('button', { name: 'overview.summaryRange.names.all' })
      ).toBeInTheDocument()

      mockNetWorthHistoryMissingCurrencies = []
      mockNetWorthHistoryLoading = true
      mockNetWorthHistoryComplete = true
      mockNetWorthHistoryRequestedPeriod = 'all'
      mockNetWorthHistory = [
        { date: '2026-01-01', netWorth: 12_345, assets: 12_345, liabilities: 0 },
        { date: '2026-02-01', netWorth: 67_890, assets: 67_890, liabilities: 0 },
      ]
      rerender(<Dashboard />)
      expect(summary.querySelector('[data-testid="overview-summary-plain"]')).toHaveAttribute(
        'data-reason',
        'history-loading'
      )
      expect(summary).not.toHaveTextContent('$123.45')
      expect(summary).not.toHaveTextContent('$678.90')
      expect(screen.getByRole('group', { name: 'overview.summaryRange.label' })).toBeInTheDocument()
    })
  })
})
