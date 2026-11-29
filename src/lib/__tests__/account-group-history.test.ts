import { describe, expect, it } from 'vitest'
import { accountGroupHistory } from '../account-group-history'

const accounts = [
  { id: 'cash', currency: 'MXN' },
  { id: 'card', currency: 'MXN' },
  { id: 'foreign', currency: 'EUR' },
]
const window = { start: '2026-01-01', end: '2026-01-31' }

describe('account group recorded history', () => {
  it('carries the last recorded balance forward and sums simultaneous updates per currency', () => {
    const recorded = new Map([
      [
        'cash',
        [
          { date: '2026-01-18', balance: 1800 },
          { date: '2025-12-30', balance: 1000 },
        ],
      ],
      [
        'card',
        [
          { date: '2026-01-01', balance: -500 },
          { date: '2026-01-10', balance: -300 },
          { date: '2026-01-18', balance: -250 },
          { date: '2026-02-01', balance: -200 },
        ],
      ],
      ['foreign', [{ date: '2025-12-27', balance: 0 }]],
    ])
    expect(accountGroupHistory(accounts, recorded, window)).toEqual([
      { currency: 'EUR', complete: true, points: [{ date: '2026-01-01', value: 0 }] },
      {
        currency: 'MXN',
        complete: true,
        points: [
          { date: '2026-01-01', value: 500 },
          { date: '2026-01-10', value: 700 },
          { date: '2026-01-18', value: 1550 },
        ],
      },
    ])
  })

  it('marks only the group currency with a missing opening balance incomplete', () => {
    const recorded = new Map([
      ['cash', [{ date: '2026-01-02', balance: 1000 }]],
      ['card', [{ date: '2026-01-01', balance: -500 }]],
      ['foreign', [{ date: '2026-01-01', balance: 300 }]],
    ])
    expect(accountGroupHistory(accounts, recorded, window)).toEqual([
      { currency: 'EUR', complete: true, points: [{ date: '2026-01-01', value: 300 }] },
      { currency: 'MXN', complete: false, reason: 'coverage' },
    ])
  })

  it('marks a currency invalid when a record is corrupt instead of carrying the prior balance', () => {
    const recorded = new Map([
      [
        'cash',
        [
          { date: '2025-12-30', balance: 1000 },
          { date: '2026-01-15', balance: Number.NaN },
        ],
      ],
      ['card', [{ date: '2026-01-01', balance: -500 }]],
      ['foreign', [{ date: '', balance: Number.NaN }]],
    ])
    expect(accountGroupHistory(accounts, recorded, window)).toEqual([
      { currency: 'EUR', complete: false, reason: 'invalid' },
      { currency: 'MXN', complete: false, reason: 'invalid' },
    ])
  })

  it('withholds unsafe totals while summing simultaneous positive and negative balances exactly', () => {
    const max = Number.MAX_SAFE_INTEGER
    const mixed = [...accounts.slice(0, 2), { id: 'loan', currency: 'MXN' }]
    const recorded = new Map([
      [
        'cash',
        [
          { date: '2026-01-01', balance: max - 1 },
          { date: '2026-01-18', balance: max },
        ],
      ],
      [
        'card',
        [
          { date: '2026-01-01', balance: 2 },
          { date: '2026-01-18', balance: 3 },
        ],
      ],
      [
        'loan',
        [
          { date: '2026-01-01', balance: -2 },
          { date: '2026-01-18', balance: -3 },
        ],
      ],
    ])
    expect(accountGroupHistory(mixed, recorded, window)).toEqual([
      {
        currency: 'MXN',
        complete: true,
        points: [
          { date: '2026-01-01', value: max - 1 },
          { date: '2026-01-18', value: max },
        ],
      },
    ])
    expect(accountGroupHistory(mixed.slice(0, 2), recorded, window)).toEqual([
      { currency: 'MXN', complete: false, reason: 'overflow' },
    ])
  })
})
