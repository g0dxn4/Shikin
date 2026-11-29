import { describe, expect, it } from 'vitest'
import dayjs from 'dayjs'
import {
  accountHistoryInWindow,
  accountHistoryMaxDateTicks,
  accountHistoryWindowStart,
  buildAccountHistoryBatchQuery,
  groupAccountHistoryRows,
} from '../account-history-batch'

describe('account history batch', () => {
  it('starts each range the stated number of months before today, six by default', () => {
    const today = dayjs('2026-09-20')
    expect(accountHistoryWindowStart(today)).toBe('2026-03-20')
    expect(accountHistoryWindowStart(today, '6m')).toBe('2026-03-20')
    expect(accountHistoryWindowStart(today, '3m')).toBe('2026-06-20')
    expect(accountHistoryWindowStart(today, '1y')).toBe('2025-09-20')
  })

  it('builds one read-only $n query with the window records and each account’s carry-in', () => {
    const start = accountHistoryWindowStart(dayjs('2026-09-20'))
    const built = buildAccountHistoryBatchQuery(['acc-b', 'acc-a', 'acc-b', '  '], start)
    expect(built).not.toBeNull()
    expect(built?.sql).toBe(
      'SELECT h.account_id, h.date, h.balance FROM account_balance_history h WHERE h.account_id IN ($1, $2) AND (h.date >= $3 OR h.date = (SELECT MAX(p.date) FROM account_balance_history p WHERE p.account_id = h.account_id AND p.date < $4)) ORDER BY h.account_id ASC, h.date ASC'
    )
    // The browser data server binds `$n` in textual order, so the start is bound twice.
    expect(built?.params).toEqual(['acc-a', 'acc-b', start, start])
    expect(built?.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|LIMIT)\b/i)
    expect(built?.sql).not.toMatch(/\baccounts\b/)
    expect(built?.sql).not.toContain('?')
    expect(buildAccountHistoryBatchQuery([], start)).toBeNull()
    expect(buildAccountHistoryBatchQuery(['acc-a'], '')).toBeNull()
  })

  it('plots only records inside the window and keeps the carry-in out of it', () => {
    const points = [
      { date: '2026-01-31', balance: 100 },
      { date: '2026-03-20', balance: 200 },
      { date: '2026-05-01', balance: 300 },
    ]
    expect(accountHistoryInWindow(points, '2026-03-20')).toEqual(points.slice(1))
    expect(accountHistoryInWindow(points, '2026-01-01')).toBe(points)
    expect(accountHistoryInWindow(points, '2026-06-01')).toEqual([])
    expect(accountHistoryInWindow(points, null)).toBe(points)
  })

  it('keeps recorded centavos, including a single or flat row, and marks corrupt records unusable', () => {
    const grouped = groupAccountHistoryRows([
      { account_id: 'acc-1', date: '2026-09-20', balance: 4084885 },
      { account_id: 'acc-1', date: '2026-03-23', balance: 2578212 },
      { account_id: 'acc-2', date: '2026-09-18', balance: -158277 },
      { account_id: 'acc-3', date: '2026-08-01', balance: 900 },
      { account_id: 'acc-3', date: '2026-09-01', balance: 10.5 },
      { account_id: 'acc-4', date: '2026-04-30', balance: 0 },
      { account_id: 'acc-4', date: '2026-05-31', balance: 0 },
      { account_id: 'acc-5', date: '', balance: 100 },
    ])

    expect(grouped.get('acc-1')).toEqual([
      { date: '2026-03-23', balance: 2578212 },
      { date: '2026-09-20', balance: 4084885 },
    ])
    // A corrupt record is never dropped: dropping it would extend the previous balance.
    expect(grouped.get('acc-3')).toEqual([
      { date: '2026-08-01', balance: 900 },
      { date: '2026-09-01', balance: Number.NaN },
    ])
    expect(grouped.get('acc-5')).toEqual([{ date: '', balance: Number.NaN }])
    expect(grouped.get('acc-2')).toEqual([{ date: '2026-09-18', balance: -158277 }])
    expect(grouped.get('acc-4')?.map((point) => point.balance)).toEqual([0, 0])
  })

  it('hands a series with a corrupt record to the chart whole so it is rejected, not plotted', () => {
    const corruptCarryIn = [
      { date: '2026-01-01', balance: Number.NaN },
      { date: '2026-04-01', balance: 300 },
    ]
    expect(accountHistoryInWindow(corruptCarryIn, '2026-03-01')).toBe(corruptCarryIn)
  })

  it('uses two date ticks on a 320 phone plot, three at 375, and five on desktop', () => {
    expect(accountHistoryMaxDateTicks(286)).toBe(2)
    expect(accountHistoryMaxDateTicks(320)).toBe(3)
    expect(accountHistoryMaxDateTicks(341)).toBe(3)
    expect(accountHistoryMaxDateTicks(375)).toBe(3)
    expect(accountHistoryMaxDateTicks(419)).toBe(3)
    expect(accountHistoryMaxDateTicks(480)).toBe(5)
    expect(accountHistoryMaxDateTicks(0)).toBe(2)
    expect(accountHistoryMaxDateTicks(Number.NaN)).toBe(2)
  })
})
