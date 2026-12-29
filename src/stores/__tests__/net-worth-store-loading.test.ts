import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/database', () => ({ query: vi.fn(), execute: vi.fn() }))
vi.mock('@/lib/valuation-read', () => ({ readOwnershipValuation: vi.fn() }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function valuation(targetCurrency: string | null) {
  return {
    complete: true,
    targetCurrency,
    totalAssetsCentavos: 0,
    totalLiabilitiesCentavos: 0,
    totalInvestmentsCentavos: 0,
    netWorthCentavos: 0,
    nativeTotals: [],
    missingCurrencies: [],
    unresolvedAccountIds: [],
    incompleteHoldingIds: [],
    accounts: [],
    holdings: [],
  }
}

async function loadFreshStores() {
  vi.resetModules()
  const { query, execute } = await import('@/lib/database')
  const { readOwnershipValuation } = await import('@/lib/valuation-read')
  const { useCurrencyStore } = await import('../currency-store')
  const { useNetWorthStore } = await import('../net-worth-store')
  const mockQuery = vi.mocked(query)
  const mockExecute = vi.mocked(execute)
  const mockRead = vi.mocked(readOwnershipValuation)

  mockQuery.mockResolvedValue([])
  mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 0 })
  useCurrencyStore.setState({
    mainCurrency: 'USD',
    preferredCurrency: 'USD',
    manualRates: [],
    loadRates: vi.fn(async () => {}),
  })

  return { mockQuery, mockExecute, mockRead, useCurrencyStore, useNetWorthStore }
}

