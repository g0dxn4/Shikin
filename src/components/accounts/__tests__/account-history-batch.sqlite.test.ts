// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accountGroupHistory } from '@/lib/account-group-history'
import {
  buildAccountHistoryBatchQuery,
  groupAccountHistoryRows,
  type AccountHistoryRow,
} from '../account-history-batch'

let db: Database.Database

function read(ids: string[], start: string) {
  const built = buildAccountHistoryBatchQuery(ids, start)
  if (!built) throw new Error('no query')
  // Bind `$n` positionally, as the browser data server does.
  const rows = db.prepare(built.sql.replace(/\$\d+/g, '?')).all(...built.params)
  return groupAccountHistoryRows(rows as AccountHistoryRow[])
}

describe('account history batch against SQLite', () => {
  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE account_balance_history (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        date TEXT NOT NULL,
        balance INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX idx_account_balance_date ON account_balance_history(account_id, date);
    `)
    const insert = db.prepare(
      'INSERT INTO account_balance_history (id, account_id, date, balance) VALUES (?, ?, ?, ?)'
    )
    for (const [account, date, balance] of [
      ['a', '2025-12-31', 1000],
      ['a', '2026-01-31', 1500],
      ['a', '2026-03-20', 2000],
      ['a', '2026-05-01', 2500],
      ['b', '2026-04-15', 700],
      ['c', '2025-06-01', -300],
      ['other', '2025-01-01', 99],
    ] as const) {
      insert.run(`${account}-${date}`, account, date, balance)
    }
  })

  afterEach(() => db.close())

  it('returns the latest record before the window start, then every later record', () => {
    const series = read(['a', 'b', 'c'], '2026-03-01')
    expect(series.get('a')).toEqual([
      { date: '2026-01-31', balance: 1500 },
      { date: '2026-03-20', balance: 2000 },
      { date: '2026-05-01', balance: 2500 },
    ])
    // No record before the window: nothing is carried in or inferred.
    expect(series.get('b')).toEqual([{ date: '2026-04-15', balance: 700 }])
    // Only an old record: it is the carry-in and the only point.
    expect(series.get('c')).toEqual([{ date: '2025-06-01', balance: -300 }])
    expect(series.has('other')).toBe(false)
  })

  it('does not double-count a record dated exactly on the window start', () => {
    const series = read(['a'], '2026-03-20')
    expect(series.get('a')).toEqual([
      { date: '2026-01-31', balance: 1500 },
      { date: '2026-03-20', balance: 2000 },
      { date: '2026-05-01', balance: 2500 },
    ])
  })

  it('gives the group sum its opening evidence and marks a currency without it incomplete', () => {
    const window = { start: '2026-03-01', end: '2026-06-01' }
    const history = accountGroupHistory(
      [
        { id: 'a', currency: 'USD' },
        { id: 'c', currency: 'USD' },
        { id: 'b', currency: 'EUR' },
      ],
      read(['a', 'b', 'c'], window.start),
      window
    )
    const usd = history.find((entry) => entry.currency === 'USD')
    const eur = history.find((entry) => entry.currency === 'EUR')
    expect(usd?.complete).toBe(true)
    expect(usd?.complete && usd.points[0]).toEqual({ date: '2026-03-01', value: 1200 })
    expect(eur?.complete).toBe(false)
  })

  it('makes a corrupt in-window balance unavailable, never a flat line from the prior balance', () => {
    db.prepare(
      'INSERT INTO account_balance_history (id, account_id, date, balance) VALUES (?, ?, ?, ?)'
    ).run('a-corrupt', 'a', '2026-04-01', 10.5)
    const window = { start: '2026-03-01', end: '2026-06-01' }
    const series = read(['a'], window.start)
    expect(series.get('a')).toContainEqual({ date: '2026-04-01', balance: Number.NaN })
    expect(accountGroupHistory([{ id: 'a', currency: 'USD' }], series, window)).toEqual([
      { currency: 'USD', complete: false, reason: 'invalid' },
    ])
  })
})
