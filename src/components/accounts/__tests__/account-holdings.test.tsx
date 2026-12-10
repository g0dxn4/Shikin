import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AccountHoldings, UnlinkedHoldingsButton } from '../account-holdings'
import { useInvestmentStore, type InvestmentWithPrice } from '@/stores/investment-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { query } from '@/lib/database'
import type { Account } from '@/types/database'

const mocks = vi.hoisted(() => ({
  fetchAllCurrentPrices: vi.fn(),
  savePricesToDB: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  language: 'en',
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${Object.values(options).join('|')}` : key,
    i18n: { language: mocks.language },
  }),
}))
vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/lib/database', () => ({ query: vi.fn(), execute: vi.fn() }))
vi.mock('@/lib/price-service', () => ({
  fetchAllCurrentPrices: mocks.fetchAllCurrentPrices,
  savePricesToDB: mocks.savePricesToDB,
}))
vi.mock('@/components/investments/investment-dialog', () => ({
  InvestmentDialog: ({
    open,
    investment,
    defaultAccountId,
    defaultCurrency,
  }: {
    open: boolean
    investment?: { id: string }
    defaultAccountId?: string
    defaultCurrency?: string
  }) =>
    open ? (
      <div
        data-testid="investment-dialog"
        data-investment={investment?.id ?? 'new'}
        data-account={defaultAccountId ?? ''}
        data-currency={defaultCurrency ?? ''}
      />
    ) : null,
}))

const broker: Account = {
  id: 'acc-broker',
  name: 'Broker',
  type: 'investment',
  currency: 'USD',
  balance: 0,
  valuation_mode: 'cash_plus_holdings',
} as Account

function holding(overrides: Partial<InvestmentWithPrice> & { id: string }): InvestmentWithPrice {
  return {
    account_id: broker.id,
    symbol: overrides.id.toUpperCase(),
    name: `${overrides.id} holding`,
    type: 'stock',
    shares: 2,
    avg_cost_basis: 4_000,
    currency: 'USD',
    notes: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    quantityDecimal: '2',
    quantityPrecision: 'exact_decimal',
    avgCostBasisDecimal: '40',
    costBasisKnown: true,
    currentPrice: 5_000,
    currentPriceDecimal: '50',
    currentPriceCurrency: 'USD',
    priceProvider: 'manual',
    priceInstrumentId: null,
    priceExchange: null,
    marketValue: 10_000,
    valuationTargetCurrency: 'USD',
    convertedMarketValue: 10_000,
    costBasis: 8_000,
    convertedCostBasis: 8_000,
    gainLoss: 2_000,
    gainLossPercent: 25,
    lastPriceDate: '2026-09-21',
    valuationComplete: true,
    valuationReasons: [],
    ...overrides,
  }
}

const fetchHoldings = vi.fn()
const readHoldings = useInvestmentStore.getState().fetch
const removeHolding = vi.fn()

function setHoldings(investments: InvestmentWithPrice[], state: object = {}) {
  useInvestmentStore.setState({
    investments,
    isLoading: false,
    loaded: true,
    fetchError: null,
    refreshFailures: {},
    fetch: fetchHoldings,
    remove: removeHolding,
    ...state,
  })
}

function renderPane(account: Account = broker, props: { archived?: boolean } = {}) {
  const onEditAccount = vi.fn()
  render(
    <AccountHoldings
      account={account}
      archived={props.archived ?? false}
      onEditAccount={onEditAccount}
    />
  )
  return { onEditAccount }
}

describe('AccountHoldings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.language = 'en'
    fetchHoldings.mockReset().mockResolvedValue(undefined)
    removeHolding.mockReset().mockResolvedValue(undefined)
    vi.mocked(query).mockReset()
    setHoldings([])
    useCurrencyStore.setState({ mainCurrency: 'USD', manualRates: [] })
    // Quote ages count from local noon on Monday 2026-09-21 in every time zone.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 8, 21, 12), shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the placeholder, not the empty state, before the first read settles', () => {
    setHoldings([], { loaded: false })
    renderPane()

    expect(screen.getByRole('status')).toHaveTextContent('holdings.loading')
    expect(screen.queryByText('holdings.empty')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'addInvestment' })).not.toBeInTheDocument()

    act(() => useInvestmentStore.setState({ loaded: true }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByText('holdings.empty')).toBeInTheDocument()
  })

  it('keeps listed holdings on screen while a later read runs', () => {
    setHoldings([holding({ id: 'vt' })])
    renderPane()

    act(() => useInvestmentStore.setState({ isLoading: true }))
    expect(screen.getByTestId('holding-row')).toHaveTextContent('VT')
    expect(screen.queryByText('holdings.loading')).not.toBeInTheDocument()
  })

  it.each([
    { language: 'en', nativePrice: '€100.00EUR', oldGain: '+$20.00 USD (+25.00%)' },
    { language: 'es', nativePrice: '100.00EUR', oldGain: '+20.00 USD (+25.00%)' },
  ])(
    'keeps native values but withholds old converted figures during and after a failed currency refresh ($language)',
    async ({ language, nativePrice, oldGain }) => {
      mocks.language = language
      let rejectRead!: (error: Error) => void
      vi.mocked(query).mockReturnValueOnce(
        new Promise<never>((_, reject) => {
          rejectRead = reject
        })
      )
      setHoldings([holding({ id: 'vt', currentPriceCurrency: 'EUR' })], { fetch: readHoldings })
      renderPane()
      const pane = screen.getByRole('region', { name: 'holdings.title' })
      const row = screen.getByTestId('holding-row')
      expect(row.querySelector('[data-holding-gain]')).toHaveTextContent(oldGain)
      expect(pane.querySelector('[data-holdings-total]')).toBeInTheDocument()

      act(() => useCurrencyStore.setState({ mainCurrency: 'MXN' }))
      expect(pane.querySelector('[data-holdings-total]')).not.toBeInTheDocument()
      expect(row.querySelector('[data-holding-gain]')).not.toBeInTheDocument()
      expect(row.querySelector('[data-holding-value]')?.parentElement).toHaveTextContent(
        nativePrice
      )

      await act(async () => rejectRead(new Error('read failed')))
      expect(screen.getByText('read failed')).toBeInTheDocument()
      expect(pane.querySelector('[data-holdings-total]')).not.toBeInTheDocument()
      expect(row.querySelector('[data-holding-gain]')).not.toBeInTheDocument()
      expect(row.querySelector('[data-holding-value]')?.parentElement).toHaveTextContent(
        nativePrice
      )
    }
  )

  it('appears for other account types only once they hold something', () => {
    const checking = { ...broker, id: 'acc-check', type: 'checking' } as Account
    setHoldings([])
    const { unmount } = render(
      <AccountHoldings account={checking} archived={false} onEditAccount={vi.fn()} />
    )
    expect(screen.queryByRole('region')).not.toBeInTheDocument()
    unmount()

    setHoldings([holding({ id: 'vt', account_id: checking.id })])
    render(<AccountHoldings account={checking} archived={false} onEditAccount={vi.fn()} />)
    expect(screen.getByRole('region', { name: 'holdings.title' })).toBeInTheDocument()
  })

  it('totals mixed currencies only in the main currency and lists each native amount', () => {
    setHoldings([
      holding({ id: 'vt', marketValue: 10_000, convertedMarketValue: 10_000 }),
      holding({
        id: 'naftrac',
        currency: 'MXN',
        currentPriceCurrency: 'MXN',
        marketValue: 200_000,
        convertedMarketValue: 11_000,
        convertedCostBasis: 12_000,
        gainLoss: -1_000,
        gainLossPercent: -8.33,
      }),
    ])
    renderPane()

    const pane = screen.getByRole('region', { name: 'holdings.title' })
    expect(pane.querySelector('[data-holdings-total]')).toHaveTextContent('$210.00')
    expect(
      within(screen.getByTestId('holdings-by-currency'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual(['$100.00USD', 'MX$2,000.00MXN'])
    // The larger converted value comes first.
    expect(screen.getAllByTestId('holding-row')[0]).toHaveTextContent('NAFTRAC')
  })

  it('shows "—" with a reason instead of a partial total when a holding is not converted', () => {
    setHoldings([
      holding({ id: 'vt' }),
      holding({
        id: 'cetes',
        currency: 'MXN',
        currentPriceCurrency: 'MXN',
        marketValue: 200_000,
        convertedMarketValue: null,
        convertedCostBasis: null,
        gainLoss: null,
        gainLossPercent: null,
        valuationComplete: false,
        valuationReasons: ['missing_fx:MXN:USD'],
      }),
    ])
    renderPane()

    const pane = screen.getByRole('region', { name: 'holdings.title' })
    expect(pane.querySelector('[data-holdings-total]')).not.toBeInTheDocument()
    expect(pane).toHaveTextContent('currencyWarning.totalsUnavailable:USD')
    expect(pane).not.toHaveTextContent('$0.00')
    const cetes = screen.getAllByTestId('holding-row')[1]
    expect(within(cetes).getByText('holdings.unconverted:USD').parentElement).toHaveAttribute(
      'title',
      'missing_fx:MXN:USD'
    )
  })

  it('shows gains in green with a plus sign and losses in plain text with a minus sign', () => {
    setHoldings([
      holding({ id: 'up', marketValue: 10_000, costBasis: 8_000 }),
      holding({
        id: 'down',
        marketValue: 9_000,
        convertedMarketValue: 9_000,
        costBasis: 10_500,
      }),
    ])
    renderPane()

    const [up, down] = screen.getAllByTestId('holding-row')
    const upGain = up.querySelector('[data-holding-gain]')
    const downGain = down.querySelector('[data-holding-gain]')
    expect(upGain).toHaveTextContent('+$20.00 (+25.00%)')
    expect(upGain).toHaveClass('text-income')
    expect(downGain).toHaveTextContent('-$15.00 (-14.29%)')
    expect(downGain).not.toHaveClass('text-income', 'text-destructive')
  })

  it('formats percentages and amounts in Spanish without repeating the currency', () => {
    mocks.language = 'es'
    setHoldings([holding({ id: 'vt', marketValue: 10_000, costBasis: 8_000 })])
    renderPane()

    const pane = screen.getByRole('region', { name: 'holdings.title' })
    expect(pane.querySelector('[data-holdings-total]')?.parentElement).toHaveTextContent(
      /^100\.00USD$/
    )
    expect(pane.querySelector('[data-holdings-gain]')).toHaveTextContent('+20.00 USD(+25.00%)')
    const row = screen.getByTestId('holding-row')
    expect(row.querySelector('[data-holding-value]')?.parentElement).toHaveTextContent(
      /^100\.00USD$/
    )
    expect(row.querySelector('[data-holding-gain]')).toHaveTextContent('+20.00 USD (+25.00%)')
  })

  it('reads the Spanish allocation table with each amount’s currency once', () => {
    mocks.language = 'es'
    setHoldings([
      holding({ id: 'stock', type: 'stock', marketValue: 10_000, convertedMarketValue: 10_000 }),
      holding({ id: 'etf', type: 'etf', marketValue: 250_000, convertedMarketValue: 250_000 }),
    ])
    renderPane()

    const table = screen.getByTestId('allocation-panel').querySelector('table') as HTMLElement
    expect(
      within(table)
        .getAllByRole('row')
        .map((row) => row.querySelector('td')?.textContent)
    ).toEqual(['100.00\u00a0USD', '2,500.00\u00a0USD'])
    expect(table).not.toHaveTextContent(/USD\s+USD/)
  })

  it('shows a row gain in the quote currency when the cost shares it', () => {
    setHoldings([
      holding({
        id: 'naftrac',
        currency: 'MXN',
        currentPriceCurrency: 'MXN',
        marketValue: 2_920_000,
        costBasis: 2_600_000,
        convertedMarketValue: 160_600,
        gainLoss: 17_600,
        gainLossPercent: 12.31,
      }),
    ])
    renderPane()

    const gain = screen.getByTestId('holding-row').querySelector('[data-holding-gain]')
    expect(gain).toHaveAttribute('data-gain-currency', 'MXN')
    expect(gain).toHaveTextContent('+MX$3,200.00 (+12.31%)')
    expect(gain).not.toHaveAttribute('title')
  })

  it('explains a row gain kept in the main currency when cost and price currencies differ', () => {
    setHoldings([
      holding({
        id: 'naftrac',
        currency: 'USD',
        currentPriceCurrency: 'MXN',
        marketValue: 2_920_000,
        costBasis: 14_000,
        convertedMarketValue: 160_600,
        gainLoss: 2_060,
        gainLossPercent: 14.71,
      }),
    ])
    renderPane()

    const gain = screen.getByTestId('holding-row').querySelector('[data-holding-gain]')
    expect(gain).toHaveAttribute('data-gain-currency', 'USD')
    expect(gain).toHaveTextContent('+$20.60 USD (+14.71%)')
    expect(gain).toHaveAttribute('title', 'holdings.gainInMain:USD|USD|MXN')
    expect(within(gain as HTMLElement).getByText(/holdings\.gainInMain/)).toHaveClass('sr-only')
  })

  it('flags old quotes, missing prices and failed refreshes in visible text', () => {
    setHoldings(
      [
        holding({ id: 'old', lastPriceDate: '2026-09-01' }),
        holding({
          id: 'none',
          currentPriceDecimal: null,
          currentPriceCurrency: null,
          marketValue: null,
          convertedMarketValue: null,
          lastPriceDate: null,
        }),
        holding({ id: 'failed' }),
      ],
      { refreshFailures: { failed: 'Provider rejected the symbol' } }
    )
    renderPane()

    const rows = screen.getAllByTestId('holding-row')
    const byId = (symbol: string) => rows.find((row) => row.textContent?.includes(symbol))!
    expect(byId('OLD')).toHaveTextContent('holdings.stale')
    expect(byId('OLD').querySelector('time')).toHaveAttribute('dateTime', '2026-09-01')
    expect(byId('OLD')).toHaveTextContent('Sep 1, 2026')
    expect(byId('NONE')).toHaveTextContent('holdings.noPrice')
    expect(
      within(byId('FAILED')).getByText('holdings.refreshFailed').parentElement
    ).toHaveAttribute('title', 'Provider rejected the symbol')
  })

  it('states how the balance relates to the holdings and routes an unresolved one to the account', async () => {
    const user = userEvent.setup()
    setHoldings([holding({ id: 'vt' })])
    const { onEditAccount } = renderPane({ ...broker, valuation_mode: 'unresolved' } as Account)

    await user.click(screen.getByRole('button', { name: 'ownership.editAccount' }))
    expect(onEditAccount).toHaveBeenCalledTimes(1)
    expect(screen.getByText('ownership.unresolved')).toBeInTheDocument()
  })

  it('leaves archived accounts read-only for adding and refreshing', () => {
    setHoldings([holding({ id: 'vt', priceProvider: 'finnhub', priceInstrumentId: 'VT' })])
    renderPane(broker, { archived: true })

    expect(screen.getByText('ownership.archived')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'addInvestment' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'summary.refresh' })).not.toBeInTheDocument()
  })

  it('adds into this account and its currency', async () => {
    const user = userEvent.setup()
    setHoldings([holding({ id: 'vt' })])
    renderPane({ ...broker, currency: 'MXN' } as Account)

    await user.click(screen.getByRole('button', { name: 'addInvestment' }))
    const dialog = screen.getByTestId('investment-dialog')
    expect(dialog).toHaveAttribute('data-investment', 'new')
    expect(dialog).toHaveAttribute('data-account', 'acc-broker')
    expect(dialog).toHaveAttribute('data-currency', 'MXN')
  })

  it('refreshes only this account’s provider-backed holdings and keeps other failures', async () => {
    const user = userEvent.setup()
    setHoldings(
      [
        holding({ id: 'live', priceProvider: 'finnhub', priceInstrumentId: 'LIVE' }),
        holding({ id: 'manual' }),
      ],
      { refreshFailures: { live: 'old failure', elsewhere: 'other account' } }
    )
    mocks.fetchAllCurrentPrices.mockResolvedValue({
      quotes: new Map([['live', { instrumentKey: 'k' }]]),
      failures: [],
    })
    renderPane()

    await user.click(screen.getByRole('button', { name: 'summary.refresh' }))

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('toast.pricesUpdated'))
    const [asked, selections] = mocks.fetchAllCurrentPrices.mock.calls[0]
    expect(asked.map((entry: InvestmentWithPrice) => entry.id)).toEqual(['live'])
    expect(selections.get('live')).toEqual({
      provider: 'finnhub',
      instrumentId: 'LIVE',
      exchange: '',
      quoteCurrency: 'USD',
    })
    expect(mocks.savePricesToDB).toHaveBeenCalledTimes(1)
    expect(fetchHoldings).toHaveBeenCalledTimes(1)
    expect(useInvestmentStore.getState().refreshFailures).toEqual({ elsewhere: 'other account' })
  })

  it('deletes after confirmation and moves focus to the section heading', async () => {
    const user = userEvent.setup()
    setHoldings([holding({ id: 'vt' })])
    removeHolding.mockImplementation(async () => setHoldings([]))
    renderPane()

    await user.click(screen.getByRole('button', { name: 'holdings.more — VT' }))
    await user.click(screen.getByRole('button', { name: 'holdings.delete' }))
    const confirm = screen.getByRole('dialog', { name: 'deleteInvestment' })
    expect(confirm).toHaveTextContent('deleteConfirm:VT')
    await user.click(within(confirm).getByRole('button', { name: 'actions.delete' }))

    expect(removeHolding).toHaveBeenCalledWith('vt')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'holdings.title' })).toHaveFocus()
    )
  })

  it('pages long holding lists 24 at a time', async () => {
    const user = userEvent.setup()
    setHoldings(Array.from({ length: 30 }, (_, index) => holding({ id: `h${index}` })))
    renderPane()

    expect(screen.getAllByTestId('holding-row')).toHaveLength(24)
    await user.click(screen.getByRole('button', { name: 'pagination.showMore:6' }))
    expect(screen.getAllByTestId('holding-row')).toHaveLength(30)
  })

  it('offers a retry when the first read fails', async () => {
    const user = userEvent.setup()
    setHoldings([], { fetchError: 'database locked' })
    renderPane()

    expect(screen.getByRole('alert')).toHaveTextContent('database locked')
    await user.click(screen.getByRole('button', { name: 'holdings.retry' }))
    expect(fetchHoldings).toHaveBeenCalledTimes(1)
  })
})

describe('UnlinkedHoldingsButton', () => {
  beforeEach(() => {
    useCurrencyStore.setState({ mainCurrency: 'USD', manualRates: [] })
  })

  it('stays hidden while every holding belongs to a known account', () => {
    setHoldings([holding({ id: 'vt' })])
    render(<UnlinkedHoldingsButton accountIds={new Set([broker.id])} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
