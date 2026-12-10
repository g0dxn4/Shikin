import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { instrumentIdentityKey } from '@shikin/finance-core/valuation'
import type { DatedExchangeRate } from '@shikin/finance-core/fx'
import type * as PriceService from '@/lib/price-service'
import type { InvestmentValuationRow } from '@/lib/valuation-read'

const dbMocks = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }))
vi.mock('@/lib/database', () => ({
  ...dbMocks,
  withTransaction: async (run: (tx: typeof dbMocks) => Promise<unknown>) => run(dbMocks),
}))
vi.mock('@/lib/ulid', () => ({ generateId: vi.fn(() => 'inv-test-id') }))
vi.mock('@/lib/price-service', async (importOriginal) => {
  const original = await importOriginal<typeof PriceService>()
  return { ...original, fetchVerifiedPrice: vi.fn() }
})
vi.mock('@/lib/storage', () => ({
  load: vi.fn(async () => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() })),
}))

import { execute, query } from '@/lib/database'
import { useCurrencyStore } from '../currency-store'
import { fetchVerifiedPrice } from '@/lib/price-service'
import { useInvestmentStore } from '../investment-store'

const mockQuery = vi.mocked(query)
const mockExecute = vi.mocked(execute)
const mockFetchPrice = vi.mocked(fetchVerifiedPrice)
const identity = {
  assetType: 'stock' as const,
  provider: 'manual' as const,
  instrumentId: 'AAPL',
  exchange: 'XNAS',
  quoteCurrency: 'USD',
}
const key = instrumentIdentityKey(identity)

function row(overrides: Record<string, unknown> = {}): InvestmentValuationRow {
  return {
    id: 'inv-1',
    account_id: null,
    symbol: 'AAPL',
    name: 'Apple',
    type: 'stock',
    shares: 0.1,
    quantity_decimal: '0.123456789012345678',
    avg_cost_basis: 0,
    avg_cost_basis_decimal: '0',
    cost_basis_known: 1,
    instrument_key: key,
    currency: 'USD',
    notes: null,
    created_at: '2024-01-01',
    updated_at: '2024-01-01',
    price_instrument_key: key,
    price_asset_type: 'stock',
    price_provider: 'manual',
    price_instrument_id: 'AAPL',
    price_exchange: 'XNAS',
    price_quote_currency: 'USD',
    unit_price_decimal: '0.123456789012345678',
    quote_date: '2026-04-18',
    ...overrides,
  }
}

