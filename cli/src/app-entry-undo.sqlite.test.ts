// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { undo } from './tools/undo.js'
// @ts-expect-error CLI tsconfig has no '@' alias; Vitest resolves it.
import { useTransactionStore } from '@/stores/transaction-store'

// The app store and CLI undo share one SQLite ledger: the app writes `?`, the CLI `$N`.
const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db!.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => state.db!.transaction(fn).immediate(),
}))
vi.mock('@/lib/database', () => {
  const query = async (sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params)
  const execute = async (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db!.prepare(sql).run(...params).changes,
  })
  return {
    query,
    execute,
    withTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.db!.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn({ query, execute })
        state.db!.exec('COMMIT')
        return result
      } catch (error) {
        state.db!.exec('ROLLBACK')
        throw error
      }
    },
  }
})
vi.mock('@/stores/account-store', () => ({
  useAccountStore: { getState: () => ({ fetch: async () => {} }) },
}))
vi.mock('@/lib/auto-categorize', () => ({ learnFromTransaction: async () => {} }))

const store = () => useTransactionStore.getState()
const form = {
  amount: 1,
  type: 'expense',
  description: 'Lunch',
  categoryId: 'food',
  accountId: 'a',
  transferToAccountId: null,
  currency: 'USD',
  date: '2026-01-02',
  notes: null,
}
const balance = (id: string) =>
  (state.db!.prepare('SELECT balance FROM accounts WHERE id = ?').get(id) as { balance: number })
    .balance
const row = (id: string) =>
  state.db!.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
const onlyTransactionId = () => {
  const ids = state.db!.prepare('SELECT id FROM transactions').pluck().all() as string[]
  expect(ids).toHaveLength(1)
  return ids[0]
}
const auditId = (entityId: string, action: string) =>
  (
    state
      .db!.prepare(
        "SELECT id FROM audit_log WHERE entity = 'transaction' AND entity_id = ? AND action = ? AND source = 'frontend-transaction'"
      )
      .get(entityId, action) as { id: string }
  ).id

beforeEach(() => {
  state.db = new Database(':memory:')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO accounts (id,name,type,currency,balance,is_archived) VALUES
      ('a','Checking','checking','USD',1000,0),
      ('b','Savings','checking','USD',0,0);
    INSERT INTO categories (id,name,type) VALUES ('food','Undo food','expense');
  `)
})
afterEach(() => state.db?.close())

describe('CLI undo reverses app entries', () => {
  it('undoes an app-created entry and restores the balance exactly', async () => {
    await store().add({ ...form, amount: 12.34 }, { skipRefresh: true })
    const id = onlyTransactionId()
    expect(balance('a')).toBe(1000 - 1234)

    expect(await undo.execute({ auditId: auditId(id, 'create'), apply: true })).toMatchObject({
      success: true,
    })
    expect(row(id)).toBeUndefined()
    expect(balance('a')).toBe(1000)
  })

  it('undoes an app-deleted transfer and restores both balances exactly', async () => {
    await store().add(
      {
        ...form,
        type: 'transfer',
        categoryId: null,
        transferToAccountId: 'b',
        amount: 2.5,
        notes: 'kept',
      },
      { skipRefresh: true }
    )
    const id = onlyTransactionId()
    const stored = row(id)!
    await store().remove(id)
    expect([balance('a'), balance('b')]).toEqual([1000, 0])

    expect(await undo.execute({ auditId: auditId(id, 'delete'), apply: true })).toMatchObject({
      success: true,
    })
    expect(row(id)).toMatchObject({
      account_id: 'a',
      transfer_to_account_id: 'b',
      type: 'transfer',
      amount: 250,
      currency: 'USD',
      description: stored.description,
      notes: 'kept',
      date: stored.date,
      status: 'posted',
    })
    expect([balance('a'), balance('b')]).toEqual([750, 250])
  })

  it('undoes an app edit and restores the amount, date and balance exactly', async () => {
    state.db!.exec(
      "INSERT INTO transactions (id,account_id,category_id,type,amount,currency,description,date,status) VALUES ('t','a','food','expense',100,'USD','Old','2026-01-01','posted'); UPDATE accounts SET balance = 900 WHERE id = 'a'"
    )
    await store().update('t', { ...form, description: 'New', date: '2026-01-03', amount: 7 })
    expect(balance('a')).toBe(300)

    expect(await undo.execute({ auditId: auditId('t', 'update'), apply: true })).toMatchObject({
      success: true,
    })
    expect(row('t')).toMatchObject({ amount: 100, date: '2026-01-01', description: 'Old' })
    expect(balance('a')).toBe(900)
  })
})
