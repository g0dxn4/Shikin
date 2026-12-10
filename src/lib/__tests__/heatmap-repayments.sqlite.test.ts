// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'

const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
vi.mock('@/lib/database', () => {
  const query = async (sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params)
  return {
    query,
    execute: vi.fn(),
    withTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.db!.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn({ query, execute: vi.fn() })
        state.db!.exec('COMMIT')
        return result
      } catch (error) {
        state.db!.exec('ROLLBACK')
        throw error
      }
    },
  }
})
import { aggregateHeatmapSpending, fetchHeatmapLedgerRows } from '../spending-heatmap'

const context = { mainCurrency: 'MXN', manualRates: [], today: '2026-01-20' }

async function readHeatmap() {
  const { rows, ambiguousIds } = await fetchHeatmapLedgerRows('2026-01-01', '2026-01-20')
  return { rows, aggregation: aggregateHeatmapSpending(rows, context, { ambiguousIds }) }
}

beforeEach(() => {
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO accounts (id,name,type,currency) VALUES ('bank','Bank','checking','MXN'),('card','Card','credit_card','MXN');
    INSERT OR REPLACE INTO settings (key,value) VALUES ('main_currency','MXN');
    INSERT INTO transactions (id,account_id,type,amount,currency,date,description) VALUES
      ('payment','bank','expense',25000,'MXN','2026-01-10','Card payment'),
      ('groceries','bank','expense',9000,'MXN','2026-01-11','Groceries');
    INSERT INTO credit_card_statements (id,account_id,statement_end_date,due_date,statement_balance,currency) VALUES ('statement','card','2026-01-05','2026-01-25',25000,'MXN');
    INSERT INTO card_statement_payment_links (id,statement_id,transaction_id,original_statement_id,original_transaction_id,amount,mode) VALUES ('link','statement','payment','statement','payment',25000,'apply_to_unpaid');
  `)
})
afterEach(() => state.db?.close())

it('leaves a fully linked card payment out of the heatmap and still counts everything else', async () => {
  const { rows, aggregation } = await readHeatmap()

  expect(rows.map((row) => row.id)).toEqual(['groceries'])
  expect(aggregation).toMatchObject({ complete: true, totalSpent: 9000 })
})

it('withholds the whole range when a card payment is linked for only part of its amount', async () => {
  state.db!.exec(`UPDATE card_statement_payment_links SET amount = 10000`)

  const { rows, aggregation } = await readHeatmap()

  // The payment is read so the heatmap can say it is unresolved; it is never spending.
  expect(rows.map((row) => row.id)).toEqual(['payment', 'groceries'])
  expect(aggregation).toMatchObject({
    complete: false,
    reason: 'ambiguous_repayment',
    totalSpent: null,
    dailyTotals: new Map(),
    eligibleTransactions: [],
  })
  expect(aggregation.evidence.knownTotalCentavos).toBe(9000)
})

it('keeps linked payments out when no main currency is configured', async () => {
  state.db!.exec(`DELETE FROM settings WHERE key = 'main_currency'`)

  const { rows } = await readHeatmap()

  expect(rows.map((row) => row.id)).toEqual(['groceries'])
})