describe('precise investment store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useInvestmentStore.setState({
      investments: [],
      isLoading: false,
      loaded: false,
      fetchError: null,
      error: null,
      refreshFailures: {},
    })
    useCurrencyStore.setState({
      mainCurrency: 'USD',
      preferredCurrency: 'USD',
      manualRates: [],
      loadRates: vi.fn(async () => {}),
    })
  })

  it('uses exact quantity and authoritative identity-keyed quote', async () => {
    mockQuery.mockResolvedValueOnce([row()])
    await useInvestmentStore.getState().fetch()
    expect(useInvestmentStore.getState().investments[0]).toMatchObject({
      quantityDecimal: '0.123456789012345678',
      marketValue: 2,
      currentPriceDecimal: '0.123456789012345678',
      gainLoss: 2,
    })
  })

  it('is not loaded until a read settles, then stays loaded even when a later read fails', async () => {
    expect(useInvestmentStore.getState().loaded).toBe(false)
    let finish!: (rows: InvestmentValuationRow[]) => void
    mockQuery.mockReturnValueOnce(
      new Promise<InvestmentValuationRow[]>((resolve) => {
        finish = resolve
      }) as never
    )

    const read = useInvestmentStore.getState().fetch()
    expect(useInvestmentStore.getState()).toMatchObject({ isLoading: true, loaded: false })
    finish([])
    await read
    expect(useInvestmentStore.getState()).toMatchObject({ isLoading: false, loaded: true })

    mockQuery.mockRejectedValueOnce(new Error('holdings unavailable'))
    await expect(useInvestmentStore.getState().fetch()).rejects.toThrow('holdings unavailable')
    expect(useInvestmentStore.getState()).toMatchObject({ isLoading: false, loaded: true })
  })

  it('normalizes a tiny legacy quantity while disclosing legacy number precision', async () => {
    mockQuery.mockResolvedValueOnce([
      row({ shares: 1e-7, quantity_decimal: null, unit_price_decimal: '10000000' }),
    ])

    await useInvestmentStore.getState().fetch()

    expect(useInvestmentStore.getState().investments[0]).toMatchObject({
      quantityDecimal: '0.0000001',
      quantityPrecision: 'legacy_number',
      marketValue: 100,
    })
  })

  it('uses converted cost basis for the same cross-currency ROI fixture as the CLI', async () => {
    useCurrencyStore.setState({
      manualRates: [
        {
          id: 'mxn-usd',
          fromCurrency: 'MXN',
          toCurrency: 'USD',
          rateDecimal: '0.05',
          effectiveFrom: '2000-01-01',
          supersedesRateId: null,
          createdAt: '2000-01-01T00:00:00Z',
          sourceNote: null,
        },
      ],
    })
    mockQuery.mockResolvedValueOnce([
      row({
        shares: 1,
        quantity_decimal: '1',
        avg_cost_basis: 10000,
        avg_cost_basis_decimal: '100',
        currency: 'MXN',
        unit_price_decimal: '10',
      }),
    ])

    await useInvestmentStore.getState().fetch()

    expect(useInvestmentStore.getState().investments[0]).toMatchObject({
      marketValue: 1000,
      convertedCostBasis: 500,
      gainLoss: 500,
      gainLossPercent: 100,
    })
  })

  it('keeps native holding value but clears old target values when main is unset', async () => {
    useCurrencyStore.setState({ mainCurrency: null, preferredCurrency: 'USD', manualRates: [] })
    mockQuery.mockResolvedValueOnce([row()])

    await useInvestmentStore.getState().fetch()

    expect(useInvestmentStore.getState().investments[0]).toMatchObject({
      marketValue: 2,
      convertedMarketValue: null,
      valuationComplete: false,
      valuationReasons: expect.arrayContaining(['main_currency_unconfigured']),
    })
  })

  it('does not trust legacy symbol-only price fields', async () => {
    mockQuery.mockResolvedValueOnce([
      row({
        instrument_key: null,
        price_instrument_key: null,
        unit_price_decimal: null,
        latest_price: 999999,
      }),
    ])
    await useInvestmentStore.getState().fetch()
    expect(useInvestmentStore.getState().investments[0]).toMatchObject({
      marketValue: null,
      valuationComplete: false,
    })
  })

  it('suppresses gains for unknown basis but distinguishes known zero', async () => {
    mockQuery.mockResolvedValueOnce([row({ cost_basis_known: 0, avg_cost_basis_decimal: null })])
    await useInvestmentStore.getState().fetch()
    expect(useInvestmentStore.getState().investments[0]).toMatchObject({
      costBasisKnown: false,
      gainLoss: null,
    })
  })

  it('writes exact decimal fields and a verified manual zero quote', async () => {
    mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 1 })
    mockQuery.mockResolvedValue([])
    await useInvestmentStore.getState().add({
      symbol: 'MAN',
      name: 'Manual',
      type: 'other',
      quantityDecimal: '0.00000001',
      avgCostDecimal: '0',
      costBasisKnown: true,
      currency: 'USD',
      priceProvider: 'manual',
      instrumentId: 'manual-asset',
      quoteCurrency: 'USD',
      manualPriceDecimal: '0',
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO investments'),
      expect.arrayContaining(['0.00000001', '0', 1])
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO instrument_prices'),
      expect.arrayContaining(['0'])
    )
  })

  describe.each([
    { zone: 'America/Mexico_City', now: '2024-01-06T05:30:00.000Z', quoteDate: '2024-01-05' },
    { zone: 'UTC', now: '2024-01-05T23:30:00.000Z', quoteDate: '2024-01-05' },
    { zone: 'Pacific/Tongatapu', now: '2024-01-05T11:30:00.000Z', quoteDate: '2024-01-06' },
    { zone: 'Pacific/Kiritimati', now: '2024-01-05T11:30:00.000Z', quoteDate: '2024-01-06' },
  ])('manual quote date in $zone at $now', ({ zone, now, quoteDate }) => {
    const manualForm = {
      symbol: 'MAN',
      name: 'Manual',
      type: 'other' as const,
      quantityDecimal: '1',
      avgCostDecimal: '0',
      costBasisKnown: true,
      currency: 'USD',
      priceProvider: 'manual' as const,
      instrumentId: 'manual-asset',
      quoteCurrency: 'USD',
      manualPriceDecimal: '5',
    }

    function persistedQuoteDate(): unknown {
      const call = mockExecute.mock.calls.find(([sql]) =>
        sql.includes('INSERT INTO instrument_prices')
      )
      const params = call?.[1] ?? []
      return params[params.length - 1]
    }

    function useZoneAt() {
      vi.stubEnv('TZ', zone)
      vi.setSystemTime(new Date(now))
      mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 1 })
      mockQuery.mockResolvedValue([])
    }

    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    })

    it('stores the local day for a new manual quote and an ISO timestamp for the holding', async () => {
      useZoneAt()

      await useInvestmentStore.getState().add(manualForm)

      expect(persistedQuoteDate()).toBe(quoteDate)
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO investments'),
        expect.arrayContaining([now, now])
      )
    })

    it('stores the local day for an edited manual quote', async () => {
      useZoneAt()
      useInvestmentStore.setState({ investments: [row()] as never })

      await useInvestmentStore.getState().update('inv-1', manualForm, 'replace')

      expect(persistedQuoteDate()).toBe(quoteDate)
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE investments SET'),
        expect.arrayContaining([now])
      )
    })
  })

  it('does not mutate or discard the accepted identity when provider refresh fails', async () => {
    useInvestmentStore.setState({
      investments: [
        {
          ...row(),
          quantityDecimal: '0.123456789012345678',
          quantityPrecision: 'exact_decimal',
          avgCostBasisDecimal: '0',
          costBasisKnown: true,
          currentPrice: 12,
          currentPriceDecimal: '0.123456789012345678',
          currentPriceCurrency: 'USD',
          priceProvider: 'manual',
          priceInstrumentId: 'AAPL',
          priceExchange: 'XNAS',
          marketValue: 2,
          convertedMarketValue: 2,
          costBasis: 0,
          convertedCostBasis: 0,
          gainLoss: 2,
          gainLossPercent: null,
          lastPriceDate: '2026-04-18',
          valuationComplete: true,
          valuationReasons: [],
        },
      ] as never,
    })
    mockFetchPrice.mockRejectedValue(new Error('provider unavailable'))
    await expect(
      useInvestmentStore.getState().update(
        'inv-1',
        {
          symbol: 'AAPL',
          name: 'Apple',
          type: 'stock',
          quantityDecimal: '1',
          costBasisKnown: false,
          currency: 'USD',
          priceProvider: 'finnhub',
          instrumentId: 'AAPL',
          exchange: 'US',
          quoteCurrency: 'USD',
        },
        'replace'
      )
    ).rejects.toThrow('provider unavailable')
    expect(mockExecute).not.toHaveBeenCalled()
    expect(useInvestmentStore.getState().investments[0]?.instrument_key).toBe(key)
  })

  it('persists empty or whitespace notes as NULL, omits to preserve, and leaves identity/money unchanged', async () => {
    const holding = {
      ...row({ id: 'inv-1', account_id: 'acct-1', notes: 'keep notes' }),
      quantityDecimal: '0.123456789012345678',
      quantityPrecision: 'exact_decimal',
      avgCostBasisDecimal: '0',
      costBasisKnown: true,
      currentPrice: 12,
      currentPriceDecimal: '0.123456789012345678',
      currentPriceCurrency: 'USD',
      priceProvider: 'manual',
      priceInstrumentId: 'AAPL',
      priceExchange: 'XNAS',
      marketValue: 2,
      convertedMarketValue: 2,
      costBasis: 0,
      convertedCostBasis: 0,
      gainLoss: 2,
      gainLossPercent: null,
      lastPriceDate: '2026-04-18',
      valuationComplete: true,
      valuationReasons: [],
    }
    const seed = () => useInvestmentStore.setState({ investments: [holding] as never })
    seed()
    mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 1 })
    mockQuery.mockResolvedValue([])

    const base = {
      symbol: 'AAPL',
      name: 'Apple',
      type: 'stock' as const,
      shares: 0.1,
      quantityDecimal: '0.123456789012345678',
      avgCostDecimal: '0',
      costBasisKnown: true,
      currency: 'USD' as const,
      accountId: 'acct-1',
    }

    expect(useInvestmentStore.getState().getById('inv-1')?.id).toBe('inv-1')
    await useInvestmentStore.getState().update('inv-1', { ...base, notes: '   ' }, 'keep')
    const whitespaceCall = mockExecute.mock.calls.find((call) =>
      String(call[0]).includes('UPDATE investments')
    )
    expect(whitespaceCall?.[1]).toEqual([
      'acct-1',
      'AAPL',
      'Apple',
      'stock',
      0.1,
      '0.123456789012345678',
      0,
      '0',
      1,
      key,
      'USD',
      null,
      expect.any(String),
      'inv-1',
    ])

    mockExecute.mockClear()
    seed()
    await useInvestmentStore.getState().update('inv-1', base, 'keep')
    const omittedCall = mockExecute.mock.calls.find((call) =>
      String(call[0]).includes('UPDATE investments')
    )
    expect(omittedCall?.[1]?.[11]).toBe('keep notes')
    expect(omittedCall?.[1]?.slice(0, 11)).toEqual([
      'acct-1',
      'AAPL',
      'Apple',
      'stock',
      0.1,
      '0.123456789012345678',
      0,
      '0',
      1,
      key,
      'USD',
    ])

    mockExecute.mockClear()
    await useInvestmentStore.getState().add({
      symbol: 'MSFT',
      name: 'Microsoft',
      type: 'stock',
      quantityDecimal: '1',
      avgCostDecimal: '0',
      costBasisKnown: true,
      currency: 'USD',
      notes: '   ',
    })
    const insertCall = mockExecute.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO investments')
    )
    expect(insertCall?.[1]?.[12]).toBeNull()
  })
})

