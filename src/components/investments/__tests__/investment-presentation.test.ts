import { describe, expect, it } from 'vitest'
import {
  buildCompleteAllocation,
  sortHoldingsByValue,
  summarizeHoldings,
} from '../investment-presentation'

type Holding = Parameters<typeof summarizeHoldings>[0][number]

function holding(overrides: Partial<Holding> & { id: string }): Holding {
  return {
    type: 'stock',
    marketValue: 10_000,
    currentPriceCurrency: 'USD',
    valuationTargetCurrency: 'USD',
    convertedMarketValue: 10_000,
    convertedCostBasis: 8_000,
    gainLoss: 2_000,
    valuationComplete: true,
    ...overrides,
  }
}

describe('buildCompleteAllocation', () => {
  it('uses exact converted shares and distinct chart colors, with no width floor', () => {
    const allocation = buildCompleteAllocation({
      totalsComplete: true,
      currency: 'eur',
      totalMarketValue: 1050,
      byType: {
        cash: { marketValue: 0 },
        stock: { marketValue: 999 },
        etf: { marketValue: 1 },
        crypto: { marketValue: 50 },
      },
    })

    expect(allocation?.currency).toBe('EUR')
    expect(allocation?.segments.map((segment) => segment.type)).toEqual(['stock', 'etf', 'crypto'])
    const tiny = allocation?.segments.find((segment) => segment.type === 'etf')
    expect(tiny?.widthPercent).toBe(`${(1 / 1050) * 100}%`)
    expect(tiny?.widthPercent).not.toContain('8%')
    expect(tiny?.widthPercent).not.toContain('2px')
    expect(new Set(allocation?.segments.map((segment) => segment.color)).size).toBe(3)
    expect(allocation?.segments.every((segment) => segment.color.includes('chart-'))).toBe(true)
    expect(allocation?.segments.some((segment) => segment.color.includes('opacity'))).toBe(false)
  })

  it('withholds an incomplete, unreconciled, empty, or negative allocation', () => {
    expect(
      buildCompleteAllocation({
        totalsComplete: false,
        currency: 'USD',
        totalMarketValue: 100,
        byType: { stock: { marketValue: 100 } },
      })
    ).toBeNull()
    expect(
      buildCompleteAllocation({
        totalsComplete: true,
        currency: null,
        totalMarketValue: 100,
        byType: { stock: { marketValue: 100 } },
      })
    ).toBeNull()
    expect(
      buildCompleteAllocation({
        totalsComplete: true,
        currency: 'USD',
        totalMarketValue: 101,
        byType: { stock: { marketValue: 100 } },
      })
    ).toBeNull()
    expect(
      buildCompleteAllocation({
        totalsComplete: true,
        currency: 'USD',
        totalMarketValue: 0,
        byType: {},
      })
    ).toBeNull()
    expect(
      buildCompleteAllocation({
        totalsComplete: true,
        currency: 'USD',
        totalMarketValue: 50,
        byType: { stock: { marketValue: 80 }, etf: { marketValue: -30 } },
      })
    ).toBeNull()
  })
})

