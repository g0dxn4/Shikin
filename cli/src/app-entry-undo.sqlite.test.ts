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

// Undo recreates the row itself; its timestamps (created_at, updated_at) are written fresh.
const dump = (table: string, fresh: string[] = []) =>
  (state.db!.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[]).map(
    (stored) => Object.fromEntries(Object.entries(stored).filter(([key]) => !fresh.includes(key)))
  )
const ledgerDump = () => ({
  transactions: dump('transactions', ['created_at', 'updated_at']),
  transaction_splits: dump('transaction_splits'),
  balances: dump('accounts').map(({ id, balance }) => ({ id, balance })),
})
const undoAudit = (entityId: string, action: string) =>
  undo.execute({ auditId: auditId(entityId, action), apply: true })

describe('CLI undo restores subcategories and split parts of app entries', () => {
  beforeEach(() => {
    state.db!.exec(`
      INSERT INTO categories (id,name,type) VALUES ('fun','Undo fun','expense');
      INSERT INTO subcategories (id,category_id,name) VALUES
        ('lunch','food','Lunch'),('movies','fun','Movies');
      INSERT INTO transactions (id,account_id,category_id,subcategory_id,type,amount,currency,description,notes,date,status)
        VALUES ('t','a','food','lunch','expense',300,'USD','Night out','kept','2026-01-01','posted');
      INSERT INTO transaction_splits (id,transaction_id,category_id,subcategory_id,amount,notes,created_at) VALUES
        ('s1','t','food','lunch',100,'dinner','2026-01-01T10:00:00.000Z'),
        ('s2','t','fun','movies',200,NULL,'2026-01-01T11:00:00.000Z');
      UPDATE accounts SET balance = 700 WHERE id = 'a';
    `)
  })

  it('recreates a deleted split entry, its subcategory and every part exactly', async () => {
    const before = ledgerDump()
    await store().remove('t')
    expect(dump('transaction_splits')).toEqual([])
    expect(balance('a')).toBe(1000)

    expect(await undoAudit('t', 'delete')).toMatchObject({ success: true })
    expect(ledgerDump()).toEqual(before)
  })

  it('refuses, writing nothing, when a split category no longer exists', async () => {
    await store().remove('t')
    state.db!.exec(
      "DELETE FROM subcategories WHERE id = 'movies'; DELETE FROM categories WHERE id = 'fun'"
    )
    const bytes = state.db!.serialize()

    expect(await undoAudit('t', 'delete')).toMatchObject({
      success: false,
      reason: 'undo_restore_conflict',
      message: expect.stringContaining('Split category fun no longer exists'),
    })
    expect(state.db!.serialize().equals(bytes)).toBe(true)
  })

  // Metadata-only edits are `correct-metadata` audits, which generic undo does not reverse.
  it('restores a subcategory that an app amount edit cleared', async () => {
    state.db!.exec("DELETE FROM transaction_splits WHERE transaction_id = 't'")
    const before = ledgerDump()
    await store().update(
      't',
      {
        ...form,
        amount: 5,
        description: 'Night out',
        notes: 'kept',
        date: '2026-01-01',
        subcategoryId: null,
      },
      { skipRefresh: true }
    )
    expect(row('t')).toMatchObject({ amount: 500, category_id: 'food', subcategory_id: null })

    expect(await undoAudit('t', 'update')).toMatchObject({ success: true })
    expect(ledgerDump()).toEqual(before)
  })

  it('undoes an old-shape delete audit without subcategory or parts as before', async () => {
    await store().remove('t')
    state.db!.exec(
      "UPDATE audit_log SET before_json = json_remove(before_json, '$.splits', '$.transaction.subcategoryId') WHERE entity_id = 't'"
    )

    expect(await undoAudit('t', 'delete')).toMatchObject({ success: true })
    expect(row('t')).toMatchObject({ category_id: 'food', subcategory_id: null, amount: 300 })
    expect(dump('transaction_splits')).toEqual([])
    expect(balance('a')).toBe(700)
  })
})
