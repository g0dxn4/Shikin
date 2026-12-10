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
import { readReportingRepayments } from '../dated-reporting-read'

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

it('treats a fully linked card payment as a transfer and ignores unlinked spending', async () => {
  expect(await readReportingRepayments('2025-01-01', '2026-01-20')).toEqual({
    linkedIds: new Set(['payment']),
    ambiguousIds: new Set(),
  })
})

it('reports a card payment linked for only part of its amount as ambiguous, not as a transfer', async () => {
  state.db!.exec(`UPDATE card_statement_payment_links SET amount = 10000`)

  expect(await readReportingRepayments('2025-01-01', '2026-01-20')).toEqual({
    linkedIds: new Set(),
    ambiguousIds: new Set(['payment']),
  })
})

it('reads nothing and writes nothing when no main currency is configured', async () => {
  state.db!.exec(`DELETE FROM settings WHERE key = 'main_currency'`)
  const before = state.db!.prepare('SELECT count(*) AS n FROM transactions').get()

  expect(await readReportingRepayments('2025-01-01', '2026-01-20')).toEqual({
    linkedIds: new Set(),
    ambiguousIds: new Set(),
  })
  expect(state.db!.prepare('SELECT count(*) AS n FROM transactions').get()).toEqual(before)
})
