import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import dayjs from 'dayjs'
import type { UpcomingScheduleState } from '@/hooks/use-upcoming-schedule'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import type * as DatedReportingRead from '@/lib/dated-reporting-read'
import { Dashboard } from '../dashboard'

// Home with the real split reads: only the stores and the database around it are replaced.

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))
vi.mock('react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))

const NOTHING: never[] = []
const noop = vi.fn().mockResolvedValue(undefined)
const never = () => new Promise<void>(() => {})
const NO_RATES: never[] = []
const NO_UPCOMING = { items: NOTHING, unresolved: false }
const today = dayjs().format('YYYY-MM-DD')
const state = vi.hoisted(() => ({ splits: [] as unknown[] }))
const mockQuery = vi.hoisted(() => vi.fn())
const mockReadRepayments = vi.hoisted(() => vi.fn())

vi.mock('@/lib/database', () => ({ query: (...args: unknown[]) => mockQuery(...args) }))
vi.mock('@/lib/dated-reporting-read', async (importOriginal) => ({
  ...(await importOriginal<typeof DatedReportingRead>()),
  readReportingRepayments: (...args: unknown[]) => mockReadRepayments(...args),
}))
vi.mock('@/stores/ui-store', () => ({ useUIStore: () => ({ openTransactionDialog: noop }) }))
vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: NOTHING,
    isLoading: false,
    fetchError: null,
    error: null,
    fetch: noop,
  }),
}))
vi.mock('@/stores/investment-store', () => ({
  useInvestmentStore: () => ({ investments: NOTHING }),
}))
const transactions = [
  {
    id: 'tx-1',
    description: 'Weekly shop',
    type: 'expense',
    amount: 10_000,
    currency: 'USD',
    date: today,
    status: 'posted',
    is_archived: 0,
    category_id: null,
    category_color: null,
    category_name: null,
    account_name: 'Checking',
  },
]
vi.mock('@/stores/transaction-store', () => ({
  useTransactionStore: () => ({
    transactions,
    isLoading: false,
    fetchError: null,
    error: null,
    fetch: noop,
  }),
}))
vi.mock('@/hooks/use-upcoming-schedule', () => ({
  useUpcomingSchedule: (): UpcomingScheduleState => ({
    data: NO_UPCOMING,
    loading: false,
    refreshing: false,
    error: null,
    retry: noop,
  }),
}))
vi.mock('@/stores/goal-store', () => ({
  useGoalStore: () => ({ goals: NOTHING, fetchError: null, fetch: noop }),
}))
vi.mock('@/stores/currency-store', () => ({
  useCurrencyStore: (selector?: (value: Record<string, unknown>) => unknown) => {
    const value = {
      mainCurrency: 'USD',
      preferredCurrency: 'USD',
      manualRates: NO_RATES,
      error: null,
      loadRates: noop,
    }
    return selector ? selector(value) : value
  },
}))
vi.mock('@/stores/net-worth-store', () => ({
  useNetWorthStore: () => ({
    history: NOTHING,
    historyComplete: true,
    historyAuthorityKey: 'USD|',
    historyCurrency: 'USD',
    historyRequestedPeriod: '6m',
    historyLoading: false,
    historyError: null,
    historyMissingCurrencies: NOTHING,
    isLoading: false,
    loadHistory: noop,
    calculateCurrent: never,
    totalsComplete: true,
    netWorth: 0,
    preferredCurrency: 'USD',
    currentAuthorityKey: null,
    totalAssets: 0,
    totalLiabilities: 0,
    totalInvestments: 0,
    assetBreakdown: NOTHING,
    liabilityBreakdown: NOTHING,
    missingCurrencies: NOTHING,
    unresolvedAccountIds: NOTHING,
    incompleteHoldingIds: NOTHING,
  }),
}))
vi.mock('@/components/ui/safe-chart', () => ({
  SafeChart: (props: { children: React.ReactNode }) => <div>{props.children}</div>,
}))
vi.mock('recharts', () => {
  const Empty = () => null
  return {
    LineChart: Empty,
    Line: Empty,
    BarChart: Empty,
    Bar: Empty,
    ComposedChart: Empty,
    XAxis: Empty,
    YAxis: Empty,
    Tooltip: Empty,
    CartesianGrid: Empty,
    Legend: Empty,
    ResponsiveContainer: Empty,
    PieChart: Empty,
    Pie: Empty,
    Cell: Empty,
    AreaChart: Empty,
    Area: Empty,
  }
})

const split = (id: string, categoryId: string, name: string, amount: number) => ({
  id,
  transaction_id: 'tx-1',
  category_id: categoryId,
  amount,
  category_name: name,
  category_color: '#336699',
  date: today,
})

describe('Home after a transaction is split without leaving it', () => {
  beforeEach(() => {
    state.splits = []
    mockQuery.mockReset()
    mockQuery.mockImplementation(async () => state.splits)
    mockReadRepayments.mockReset()
    mockReadRepayments.mockResolvedValue({ linkedIds: new Set(), ambiguousIds: new Set() })
  })

  it('reads the new splits again so Outflows shows the new breakdown, not the old one', async () => {
    render(<Dashboard />)
    const outflows = () => screen.getByRole('region', { name: 'summarySupport.outflows.title' })
    await waitFor(() => expect(outflows()).toHaveTextContent('analytics.uncategorized'))
    expect(within(outflows()).queryByText('Food')).not.toBeInTheDocument()

    state.splits = [split('s1', 'food', 'Food', 6_000), split('s2', 'rent', 'Rent', 4_000)]
    act(() => {
      window.dispatchEvent(new CustomEvent(TRANSACTION_PAGE_INVALIDATION_EVENT))
    })

    expect(await within(outflows()).findByText('Food')).toBeInTheDocument()
    expect(within(outflows()).getByText('Rent')).toBeInTheDocument()
    expect(outflows()).not.toHaveTextContent('analytics.uncategorized')
  })
})