describe('net-worth root loading ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('preserves the selected history period during a periodless startup refresh', async () => {
    const { mockRead, useNetWorthStore } = await loadFreshStores()
    mockRead.mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))

    await useNetWorthStore.getState().refresh()
    expect(useNetWorthStore.getState().historyRequestedPeriod).toBe('1y')
    await useNetWorthStore.getState().loadHistory('6m')
    await useNetWorthStore.getState().refresh()
    expect(useNetWorthStore.getState()).toMatchObject({
      historyRequestedPeriod: '6m',
      historyComplete: true,
      historyLoading: false,
      isLoading: false,
    })

    await useNetWorthStore.getState().refresh('3m')
    expect(useNetWorthStore.getState().historyRequestedPeriod).toBe('3m')
  })

  it('settles loading after an authority replacement successfully reloads history', async () => {
    const { mockRead, useCurrencyStore, useNetWorthStore } = await loadFreshStores()
    const firstValuation = deferred<ReturnType<typeof valuation>>()
    mockRead
      .mockReturnValueOnce(firstValuation.promise)
      .mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))

    const initialRefresh = useNetWorthStore.getState().refresh('1y')
    await vi.waitFor(() => expect(mockRead).toHaveBeenCalledTimes(1))
    useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'MXN' })
    firstValuation.resolve(valuation('USD'))

    await initialRefresh
    await vi.waitFor(() =>
      expect(useNetWorthStore.getState()).toMatchObject({
        historyCurrency: 'MXN',
        historyComplete: true,
        historyLoading: false,
      })
    )
    expect(useNetWorthStore.getState().isLoading).toBe(false)
  })

  it('marks the first load settled when currency authority replaces the first refresh', async () => {
    const { mockRead, useCurrencyStore, useNetWorthStore } = await loadFreshStores()
    const firstValuation = deferred<ReturnType<typeof valuation>>()
    mockRead
      .mockReturnValueOnce(firstValuation.promise)
      .mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))

    const initialRefresh = useNetWorthStore.getState().refresh('1y')
    await vi.waitFor(() => expect(mockRead).toHaveBeenCalledTimes(1))
    useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'MXN' })
    firstValuation.resolve(valuation('USD'))

    await initialRefresh
    await vi.waitFor(() =>
      expect(useNetWorthStore.getState()).toMatchObject({
        historyComplete: true,
        isLoading: false,
        loaded: true,
      })
    )
  })

  it('settles loading after an authority replacement history read fails', async () => {
    const { mockQuery, mockRead, useCurrencyStore, useNetWorthStore } = await loadFreshStores()
    const firstValuation = deferred<ReturnType<typeof valuation>>()
    mockRead
      .mockReturnValueOnce(firstValuation.promise)
      .mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))
    mockQuery.mockRejectedValueOnce(new Error('replacement history failed'))

    const initialRefresh = useNetWorthStore.getState().refresh('1y')
    await vi.waitFor(() => expect(mockRead).toHaveBeenCalledTimes(1))
    useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'MXN' })
    firstValuation.resolve(valuation('USD'))

    await initialRefresh
    await vi.waitFor(() =>
      expect(useNetWorthStore.getState()).toMatchObject({
        historyComplete: false,
        historyLoading: false,
        historyError: 'replacement history failed',
      })
    )
    expect(useNetWorthStore.getState().isLoading).toBe(false)
  })

  it('does not let an older authority replacement clear a newer root refresh loading state', async () => {
    const { mockQuery, mockRead, useCurrencyStore, useNetWorthStore } = await loadFreshStores()
    const firstValuation = deferred<ReturnType<typeof valuation>>()
    const latestHistory = deferred<never[]>()
    mockRead
      .mockReturnValueOnce(firstValuation.promise)
      .mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))
    mockQuery.mockImplementation((sql) => {
      if (String(sql).includes('SELECT id, currency')) {
        return Promise.resolve([{ id: 'today-mxn', currency: 'MXN' }])
      }
      return latestHistory.promise
    })

    const initialRefresh = useNetWorthStore.getState().refresh('1y')
    await vi.waitFor(() => expect(mockRead).toHaveBeenCalledTimes(1))
    useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'MXN' })
    const latestRefresh = useNetWorthStore.getState().refresh('3m')
    firstValuation.resolve(valuation('USD'))

    await initialRefresh
    await vi.waitFor(() => {
      expect(mockRead).toHaveBeenCalledTimes(3)
      expect(useNetWorthStore.getState()).toMatchObject({
        historyRequestedPeriod: '3m',
        historyLoading: true,
      })
    })
    expect(useNetWorthStore.getState().isLoading).toBe(true)

    latestHistory.resolve([])
    await latestRefresh
    expect(useNetWorthStore.getState()).toMatchObject({
      historyRequestedPeriod: '3m',
      historyComplete: true,
      historyLoading: false,
      isLoading: false,
    })
  })

  it('reads a range and the current valuation without writing a snapshot', async () => {
    const { mockExecute, mockQuery, mockRead, useNetWorthStore } = await loadFreshStores()
    mockRead.mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))

    await useNetWorthStore.getState().reload('3m')
    await useNetWorthStore.getState().loadHistory('6m')

    expect(useNetWorthStore.getState()).toMatchObject({
      loaded: true,
      isLoading: false,
      historyRequestedPeriod: '6m',
      historyComplete: true,
    })
    expect(mockExecute).not.toHaveBeenCalled()
    expect(mockQuery.mock.calls.every(([sql]) => /^\s*SELECT/i.test(String(sql)))).toBe(true)
  })

  it('retains startup snapshot ownership when a newer report chooses a different window', async () => {
    const { mockExecute, mockRead, useNetWorthStore } = await loadFreshStores()
    mockRead.mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))
    const store = useNetWorthStore.getState()
    await Promise.all([store.refresh('1y'), store.reload('3m')])
    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(useNetWorthStore.getState()).toMatchObject({
      historyRequestedPeriod: '3m',
      historyComplete: true,
      isLoading: false,
    })
  })

  it('records startup totals in the currency hydrated by the initial read', async () => {
    const { mockExecute, mockRead, useCurrencyStore, useNetWorthStore } = await loadFreshStores()
    mockRead.mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))
    useCurrencyStore.setState({
      mainCurrency: null,
      loadRates: async () =>
        useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'MXN' }),
    })
    await useNetWorthStore.getState().refresh()
    await vi.waitFor(() => expect(useNetWorthStore.getState().historyComplete).toBe(true))
    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO net_worth_snapshots'),
      expect.arrayContaining(['MXN'])
    )
  })

  it('still records today once on the startup refresh', async () => {
    const { mockExecute, mockRead, useNetWorthStore } = await loadFreshStores()
    mockRead.mockImplementation(async ({ targetCurrency }) => valuation(targetCurrency))

    await useNetWorthStore.getState().refresh('1y')

    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(String(mockExecute.mock.calls[0][0])).toContain('INSERT INTO net_worth_snapshots')
  })

  it('stops presenting the previous valuation as current after a current read fails', async () => {
    const { mockRead, useNetWorthStore } = await loadFreshStores()
    mockRead.mockImplementationOnce(async ({ targetCurrency }) => ({
      ...valuation(targetCurrency),
      netWorthCentavos: 12_345,
      totalAssetsCentavos: 12_345,
      accounts: [
        {
          id: 'a1',
          name: 'Checking',
          type: 'checking',
          currency: 'USD',
          rawBalanceCentavos: 12_345,
          assetCentavos: 12_345,
          liabilityCentavos: 0,
          valuationMode: 'cash_plus_holdings' as const,
          linkedHoldingIds: [],
          included: true,
          reason: null,
        },
        {
          id: 'c1',
          name: 'Card',
          type: 'credit_card',
          currency: 'USD',
          rawBalanceCentavos: -500,
          assetCentavos: 0,
          liabilityCentavos: 500,
          valuationMode: 'cash_plus_holdings' as const,
          linkedHoldingIds: [],
          included: true,
          reason: null,
        },
      ],
    }))
    await useNetWorthStore.getState().reload('1y')
    expect(useNetWorthStore.getState()).toMatchObject({
      netWorth: 12_345,
      totalsComplete: true,
      currentError: null,
    })
    expect(useNetWorthStore.getState().assetBreakdown).toHaveLength(1)
    expect(useNetWorthStore.getState().liabilityBreakdown).toHaveLength(1)

    mockRead.mockRejectedValueOnce(new Error('no such table: instrument_prices'))
    await expect(useNetWorthStore.getState().reload('1y')).rejects.toThrow('instrument_prices')
    expect(useNetWorthStore.getState()).toMatchObject({
      netWorth: null,
      totalsComplete: false,
      currentError: 'no such table: instrument_prices',
      assetBreakdown: [],
      liabilityBreakdown: [],
    })

    mockRead.mockImplementationOnce(async ({ targetCurrency }) => valuation(targetCurrency))
    await useNetWorthStore.getState().reload('1y')
    expect(useNetWorthStore.getState()).toMatchObject({ totalsComplete: true, currentError: null })
  })

  it('records a current read failure swallowed by an authority replacement', async () => {
    const { mockRead, useCurrencyStore, useNetWorthStore } = await loadFreshStores()
    mockRead.mockImplementationOnce(async ({ targetCurrency }) => valuation(targetCurrency))
    await useNetWorthStore.getState().reload('1y')

    mockRead.mockRejectedValue(new Error('prices unavailable'))
    useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'MXN' })

    await vi.waitFor(() =>
      expect(useNetWorthStore.getState()).toMatchObject({
        totalsComplete: false,
        currentError: 'prices unavailable',
        isLoading: false,
      })
    )
  })
})