describe('summarizeHoldings', () => {
  it('totals complete holdings in the main currency, with gains and allocation parts', () => {
    const summary = summarizeHoldings(
      [
        holding({ id: 'a' }),
        holding({
          id: 'b',
          type: 'etf',
          marketValue: 5_000,
          convertedMarketValue: 5_000,
          convertedCostBasis: 6_000,
          gainLoss: -1_000,
        }),
      ],
      'USD'
    )

    expect(summary).toMatchObject({
      mainCurrency: 'USD',
      byCurrency: [{ currency: 'USD', marketValue: 15_000 }],
      totalMarketValue: 15_000,
      totalCostBasis: 14_000,
      totalGainLoss: 1_000,
      totalGainLossPercent: 7.14,
      byType: { stock: { marketValue: 10_000 }, etf: { marketValue: 5_000 } },
      totalsComplete: true,
      gainsComplete: true,
    })
  })

  it('keeps mixed currencies apart and withholds the converted total when one lacks FX', () => {
    const summary = summarizeHoldings(
      [
        holding({ id: 'usd' }),
        holding({
          id: 'mxn',
          marketValue: 250_000,
          currentPriceCurrency: 'MXN',
          convertedMarketValue: null,
          convertedCostBasis: null,
          gainLoss: null,
          valuationComplete: false,
        }),
        holding({ id: 'eur', currentPriceCurrency: 'EUR', marketValue: 700 }),
      ],
      'MXN'
    )

    expect(summary.byCurrency).toEqual([
      { currency: 'MXN', marketValue: 250_000 },
      { currency: 'EUR', marketValue: 700 },
      { currency: 'USD', marketValue: 10_000 },
    ])
    expect(summary.totalsComplete).toBe(false)
    expect(summary.totalMarketValue).toBeNull()
    expect(summary.totalCostBasis).toBeNull()
    expect(summary.totalGainLoss).toBeNull()
    expect(summary.totalGainLossPercent).toBeNull()
  })

  it('shows no main-currency figure when no main currency is set', () => {
    const summary = summarizeHoldings(
      [holding({ id: 'a', convertedMarketValue: null, valuationComplete: false })],
      null
    )

    expect(summary.byCurrency).toEqual([{ currency: 'USD', marketValue: 10_000 }])
    expect(summary).toMatchObject({
      mainCurrency: null,
      totalMarketValue: null,
      totalGainLoss: null,
      totalsComplete: false,
      gainsComplete: false,
    })
  })

  it('withholds gains for an unknown cost basis but keeps a known zero basis', () => {
    const unknown = summarizeHoldings(
      [holding({ id: 'a', convertedCostBasis: null, gainLoss: null })],
      'USD'
    )
    expect(unknown).toMatchObject({
      totalMarketValue: 10_000,
      totalCostBasis: null,
      totalGainLoss: null,
      totalGainLossPercent: null,
      totalsComplete: true,
      gainsComplete: false,
    })

    const zero = summarizeHoldings(
      [holding({ id: 'a', convertedCostBasis: 0, gainLoss: 10_000 })],
      'USD'
    )
    expect(zero).toMatchObject({
      totalCostBasis: 0,
      totalGainLoss: 10_000,
      totalGainLossPercent: null,
      gainsComplete: true,
    })
    expect(
      summarizeHoldings(
        [holding({ id: 'a', marketValue: 0, convertedMarketValue: 0, convertedCostBasis: 0 })],
        'USD'
      ).totalGainLossPercent
    ).toBe(0)
  })

  it('keeps an overflowing native subtotal unavailable after later holdings', () => {
    const summary = summarizeHoldings(
      [
        holding({ id: 'large', marketValue: Number.MAX_SAFE_INTEGER }),
        holding({ id: 'overflow', marketValue: 1 }),
        holding({ id: 'other', currentPriceCurrency: 'MXN', marketValue: 375 }),
        holding({ id: 'later', marketValue: 25 }),
      ],
      'USD'
    )

    expect(summary.byCurrency).toEqual([
      { currency: 'USD', marketValue: null },
      { currency: 'MXN', marketValue: 375 },
    ])
  })

  it('reports an overflowing sum as unavailable instead of a wrong number', () => {
    const big = Number.MAX_SAFE_INTEGER - 1
    const summary = summarizeHoldings(
      [
        holding({ id: 'a', marketValue: big, convertedMarketValue: big }),
        holding({ id: 'b', marketValue: big, convertedMarketValue: big }),
      ],
      'USD'
    )

    expect(summary.byCurrency).toEqual([{ currency: 'USD', marketValue: null }])
    expect(summary.totalsComplete).toBe(false)
    expect(summary.totalMarketValue).toBeNull()
    expect(summary.totalGainLoss).toBeNull()
  })
})

describe('sortHoldingsByValue', () => {
  it('orders by converted value, puts missing values last and breaks ties by id', () => {
    const holdings = [
      { id: 'c', convertedMarketValue: null },
      { id: 'b', convertedMarketValue: 500 },
      { id: 'a', convertedMarketValue: null },
      { id: 'e', convertedMarketValue: 900 },
      { id: 'd', convertedMarketValue: 500 },
    ]

    expect(sortHoldingsByValue(holdings).map((entry) => entry.id)).toEqual([
      'e',
      'b',
      'd',
      'a',
      'c',
    ])
    expect(holdings[0]?.id).toBe('c')
  })
})