function authorityRate(id: string): DatedExchangeRate {
  return {
    id,
    fromCurrency: 'MXN',
    toCurrency: 'USD',
    rateDecimal: '0.05',
    effectiveFrom: '2000-01-01',
    supersedesRateId: null,
    createdAt: '2000-01-01T00:00:00Z',
    sourceNote: null,
  }
}

async function freshAuthorityStores() {
  vi.resetModules()
  // Fresh imports exercise module-time subscription registration and its initial sentinel.
  const { useCurrencyStore: currency } = await import('../currency-store')
  const { useInvestmentStore: investments } = await import('../investment-store')
  return { currency, investments }
}

describe('investment currency authority subscription', () => {
  it('keeps its empty-string sentinel and exact ordered key across equivalent notifications', async () => {
    const { currency, investments } = await freshAuthorityStores()
    const callbacks: string[] = []
    investments.setState({
      investments: [row()] as never,
      fetch: vi.fn(async () => {
        const state = currency.getState()
        callbacks.push(
          `${state.mainCurrency ?? 'null'}:${state.manualRates.map((rate) => rate.id).join(',')}`
        )
      }),
    })

    currency.setState({ preferredCurrency: 'MXN' })
    currency.setState({ isLoading: true })
    currency.setState({ manualRates: [] })
    currency.setState({ mainCurrency: 'USD' })
    currency.setState({ manualRates: [authorityRate('r1'), authorityRate('r2')] })
    currency.setState({ manualRates: [authorityRate('r1'), authorityRate('r2')] })
    currency.setState({ isLoading: false, preferredCurrency: 'EUR' })
    currency.setState({ manualRates: [authorityRate('r2'), authorityRate('r1')] })
    currency.setState({ mainCurrency: ' USD ', manualRates: [authorityRate(' r2 ')] })

    expect(callbacks).toEqual(['null:', 'USD:', 'USD:r1,r2', 'USD:r2,r1', ' USD : r2 '])
  })

  it('does not activate empty holdings even while loading and swallows populated refresh failures', async () => {
    const { currency, investments } = await freshAuthorityStores()
    const callbacks: string[] = []
    investments.setState({
      isLoading: true,
      fetch: vi.fn(async () => {
        callbacks.push('refresh rejected')
        throw new Error('valuation unavailable')
      }),
    })
    currency.setState({ mainCurrency: 'USD', manualRates: [authorityRate('r1')] })
    currency.setState({ mainCurrency: 'MXN' })
    expect(callbacks).toEqual([])

    investments.setState({ investments: [row()] as never })
    currency.setState({ isLoading: true })
    currency.setState({ manualRates: [authorityRate('r1')] })
    expect(callbacks).toEqual([])

    currency.setState({ manualRates: [authorityRate('r1'), authorityRate('r2')] })
    await Promise.resolve()
    expect(callbacks).toEqual(['refresh rejected'])
    expect(investments.getState().isLoading).toBe(true)
    expect(investments.getState().fetchError).toBeNull()
  })

  it('keeps read-before-authority order and publication order on authority failure', async () => {
    const { currency, investments } = await freshAuthorityStores()
    const trace: unknown[] = []
    currency.setState({
      mainCurrency: 'USD',
      loadRates: vi.fn(async () => {
        trace.push('load authority')
        throw new Error('authority unavailable')
      }),
    })
    mockQuery.mockReset()
    mockQuery.mockImplementation(async () => {
      trace.push('read holdings')
      return [row()]
    })
    const unsubscribe = investments.subscribe((state) => {
      trace.push({
        loading: state.isLoading,
        ids: state.investments.map((holding) => holding.id),
        convertedValues: state.investments.map((holding) => holding.convertedMarketValue),
        fetchError: state.fetchError,
      })
    })

    try {
      await investments.getState().fetch()
      expect(trace).toEqual([
        { loading: true, ids: [], convertedValues: [], fetchError: null },
        'read holdings',
        'load authority',
        { loading: true, ids: ['inv-1'], convertedValues: [2], fetchError: null },
        { loading: false, ids: ['inv-1'], convertedValues: [2], fetchError: null },
      ])
    } finally {
      unsubscribe()
    }
  })

  it('publishes only the latest overlapping holdings read and retains failed-read error timing', async () => {
    const { currency, investments } = await freshAuthorityStores()
    const trace: unknown[] = []
    let finishOld!: (rows: InvestmentValuationRow[]) => void
    let finishNew!: (rows: InvestmentValuationRow[]) => void
    // The project's ES2020 library target does not expose Promise.withResolvers.
    const oldRows = new Promise<InvestmentValuationRow[]>((resolve) => {
      finishOld = resolve
    })
    const newRows = new Promise<InvestmentValuationRow[]>((resolve) => {
      finishNew = resolve
    })
    currency.setState({
      mainCurrency: 'USD',
      loadRates: vi.fn(async () => {
        trace.push('load authority')
      }),
    })
    mockQuery.mockReset()
    mockQuery
      .mockImplementationOnce(() => {
        trace.push('read old')
        return oldRows
      })
      .mockImplementationOnce(() => {
        trace.push('read new')
        return newRows
      })
    const unsubscribe = investments.subscribe((state) => {
      trace.push([
        state.isLoading,
        state.investments.map((holding) => holding.id),
        state.fetchError,
      ])
    })

    try {
      const oldRead = investments.getState().fetch()
      const newRead = investments.getState().fetch()
      finishNew([row({ id: 'new' })])
      await newRead
      finishOld([row({ id: 'old' })])
      await oldRead
      mockQuery.mockRejectedValueOnce(new Error('holdings unavailable'))
      await expect(investments.getState().fetch()).rejects.toThrow('holdings unavailable')
      expect(trace).toEqual([
        [true, [], null],
        'read old',
        [true, [], null],
        'read new',
        'load authority',
        [true, ['new'], null],
        [false, ['new'], null],
        'load authority',
        [true, ['new'], null],
        [true, ['new'], 'holdings unavailable'],
        [false, ['new'], 'holdings unavailable'],
      ])
    } finally {
      unsubscribe()
    }
  })
})
