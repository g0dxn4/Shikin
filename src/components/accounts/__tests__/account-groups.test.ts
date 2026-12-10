import { describe, expect, it } from 'vitest'
import {
  instrumentIdentityKey,
  type HoldingValuationInput,
  type ValuationMode,
} from '@shikin/finance-core/valuation'
import type { AccountType } from '@/types/common'
import {
  accountGroupOf,
  accountGroupSeries,
  accountGroupValues,
  groupAccountsByKind,
  latestRecord,
} from '../account-groups'

const account = (id: string, type: AccountType, currency: string, balance: number) => ({
  id,
  type,
  currency,
  balance,
})

const valued = (
  id: string,
  type: AccountType,
  currency: string,
  balance: number,
  valuationMode?: ValuationMode
) => ({ ...account(id, type, currency, balance), name: id, valuation_mode: valuationMode })

/** `quantity` units priced at `price` in `quote`, or unpriced when `price` is null. */
const holding = (
  id: string,
  accountId: string | null,
  quote: string,
  quantity: string,
  price: string | null
): HoldingValuationInput => {
  const identity = {
    assetType: 'stock' as const,
    provider: 'manual' as const,
    instrumentId: id.toUpperCase(),
    exchange: '',
    quoteCurrency: quote,
  }
  const instrumentKey = instrumentIdentityKey(identity)
  return {
    id,
    accountId,
    assetType: 'stock',
    quantityDecimal: quantity,
    costCurrency: quote,
    costBasisKnown: false,
    avgCostBasisDecimal: null,
    instrumentKey,
    price:
      price === null
        ? null
        : { ...identity, instrumentKey, unitPriceDecimal: price, quoteDate: '2026-06-01' },
  }
}

