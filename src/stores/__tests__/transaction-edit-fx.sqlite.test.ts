// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'
import type { TransactionClient } from '@/lib/database'
import { previewTransactionFxInput } from '@/lib/transaction-fx'
import { useTransactionStore } from '../transaction-store'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('@/lib/database', () => {
  const prepare = (sql: string) => state.db.prepare(sql.replace(/\$\d+/g, '?'))
  const tx: TransactionClient = {
    query: async <T>(sql: string, params: unknown[] = []) => prepare(sql).all(...params) as T[],
    execute: async (sql, params = []) => {
      const result = prepare(sql).run(...params)
      return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
    },
  }
  return {
    ...tx,
    withTransaction: async <T>(fn: (client: TransactionClient) => Promise<T>) => {
      state.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn(tx)
        state.db.exec('COMMIT')
        return result
      } catch (error) {
        state.db.exec('ROLLBACK')
        throw error
      }
    },
  }
})

const form = {
  amount: 10,
  inputCurrency: 'EUR',
  type: 'expense' as const,
  description: 'Lunch',
  categoryId: null,
  accountId: 'a',
  transferToAccountId: null,
  currency: 'MXN',
  date: '2026-09-14',
  notes: null,
}

const preview = () =>
  previewTransactionFxInput({
    inputAmountCentavos: 1000,
    inputCurrency: form.inputCurrency,
    accountId: form.accountId,
    transactionDate: form.date,
    transactionType: form.type,
  })

const readLedger = () => ({
  amount: state.db.prepare('SELECT amount FROM transactions WHERE id = ?').pluck().get('t'),
  balance: state.db.prepare('SELECT balance FROM accounts WHERE id = ?').pluck().get('a'),
  evidence: state.db
    .prepare(
      `SELECT input_amount_centavos, input_currency, account_amount_centavos, rate_id
       FROM transaction_fx_evidence WHERE transaction_id = ?`
    )
    .all('t'),
})

beforeEach(() => {
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO accounts (id, name, type, currency, balance)
      VALUES ('a', 'Checking', 'checking', 'MXN', -1000);
    INSERT INTO settings (key, value) VALUES ('main_currency', 'MXN');
    INSERT INTO manual_exchange_rates
      (id, from_currency, to_currency, rate_decimal, effective_from, created_at)
      VALUES ('r', 'EUR', 'MXN', '17', '2026-01-01', '2026-01-01T00:00:00Z');
    INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
      VALUES ('t', 'a', 'expense', 1000, 'MXN', 'Lunch', '2026-09-14');
  `)
})

afterEach(() => state.db.close())

it('applies an accepted denomination-only edit to a native expense', async () => {
  const accepted = await preview()
  await useTransactionStore.getState().update('t', {
    ...form,
    fxAcceptanceGuard: accepted.acceptanceGuard,
  })

  expect(readLedger()).toEqual({
    amount: 17000,
    balance: -17000,
    evidence: [
      {
        input_amount_centavos: 1000,
        input_currency: 'EUR',
        account_amount_centavos: 17000,
        rate_id: 'r',
      },
    ],
  })
})

it('rejects a stale acceptance for a denomination-only edit without changing the ledger', async () => {
  const accepted = await preview()
  state.db.exec(`
    INSERT INTO manual_exchange_rates
      (id, from_currency, to_currency, rate_decimal, effective_from, created_at)
      VALUES ('new-r', 'EUR', 'MXN', '18', '2026-09-10', '2026-09-10T00:00:00Z');
  `)

  await expect(
    useTransactionStore
      .getState()
      .update('t', { ...form, fxAcceptanceGuard: accepted.acceptanceGuard })
  ).rejects.toThrow(/stale/)
  expect(readLedger()).toEqual({ amount: 1000, balance: -1000, evidence: [] })
})
