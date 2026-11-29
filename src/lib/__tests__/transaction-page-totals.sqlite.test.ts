// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import type { TransactionClient } from '@/lib/database'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema.js'

const databaseState = vi.hoisted(() => ({ db: null as Database.Database | null, begins: 0 }))

vi.mock('@/lib/database', () => {
  // Mirrors the browser data server: each `$n` becomes `?`, so values must follow textual order.
  const run = async <Row>(sql: string, values: unknown[] = []) =>
    databaseState.db!.prepare(sql.replace(/\$\d+/g, '?')).all(...values) as Row[]
  return {
    query: run,
    withTransaction: async <T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T> => {
      const db = databaseState.db!
      databaseState.begins += 1
      db.exec('BEGIN')
      try {
        const result = await fn({
          query: run,
          execute: async () => ({ rowsAffected: 0, lastInsertId: 0 }),
        })
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
})

import {
  queryTransactionDailyTotals,
  queryTransactionPage,
  type TransactionPageRequest,
} from '../transaction-query'

let db: Database.Database
let sequence = 0

interface Seed {
  id?: string
  type?: 'expense' | 'income' | 'transfer'
  amount?: number | string
  currency?: string
  date?: string
  status?: string
  category?: string | null
  account?: string
  description?: string
  ledgerTreatment?: string
  reportingTreatment?: string
  kind?: string
  archived?: number
  transferTo?: string | null
}

function seed(input: Seed = {}): string {
  const id = input.id ?? `tx-${String(++sequence).padStart(4, '0')}`
  db.prepare(
    `INSERT INTO transactions
       (id, account_id, category_id, type, amount, currency, description, date, status,
        ledger_treatment, reporting_treatment, transaction_kind, is_archived, transfer_to_account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.account ?? 'bank',
    input.category === undefined ? 'food' : input.category,
    input.type ?? 'expense',
    input.amount ?? 100,
    input.currency ?? 'USD',
    input.description ?? `Record ${id}`,
    input.date ?? '2026-03-10',
    input.status ?? 'posted',
    input.ledgerTreatment ?? 'normal',
    input.reportingTreatment ?? 'normal',
    input.kind ?? 'standard',
    input.archived ?? 0,
    input.transferTo ?? null
  )
  return id
}

function split(transactionId: string, category: string, amount: number | string): void {
  db.prepare(
    'INSERT INTO transaction_splits (id, transaction_id, category_id, amount) VALUES (?, ?, ?, ?)'
  ).run(`split-${++sequence}`, transactionId, category, amount)
}

const read = (request: TransactionPageRequest = {}) => queryTransactionPage(request)

beforeEach(() => {
  sequence = 0
  databaseState.begins = 0
  db = new Database(':memory:')
  databaseState.db = db
  runHostedTestMigrations(db)
  db.exec(`
    INSERT INTO accounts (id, name, type, currency, balance, account_mode, is_archived)
    VALUES ('bank', 'Checking', 'checking', 'USD', 0, 'transactional', 0),
           ('euro', 'Euro account', 'checking', 'EUR', 0, 'transactional', 0),
           ('card', 'Card', 'credit_card', 'USD', 0, 'transactional', 0);
    INSERT INTO categories (id, name, type)
    VALUES ('food', 'Food', 'expense'), ('fun', 'Fun', 'expense'), ('pay', 'Pay', 'income');
  `)
})

afterEach(() => {
  databaseState.db = null
  db.close()
})

describe('transaction page totals on real SQLite', () => {
  it('sums every matching row across more than 100 matches, not just the visible page', async () => {
    for (let index = 0; index < 130; index += 1) {
      seed({ amount: 100 + index, date: `2026-03-${String((index % 28) + 1).padStart(2, '0')}` })
    }
    seed({ type: 'income', category: 'pay', amount: 5000 })

    const page = await read({ pageSize: 25, page: 6, type: 'expense' })

    expect(page.total).toBe(130)
    expect(page.rows).toHaveLength(5)
    expect(page.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 130 * 100 + (129 * 130) / 2 }],
    })
    expect(page.money.income).toEqual({ complete: true, amounts: [] })

    const unfiltered = await read({ pageSize: 100 })
    expect(unfiltered.total).toBe(131)
    expect(unfiltered.rows).toHaveLength(100)
    expect(unfiltered.money.income).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 5000 }],
    })
    expect(databaseState.begins).toBe(2)
  })

  it('pages same-day ties in a stable order without duplicates or gaps', async () => {
    for (let index = 0; index < 60; index += 1)
      seed({ id: `tie-${String(index).padStart(3, '0')}` })
    for (const [sort, direction] of [
      ['date', 'desc'],
      ['date', 'asc'],
      ['amount', 'desc'],
    ] as const) {
      const ids: string[] = []
      for (const page of [1, 2, 3]) {
        ids.push(...(await read({ sort, direction, page, pageSize: 25 })).rows.map((r) => r.id))
      }
      expect(ids).toHaveLength(60)
      expect(ids).toEqual(
        Array.from({ length: 60 }, (_, index) => `tie-${String(index).padStart(3, '0')}`)
      )
    }
  })

  it('counts a split parent once and sums only allocations matching the category filter', async () => {
    const parent = seed({ amount: 1000, category: 'food' })
    split(parent, 'food', 300)
    split(parent, 'food', 200)
    split(parent, 'fun', 500)
    seed({ amount: 250, category: 'food' })
    seed({ amount: 900, category: 'fun' })

    const food = await read({ category: 'food' })
    expect(food.total).toBe(2)
    expect(food.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 750 }],
    })

    const fun = await read({
      category: 'fun',
      search: 'record',
      dateFrom: '2026-03-01',
      dateTo: '2026-03-31',
    })
    expect(fun.total).toBe(2)
    expect(fun.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 1400 }],
    })

    const everything = await read()
    expect(everything.total).toBe(3)
    expect(everything.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 2150 }],
    })
  })

  it('groups native currencies without mixing and marks unknown currency incomplete per direction', async () => {
    seed({ amount: 1000, currency: 'USD' })
    seed({ amount: 2500, currency: 'EUR' })
    seed({ amount: 700, currency: 'USD' })
    seed({ type: 'income', category: 'pay', amount: 9000, currency: 'EUR' })

    const mixed = await read()
    expect(mixed.money.spending).toEqual({
      complete: true,
      amounts: [
        { currency: 'EUR', centavos: 2500 },
        { currency: 'USD', centavos: 1700 },
      ],
    })
    expect(mixed.money.income).toEqual({
      complete: true,
      amounts: [{ currency: 'EUR', centavos: 9000 }],
    })

    for (const unknown of ['', '   ', 'U$D', 'USDT']) {
      db.prepare("UPDATE transactions SET currency = ? WHERE description = 'Record tx-0001'").run(
        unknown
      )
      const page = await read()
      expect(page.money.spending).toEqual({ complete: false, reason: 'currency' })
      expect(page.money.income.complete).toBe(true)
      expect(page.rows).toHaveLength(4)
    }
  })

  it('withholds totals for invalid allocations, unsafe centavos and overflow without hiding rows', async () => {
    const good = seed({ amount: 500 })
    const parent = seed({ amount: 1000 })
    split(parent, 'food', 400)
    split(parent, 'fun', 500)

    let page = await read()
    expect(page.money.spending).toEqual({ complete: false, reason: 'allocation' })
    expect(page.rows.map((row) => row.id).sort()).toEqual([good, parent].sort())

    db.exec("UPDATE transaction_splits SET amount = 600 WHERE category_id = 'fun'")
    page = await read()
    expect(page.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 1500 }],
    })
    // The category filter must still refuse a parent whose complete allocation is invalid.
    db.exec("UPDATE transaction_splits SET amount = 599 WHERE category_id = 'fun'")
    expect((await read({ category: 'food' })).money.spending).toEqual({
      complete: false,
      reason: 'allocation',
    })
    db.exec("UPDATE transaction_splits SET amount = 600 WHERE category_id = 'fun'")

    for (const bad of ['not-centavos', 9007199254740992, -5]) {
      db.prepare('UPDATE transactions SET amount = ? WHERE id = ?').run(bad, good)
      page = await read()
      expect(page.money.spending).toEqual({ complete: false, reason: 'allocation' })
      expect(page.rows).toHaveLength(2)
    }

    db.prepare('UPDATE transactions SET amount = ? WHERE id = ?').run(Number.MAX_SAFE_INTEGER, good)
    db.prepare('DELETE FROM transaction_splits').run()
    db.prepare('UPDATE transactions SET amount = ? WHERE id = ?').run(
      Number.MAX_SAFE_INTEGER,
      parent
    )
    page = await read()
    expect(page.money.spending).toEqual({ complete: false, reason: 'overflow' })
    expect(page.money.income).toEqual({ complete: true, amounts: [] })
    expect(page.rows).toHaveLength(2)
  })

  it('keeps income and spending validation independent', async () => {
    seed({ amount: 400 })
    seed({ type: 'income', category: 'pay', amount: 'broken' })

    const page = await read()
    expect(page.money.income).toEqual({ complete: false, reason: 'allocation' })
    expect(page.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 400 }],
    })
  })

  it('counts pending, staged, transfer, bridge and excluded records without making them cash flow', async () => {
    seed({ amount: 100 })
    seed({ amount: 200, status: 'cleared' })
    seed({ amount: 300, status: 'pending' })
    seed({ amount: 400, ledgerTreatment: 'staged_no_balance_impact' })
    seed({ type: 'transfer', category: null, amount: 500, transferTo: 'euro' })
    seed({ amount: 600, kind: 'reconciliation_bridge' })
    seed({ amount: 700, kind: 'archived_transfer_mirror' })
    seed({ amount: 800, reportingTreatment: 'exclude_from_cashflow' })
    seed({ amount: 900, archived: 1 })

    const page = await read()
    expect(page.total).toBe(8)
    expect(page.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 300 }],
    })
    expect(page.reviewCounts.pending).toBe(1)
    expect(page.reviewCounts.staged).toBe(1)

    const pending = await read({ reviewReason: 'pending' })
    expect(pending.total).toBe(1)
    expect(pending.money.spending).toEqual({ complete: true, amounts: [] })

    const transfers = await read({ type: 'transfer', account: 'euro' })
    expect(transfers.total).toBe(1)
    expect(transfers.money).toEqual({
      income: { complete: true, amounts: [] },
      spending: { complete: true, amounts: [] },
    })
  })

  it('excludes only transactions with an active card statement link', async () => {
    db.exec(`
      INSERT INTO credit_card_statements (id, account_id, statement_end_date, due_date, statement_balance, currency)
      VALUES ('statement', 'card', '2026-02-28', '2026-03-15', 5000, 'USD');
    `)
    const linked = seed({ amount: 1000 })
    const voided = seed({ amount: 2000 })
    seed({ amount: 3000 })
    db.prepare(
      `INSERT INTO card_statement_payment_links
         (id, original_statement_id, original_transaction_id, statement_id, transaction_id, amount, mode)
       VALUES ('active-link', 'statement', ?, 'statement', ?, 1000, 'attribute_existing')`
    ).run(linked, linked)
    db.prepare(
      `INSERT INTO card_statement_payment_links
         (id, original_statement_id, original_transaction_id, statement_id, transaction_id, amount, mode, voided_at)
       VALUES ('voided-link', 'statement', ?, NULL, ?, 2000, 'attribute_existing', '2026-03-12T00:00:00Z')`
    ).run(voided, voided)

    const page = await read()
    expect(page.total).toBe(3)
    expect(page.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 5000 }],
    })
  })

  it('reports an empty scope as zero records with no invented currency', async () => {
    seed({ amount: 100 })
    const page = await read({ search: 'no such record' })
    expect(page.total).toBe(0)
    expect(page.rows).toEqual([])
    expect(page.money).toEqual({
      income: { complete: true, amounts: [] },
      spending: { complete: true, amounts: [] },
    })
  })
})

describe('transaction chart totals on real SQLite', () => {
  it('matches cash-flow totals and counts filtered parents once, including non-cash-flow rows', async () => {
    const parent = seed({ amount: 1000, date: '2026-03-01' })
    split(parent, 'food', 300)
    split(parent, 'food', 200)
    split(parent, 'fun', 500)
    seed({ amount: 250, currency: ' eur ', account: 'euro', date: '2026-03-02' })
    seed({ type: 'income', amount: 600, status: 'cleared', date: '2026-03-02' })
    seed({ amount: 900, category: 'fun' })
    seed({ amount: 200, status: 'pending', date: '2026-03-01' })
    seed({ amount: 200, ledgerTreatment: 'staged_no_balance_impact', date: '2026-03-01' })
    seed({ amount: 200, kind: 'reconciliation_bridge', date: '2026-03-01' })
    seed({ amount: 200, archived: 1, date: '2026-03-01' })
    seed({ type: 'transfer', category: null, transferTo: 'euro', date: '2026-03-01' })
    const repayment = seed({ amount: 300, date: '2026-03-02' })
    db.exec(`
      INSERT INTO credit_card_statements (id, account_id, statement_end_date, due_date, statement_balance, currency)
      VALUES ('statement', 'card', '2026-02-28', '2026-03-15', 300, 'USD');
    `)
    db.prepare(
      `INSERT INTO card_statement_payment_links
         (id, original_statement_id, original_transaction_id, statement_id, transaction_id, amount, mode)
       VALUES ('active-link', 'statement', ?, 'statement', ?, 300, 'attribute_existing')`
    ).run(repayment, repayment)

    for (const category of ['all', 'food']) {
      const scope = { category, dateFrom: '2026-03-01', dateTo: '2026-03-31', search: 'record' }
      const chart = await queryTransactionDailyTotals(scope)
      const page = await read({ ...scope, page: 3, sort: 'amount' })
      expect(chart.granularity).toBe('day')
      expect(chart.matching).toEqual([
        { date: '2026-03-01', value: category === 'food' ? 4 : 5 },
        { date: '2026-03-02', value: 3 },
        ...(category === 'food' ? [] : [{ date: '2026-03-10', value: 1 }]),
      ])
      expect(chart.matching.reduce((sum, point) => sum + point.value, 0)).toBe(page.total)
      for (const tab of ['income', 'spending'] as const) {
        const series = chart[tab]
        expect(series.complete).toBe(true)
        if (!series.complete) throw new Error('Expected complete series')
        expect({
          complete: true,
          amounts: series.byCurrency.map(({ currency, points }) => ({
            currency,
            centavos: points.reduce((sum, point) => sum + point.value, 0),
          })),
        }).toEqual(page.money[tab])
      }
      if (category === 'food') {
        expect(chart.spending).toEqual({
          complete: true,
          byCurrency: [
            { currency: 'EUR', points: [{ date: '2026-03-02', value: 250 }] },
            { currency: 'USD', points: [{ date: '2026-03-01', value: 500 }] },
          ],
        })
      }
    }
  })

  it('keeps 92 inclusive days daily, and longer or unbounded scopes monthly', async () => {
    seed({ date: '2026-01-02' })
    seed({ date: '2026-01-30' })
    seed({ date: '2026-04-02' })
    const exactly = await queryTransactionDailyTotals({
      dateFrom: '2026-01-01',
      dateTo: '2026-04-02',
    })
    expect(exactly.granularity).toBe('day')
    for (const scope of [{}, { dateFrom: '2026-01-01', dateTo: '2026-04-03' }]) {
      const chart = await queryTransactionDailyTotals(scope)
      expect(chart.granularity).toBe('month')
      expect(chart.matching).toEqual([
        { date: '2026-01-01', value: 2 },
        { date: '2026-04-01', value: 1 },
      ])
    }
  })

  it('reports currency, whole-allocation and cross-day overflow failures independently of counts and income', async () => {
    const brokenCurrency = seed({ currency: 'U$D', date: '2026-03-01' })
    const parent = seed({ amount: 1000, date: '2026-03-02' })
    split(parent, 'food', 500)
    split(parent, 'fun', 499)
    seed({ type: 'income', amount: 100, date: '2026-03-03' })
    const scope = { category: 'food', dateFrom: '2026-03-01', dateTo: '2026-03-31' }

    for (const reason of ['currency', 'allocation', 'overflow'] as const) {
      if (reason === 'allocation')
        db.prepare("UPDATE transactions SET currency='USD' WHERE id = ?").run(brokenCurrency)
      if (reason === 'overflow') {
        db.exec('DELETE FROM transaction_splits')
        db.prepare("UPDATE transactions SET amount = ? WHERE type = 'expense'").run(
          Number.MAX_SAFE_INTEGER
        )
      }
      const chart = await queryTransactionDailyTotals(scope)
      expect(chart.spending).toEqual({ complete: false, reason })
      expect(chart.spending).toEqual((await read(scope)).money.spending)
      expect(chart.matching).toHaveLength(3)
      expect(chart.income).toEqual({
        complete: true,
        byCurrency: [{ currency: 'USD', points: [{ date: '2026-03-03', value: 100 }] }],
      })
    }
  })
})