describe('account groups', () => {
  it('puts cash and bank, investments and cards in separate groups', () => {
    const bankTypes: AccountType[] = ['checking', 'savings', 'cash', 'other']
    expect(bankTypes.map((type) => accountGroupOf({ type }))).toEqual([
      'bank',
      'bank',
      'bank',
      'bank',
    ])
    expect(accountGroupOf({ type: 'investment' })).toBe('investments')
    expect(accountGroupOf({ type: 'crypto' })).toBe('investments')
    expect(accountGroupOf({ type: 'credit_card' })).toBe('cards')
    const grouped = groupAccountsByKind([
      account('a', 'checking', 'USD', 1),
      account('b', 'credit_card', 'USD', -1),
      account('c', 'crypto', 'BTC', 1),
    ])
    expect(grouped.bank.map((item) => item.id)).toEqual(['a'])
    expect(grouped.cards.map((item) => item.id)).toEqual(['b'])
    expect(grouped.investments.map((item) => item.id)).toEqual(['c'])
  })

  it('totals native centavos per currency and never adds unlike currencies', () => {
    const values = accountGroupValues(
      [
        valued('a', 'checking', 'usd', 250000, 'cash_plus_holdings'),
        valued('b', 'savings', 'EUR', 100000),
        valued('c', 'cash', 'USD ', 1),
      ],
      []
    )
    expect(values.bank).toEqual({
      status: 'ready',
      amounts: [
        { currency: 'EUR', centavos: 100000 },
        { currency: 'USD', centavos: 250001 },
      ],
      holdingCount: 0,
      unlinkedHoldingCount: 0,
    })
    const invalid = { status: 'unavailable', reason: 'invalid' }
    expect(accountGroupValues([valued('a', 'checking', '', 1)], []).bank).toEqual(invalid)
    expect(accountGroupValues([valued('a', 'checking', 'USD', 1.5)], []).bank).toEqual(invalid)
    expect(
      accountGroupValues(
        [
          valued('a', 'checking', 'USD', Number.MAX_SAFE_INTEGER),
          valued('b', 'checking', 'USD', 1),
        ],
        []
      ).bank
    ).toEqual(invalid)
  })

  it('adds holdings to a cash-plus-holdings balance in each holding’s own currency', () => {
    // No exchange rates are given: nothing converts, so missing FX never blanks the total.
    const values = accountGroupValues(
      [valued('broker', 'investment', 'MXN', 100_000, 'cash_plus_holdings')],
      [holding('voo', 'broker', 'USD', '2', '500'), holding('cetes', 'broker', 'MXN', '10', '10.5')]
    )
    expect(values.investments).toEqual({
      status: 'ready',
      amounts: [
        { currency: 'MXN', centavos: 110_500 },
        { currency: 'USD', centavos: 100_000 },
      ],
      holdingCount: 2,
      unlinkedHoldingCount: 0,
    })
  })

  it('counts a portfolio snapshot balance once, without adding its holdings again', () => {
    const values = accountGroupValues(
      [valued('broker', 'investment', 'MXN', 250_000, 'portfolio_snapshot')],
      [holding('voo', 'broker', 'USD', '2', '500')]
    )
    expect(values.investments).toEqual({
      status: 'ready',
      amounts: [{ currency: 'MXN', centavos: 250_000 }],
      holdingCount: 1,
      unlinkedHoldingCount: 0,
    })
  })

  it('leaves the total unknown while an account with holdings has unresolved ownership', () => {
    const accounts = [
      valued('broker', 'investment', 'MXN', 250_000, 'unresolved'),
      valued('wallet', 'crypto', 'USD', 5_000, 'unresolved'),
    ]
    expect(accountGroupValues(accounts, [holding('voo', 'broker', 'USD', '2', '500')])).toEqual(
      expect.objectContaining({
        investments: {
          status: 'unavailable',
          reason: 'ownership_unresolved',
          accountIds: ['broker'],
        },
      })
    )
    // Without holdings there is nothing to double count: the balance stands.
    expect(accountGroupValues(accounts, []).investments).toEqual(
      expect.objectContaining({
        status: 'ready',
        amounts: [
          { currency: 'MXN', centavos: 250_000 },
          { currency: 'USD', centavos: 5_000 },
        ],
      })
    )
  })

  it('names unpriced holdings instead of totalling without them', () => {
    const values = accountGroupValues(
      [valued('broker', 'investment', 'MXN', 100_000, 'cash_plus_holdings')],
      [holding('voo', 'broker', 'USD', '2', '500'), holding('naftrac', 'broker', 'MXN', '3', null)]
    )
    expect(values.investments).toEqual({
      status: 'unavailable',
      reason: 'price_missing',
      holdingIds: ['naftrac'],
    })
  })

  it('counts holdings without an account under investments only', () => {
    const values = accountGroupValues(
      [
        valued('bank', 'checking', 'MXN', 70_000, 'cash_plus_holdings'),
        valued('broker', 'investment', 'MXN', 100_000, 'cash_plus_holdings'),
      ],
      [holding('btc', null, 'USD', '0.5', '60000'), holding('voo', 'broker', 'USD', '1', '500')]
    )
    expect(values.bank).toEqual(
      expect.objectContaining({ amounts: [{ currency: 'MXN', centavos: 70_000 }] })
    )
    expect(values.investments).toEqual({
      status: 'ready',
      amounts: [
        { currency: 'MXN', centavos: 100_000 },
        { currency: 'USD', centavos: 3_050_000 },
      ],
      holdingCount: 2,
      unlinkedHoldingCount: 1,
    })
    // With no investment account, holdings without one still make up the group.
    expect(
      accountGroupValues(
        [valued('bank', 'checking', 'MXN', 70_000)],
        [holding('btc', null, 'USD', '0.5', '60000')]
      ).investments
    ).toEqual(expect.objectContaining({ amounts: [{ currency: 'USD', centavos: 3_000_000 }] }))
  })

  it('leaves out holdings of an archived account, which is not among the open accounts', () => {
    const values = accountGroupValues(
      [valued('broker', 'investment', 'MXN', 100_000, 'cash_plus_holdings')],
      [holding('old', 'archived-broker', 'USD', '4', '100')]
    )
    expect(values.investments).toEqual({
      status: 'ready',
      amounts: [{ currency: 'MXN', centavos: 100_000 }],
      holdingCount: 0,
      unlinkedHoldingCount: 0,
    })
  })

  it('shows nothing while holdings load and says when they cannot be read', () => {
    const accounts = [valued('a', 'checking', 'MXN', 1)]
    expect(accountGroupValues(accounts, 'loading').bank).toEqual({ status: 'loading' })
    expect(accountGroupValues(accounts, 'unreadable').bank).toEqual({
      status: 'unavailable',
      reason: 'holdings_unreadable',
    })
  })

  it('plots only currencies with opening evidence and names the rest incomplete', () => {
    const accounts = [
      account('usd-1', 'checking', 'USD', 0),
      account('usd-2', 'savings', 'usd', 0),
      account('eur', 'checking', 'EUR', 0),
    ]
    const series = new Map([
      [
        'usd-1',
        [
          { date: '2026-01-15', balance: 100 },
          { date: '2026-04-01', balance: 300 },
        ],
      ],
      ['usd-2', [{ date: '2026-02-28', balance: 50 }]],
      ['eur', [{ date: '2026-04-10', balance: 70 }]],
    ])
    const result = accountGroupSeries(
      accounts,
      { status: 'ready', series, windowStart: '2026-03-01' },
      '2026-06-01'
    )
    expect(result).toEqual({
      status: 'ready',
      window: { start: '2026-03-01', end: '2026-06-01' },
      byCurrency: [
        {
          currency: 'USD',
          points: [
            { date: '2026-03-01', value: 150 },
            { date: '2026-04-01', value: 350 },
          ],
        },
      ],
      incomplete: [{ currency: 'EUR', reason: 'coverage' }],
    })
  })

  it('says a currency with an unreadable record is invalid, not missing its opening balance', () => {
    const accounts = [account('usd', 'checking', 'USD', 0), account('eur', 'checking', 'EUR', 0)]
    const series = new Map([
      ['usd', [{ date: '2026-02-01', balance: 100 }]],
      [
        'eur',
        [
          { date: '2026-02-01', balance: 100 },
          { date: '2026-04-01', balance: Number.NaN },
        ],
      ],
    ])
    const result = accountGroupSeries(
      accounts,
      { status: 'ready', series, windowStart: '2026-03-01' },
      '2026-06-01'
    )
    expect(result.status === 'ready' && result.incomplete).toEqual([
      { currency: 'EUR', reason: 'invalid' },
    ])
  })

  it('reports loading and unreadable history instead of an empty or zero line', () => {
    const accounts = [account('a', 'checking', 'USD', 100)]
    expect(
      accountGroupSeries(
        accounts,
        { status: 'loading', series: new Map(), windowStart: null },
        '2026-06-01'
      )
    ).toEqual({ status: 'loading' })
    expect(
      accountGroupSeries(
        accounts,
        { status: 'error', series: new Map(), windowStart: null },
        '2026-06-01'
      )
    ).toEqual({ status: 'unavailable' })
  })

  it('reads the latest record on or before today', () => {
    const points = [
      { date: '2026-01-01', balance: 1 },
      { date: '2026-05-01', balance: 2 },
      { date: '2026-09-01', balance: 3 },
    ]
    expect(latestRecord(points, '2026-06-01')).toEqual(points[1])
    expect(latestRecord(points, '2025-12-31')).toBeNull()
    expect(latestRecord(undefined, '2026-06-01')).toBeNull()
  })
})
