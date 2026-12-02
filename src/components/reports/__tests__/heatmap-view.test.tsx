import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import dayjs from 'dayjs'
import { HeatmapView } from '../heatmap-view'
import type { HeatmapLedgerRow } from '@/lib/spending-heatmap'
import { useCurrencyStore } from '@/stores/currency-store'

const mockFetchRows = vi.fn()
const mockLoadRates = vi.fn().mockResolvedValue(undefined)

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { currencies?: string; n?: number; count?: number }) =>
      options?.currencies
        ? `${key}: ${options.currencies}`
        : options?.n !== undefined
          ? `${key}: ${options.n}`
          : options?.count !== undefined
            ? `${key}: ${options.count}`
            : key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

vi.mock('react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))

vi.mock('@/lib/database', () => ({
  query: (...args: unknown[]) => mockFetchRows(...args),
}))

function row(overrides: Partial<HeatmapLedgerRow> = {}): HeatmapLedgerRow {
  return {
    id: 'tx-1',
    date: dayjs().format('YYYY-MM-DD'),
    amount: 2500,
    currency: 'USD',
    type: 'expense',
    status: 'posted',
    reporting_treatment: 'normal',
    transaction_kind: 'standard',
    is_archived: 0,
    category_id: 'cat-food',
    category_name: 'Food',
    category_color: '#f97316',
    account_id: 'acc-1',
    description: 'Groceries',
    ...overrides,
  }
}

/** The Reports tab row hosts the range control; the document body stands in for it here. */
const SpendingHeatmap = () => <HeatmapView actionsSlot={document.body} />

describe('Heatmap tab', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useCurrencyStore.setState({
      preferredCurrency: 'USD',
      mainCurrency: 'USD',
      manualRates: [],
      loadRates: mockLoadRates,
    })
    mockFetchRows.mockResolvedValue([row()])
  })

  it('converts eligible spending and drills a day into the ledger query contract', async () => {
    const today = dayjs().format('YYYY-MM-DD')
    mockFetchRows.mockResolvedValue([
      row({ id: 'usd', amount: 2500, date: today }),
      row({
        id: 'pending',
        amount: 90000,
        date: today,
        status: 'pending',
      }),
    ])

    render(<SpendingHeatmap />)

    await waitFor(() => {
      expect(screen.getAllByText('$25.00').length).toBeGreaterThan(0)
    })

    fireEvent.click(screen.getByRole('gridcell', { name: new RegExp(`${today}:`) }))

    expect(screen.getByText('Groceries')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'spendingHeatmap.openDay' })).toHaveAttribute(
      'href',
      `/transactions?type=expense&dateFrom=${today}&dateTo=${today}`
    )
    expect(screen.getByRole('link', { name: /Food/ })).toHaveAttribute(
      'href',
      expect.stringContaining('type=expense&category=cat-food')
    )
  })

  it('reaggregates deferred rates and currency changes without refetching ledger rows', async () => {
    mockFetchRows.mockResolvedValue([row({ currency: 'EUR', amount: 2500 })])

    render(<SpendingHeatmap />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('spendingHeatmap.incompleteTotals: EUR')
    })

    act(() =>
      useCurrencyStore.setState({
        manualRates: [
          {
            id: 'EURUSD22000-01-01',
            fromCurrency: 'EUR',
            toCurrency: 'USD',
            rateDecimal: '2',
            effectiveFrom: '2000-01-01',
            supersedesRateId: null,
            createdAt: '2000-01-01',
            sourceNote: null,
          },
        ],
      })
    )
    await waitFor(() => expect(screen.getAllByText('$50.00').length).toBeGreaterThan(0))

    act(() =>
      useCurrencyStore.setState({ preferredCurrency: 'EUR', mainCurrency: 'EUR', manualRates: [] })
    )
    await waitFor(() => expect(screen.getAllByText('€25.00').length).toBeGreaterThan(0))

    act(() =>
      useCurrencyStore.setState({
        manualRates: [
          {
            id: 'USDEUR02000-01-01',
            fromCurrency: 'USD',
            toCurrency: 'EUR',
            rateDecimal: '0',
            effectiveFrom: '2000-01-01',
            supersedesRateId: null,
            createdAt: '2000-01-01',
            sourceNote: null,
          },
        ],
      })
    )
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('spendingHeatmap.invalidData')
    })
    expect(screen.queryByText('€25.00')).not.toBeInTheDocument()
    expect(mockFetchRows).toHaveBeenCalledTimes(1)
  })

  it('keeps the range control wrapping at 44px and the calendar ahead of its figures', async () => {
    render(<SpendingHeatmap />)

    await waitFor(() => {
      expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
    })

    const range = screen.getByRole('group', { name: 'spendingHeatmap.timeRange' })
    expect(range.className).toMatch(/flex-wrap/)
    expect(screen.getByRole('button', { name: 'spendingHeatmap.ranges.3months' })).toHaveClass(
      'min-h-11'
    )
    const frame = document.querySelector('[data-heatmap-frame]')
    expect(frame?.className).toContain('w-full')
    expect(frame?.getAttribute('style') ?? '').toMatch(/min-width:/)
    expect(frame?.getAttribute('style') ?? '').not.toMatch(/(^|;|\s)width:/)
    expect(
      screen
        .getByRole('grid', { name: 'spendingHeatmap.dailyActivity' })
        .compareDocumentPosition(screen.getByText('spendingHeatmap.totalSpending'))
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('does not stick on loading when the active heatmap range is selected again', async () => {
    render(<SpendingHeatmap />)

    await waitFor(() => {
      expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
    })

    const active = screen.getByRole('button', { name: 'spendingHeatmap.ranges.3months' })
    expect(active).toHaveAttribute('aria-pressed', 'true')
    expect(active).toBeEnabled()
    fireEvent.click(active)

    expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(active).toHaveAttribute('aria-pressed', 'true')
    expect(mockFetchRows).toHaveBeenCalledTimes(1)
  })

  it('does not refetch when a different control maps to the same normalized range', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0))

    try {
      render(<SpendingHeatmap />)

      await waitFor(() => {
        expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
      })
      expect(mockFetchRows).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByRole('button', { name: 'spendingHeatmap.ranges.year' }))
      await waitFor(() => {
        expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
      })
      expect(mockFetchRows).toHaveBeenCalledTimes(2)

      fireEvent.click(screen.getByRole('button', { name: 'spendingHeatmap.ranges.month' }))
      expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'spendingHeatmap.ranges.month' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(mockFetchRows).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('counts active days against the days in range without assuming a currency', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0))

    try {
      mockFetchRows.mockResolvedValue([
        row({ id: 'today', date: '2026-01-15', amount: 2500 }),
        row({ id: 'earlier', date: '2026-01-10', amount: 900000 }),
      ])
      render(<SpendingHeatmap />)
      await screen.findByText('spendingHeatmap.dailyActivity')

      fireEvent.click(screen.getByRole('button', { name: 'spendingHeatmap.ranges.month' }))
      await screen.findByText('spendingHeatmap.dailyActivity')

      const activeDays = screen.getByText('spendingHeatmap.activeDays').closest('.metric-item')
      expect(activeDays).not.toBeNull()
      expect(within(activeDays as HTMLElement).getByText('2')).toBeInTheDocument()
      expect(activeDays).toHaveTextContent('spendingHeatmap.ofDays: 15')
      expect(document.querySelectorAll('.metric-item')).toHaveLength(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reloads when the selected range actually changes', async () => {
    render(<SpendingHeatmap />)

    await waitFor(() => {
      expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: 'spendingHeatmap.ranges.month' }))
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')

    await waitFor(() => {
      expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: 'spendingHeatmap.ranges.month' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(mockFetchRows).toHaveBeenCalledTimes(2)
  })

  it('retries a failed heatmap load without staying on the error state', async () => {
    mockFetchRows.mockRejectedValueOnce(new Error('Heatmap read failed'))
    render(<SpendingHeatmap />)

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Heatmap read failed')
    })

    mockFetchRows.mockResolvedValueOnce([row()])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')

    await waitFor(() => {
      expect(screen.getByText('spendingHeatmap.dailyActivity')).toBeInTheDocument()
    })
    expect(mockFetchRows).toHaveBeenCalledTimes(2)
  })

  it('omits heatmap totals when mixed currencies are missing rates', async () => {
    mockFetchRows.mockResolvedValue([
      row({ id: 'usd', amount: 2500, currency: 'USD' }),
      row({ id: 'eur', amount: 8000, currency: 'EUR' }),
    ])

    render(<SpendingHeatmap />)

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('spendingHeatmap.incompleteTotals: EUR')
    })
    expect(screen.queryByText('$25.00')).not.toBeInTheDocument()
    expect(screen.queryByText('$105.00')).not.toBeInTheDocument()
    expect(screen.queryByRole('gridcell')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /spendingHeatmap.dayList/ })
    ).not.toBeInTheDocument()
  })

  it('keeps a neutral calendar and a touch day list on the same selected day', async () => {
    const today = dayjs().format('YYYY-MM-DD')
    render(<SpendingHeatmap />)

    const cell = await screen.findByRole('gridcell', { name: new RegExp(`${today}:`) })
    expect(cell.className).not.toMatch(/bg-accent/)
    expect(cell.getAttribute('style') ?? '').not.toMatch(/accent/)
    expect(document.body.innerHTML).not.toMatch(/bg-accent/)
    const grid = screen.getByRole('grid', { name: 'spendingHeatmap.dailyActivity' })
    const cells = screen.getAllByRole('gridcell')
    expect(cells.length).toBeGreaterThan(0)
    for (const rowCell of cells) {
      expect(rowCell.className).not.toContain('aspect-square')
      expect(rowCell.className).toContain('h-[clamp(20px,3.2vw,36px)]')
    }
    expect(grid.querySelector('.aspect-square')).toBeNull()

    const dayList = screen.getByText('spendingHeatmap.dayListToggle').closest('details')
    expect(dayList).not.toBeNull()
    expect(dayList).toHaveProperty('open', false)
    expect(dayList).not.toHaveAttribute('open')
    expect(grid.compareDocumentPosition(dayList!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      screen
        .getByRole('button', { name: new RegExp(`spendingHeatmap.dayList ${today}:`) })
        .closest('details')
    ).toBe(dayList)

    fireEvent.click(screen.getByText('spendingHeatmap.dayListToggle'))
    expect(screen.getByRole('list', { name: 'spendingHeatmap.dayList' })).toBeVisible()
    expect(dayList).toHaveProperty('open', true)
    const dayButton = screen.getByRole('button', {
      name: new RegExp(`spendingHeatmap.dayList ${today}:`),
    })
    expect(dayButton).toHaveClass('min-h-11')
    expect(
      screen.getAllByRole('button', { name: /spendingHeatmap\.dayList .+: \$0\.00/ }).length
    ).toBeGreaterThan(0)
    fireEvent.click(dayButton)
    expect(screen.getByText('Groceries')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'spendingHeatmap.openDay' })).toHaveAttribute(
      'href',
      `/transactions?type=expense&dateFrom=${today}&dateTo=${today}`
    )
  })
})

it('requires main authority even for an empty first heatmap read', async () => {
  useCurrencyStore.setState({ mainCurrency: null, manualRates: [], loadRates: mockLoadRates })
  mockFetchRows.mockResolvedValue([])
  render(<SpendingHeatmap />)
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('reportingFx.unconfigured')
  )
  expect(screen.queryByText('$0.00')).not.toBeInTheDocument()
})
