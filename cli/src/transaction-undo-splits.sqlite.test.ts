// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { parseToolInput } from './tool-input.js'

const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db!.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => state.db!.transaction(fn).immediate(),
}))
import { deleteTransaction, updateTransaction } from './tools/transactions.js'
import { correctTransactionMetadata } from './transaction-corrections.js'
import { undo } from './tools/undo.js'
import type { ToolDefinition } from './tools/shared.js'

const run = (tool: ToolDefinition, input: Record<string, unknown>) =>
  tool.execute(parseToolInput(tool.schema, input))
const row = (id: string) =>
  state.db!.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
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
const undoAudit = (action: string) => {
  const { id } = state
    .db!.prepare("SELECT id FROM audit_log WHERE entity = 'transaction' AND action = ?")
    .get(action) as { id: string }
  return run(undo, { auditId: id, apply: true })
}

beforeEach(() => {
  state.db = new Database(':memory:')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO accounts (id,name,type,currency,balance,is_archived) VALUES ('a','Checking','checking','USD',700,0);
    INSERT INTO categories (id,name,type) VALUES ('food','Undo food','expense'),('fun','Undo fun','expense');
    INSERT INTO subcategories (id,category_id,name) VALUES ('lunch','food','Lunch'),('movies','fun','Movies');
    INSERT INTO transactions (id,account_id,category_id,subcategory_id,type,amount,currency,description,notes,date,status)
      VALUES ('t','a','food','lunch','expense',300,'USD','Night out','kept','2026-01-01','posted');
    INSERT INTO transaction_splits (id,transaction_id,category_id,subcategory_id,amount,notes,created_at) VALUES
      ('s1','t','food','lunch',100,'dinner','2026-01-01T10:00:00.000Z'),
      ('s2','t','fun','movies',200,NULL,'2026-01-01T11:00:00.000Z');
  `)
})
afterEach(() => state.db?.close())

describe('CLI undo restores subcategories and split parts of CLI entries', () => {
  it('recreates a deleted split transaction, its subcategory and every part exactly', async () => {
    const before = ledgerDump()
    expect(await run(deleteTransaction, { transactionId: 't', apply: true })).toMatchObject({
      success: true,
    })
    expect(dump('transaction_splits')).toEqual([])
    expect(dump('accounts')[0]).toMatchObject({ balance: 1000 })

    const preview = await run(undo, {
      auditId: (state.db!.prepare('SELECT id FROM audit_log').get() as { id: string }).id,
    })
    expect(preview).toMatchObject({
      dryRun: true,
      wouldUndo: { afterUndo: { subcategoryId: 'lunch', splits: [{ id: 's1' }, { id: 's2' }] } },
    })
    expect(await undoAudit('delete')).toMatchObject({ success: true })
    expect(ledgerDump()).toEqual(before)
  })

  it('refuses, writing nothing, when a restored subcategory no longer exists', async () => {
    await run(deleteTransaction, { transactionId: 't', apply: true })
    state.db!.exec("DELETE FROM subcategories WHERE id = 'movies'")
    const bytes = state.db!.serialize()

    expect(await undoAudit('delete')).toMatchObject({
      success: false,
      reason: 'undo_restore_conflict',
      message: expect.stringContaining('Subcategory movies no longer exists'),
    })
    expect(state.db!.serialize().equals(bytes)).toBe(true)
  })

  it('restores the subcategory a category change cleared', async () => {
    state.db!.exec("DELETE FROM transaction_splits WHERE transaction_id = 't'")
    const before = ledgerDump()
    // An amount change keeps this on the audited update path; metadata-only edits are not undoable.
    expect(
      await run(updateTransaction, { transactionId: 't', amount: 5, category: 'fun' })
    ).toMatchObject({
      success: true,
    })
    expect(row('t')).toMatchObject({ category_id: 'fun', subcategory_id: null })

    expect(await undoAudit('update')).toMatchObject({ success: true })
    expect(ledgerDump()).toEqual(before)
  })

  it('undoes an old-shape update audit without a subcategory as before', async () => {
    state.db!.exec("DELETE FROM transaction_splits WHERE transaction_id = 't'")
    await run(updateTransaction, { transactionId: 't', amount: 5, category: 'fun' })
    state.db!.exec(
      "UPDATE audit_log SET before_json = json_remove(before_json, '$.transaction.subcategoryId'), after_json = json_remove(after_json, '$.transaction.subcategoryId')"
    )

    expect(await undoAudit('update')).toMatchObject({ success: true })
    expect(row('t')).toMatchObject({ category_id: 'food', subcategory_id: null })
  })
})

it('tells correct-transaction-metadata callers how to drop a stale subcategory', async () => {
  state.db!.exec("DELETE FROM transaction_splits WHERE transaction_id = 't'")
  const bytes = state.db!.serialize()
  await expect(
    run(correctTransactionMetadata, { transactionId: 't', categoryId: 'fun' })
  ).rejects.toThrow(
    'Subcategory must belong to the selected category. Pass clearSubcategory to remove the old subcategory.'
  )
  expect(state.db!.serialize().equals(bytes)).toBe(true)
})
