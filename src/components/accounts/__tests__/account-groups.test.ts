import { describe, expect, it } from 'vitest'
import type { AccountType } from '@/types/common'
import {
  accountGroupOf,
  accountGroupSeries,
  groupAccountsByKind,
  latestRecord,
  nativeGroupTotals,
} from '../account-groups'

const account = (id: string, type: AccountType, currency: string, balance: number) => ({
  id,
  type,
  currency,
  balance,
})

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
    expect(
      nativeGroupTotals([
        account('a', 'checking', 'usd', 250000),
        account('b', 'savings', 'EUR', 100000),
        account('c', 'cash', 'USD ', 1),
      ])
    ).toEqual([
      { currency: 'EUR', centavos: 100000 },
      { currency: 'USD', centavos: 250001 },
    ])
    expect(nativeGroupTotals([account('a', 'checking', '', 1)])).toBeNull()
    expect(nativeGroupTotals([account('a', 'checking', 'USD', 1.5)])).toBeNull()
    expect(
      nativeGroupTotals([
        account('a', 'checking', 'USD', Number.MAX_SAFE_INTEGER),
        account('b', 'checking', 'USD', 1),
      ])
    ).toBeNull()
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
