// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { parseStrictToolInput } from './tool-input.js'

const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db!.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => state.db!.transaction(fn).immediate(),
}))
import {
  createPlaceholderTransaction,
  deleteTransaction,
  resolvePlaceholderTransaction,
  splitPlaceholderTransaction,
  updateTransaction,
} from './tools/transactions.js'
import { currencyAndSplitTools } from './tools/currency-and-splits.js'
import { correctTransactionMetadata } from './transaction-corrections.js'
import { recurringTools } from './tools/recurring.js'
import { undo } from './tools/undo.js'
import type { ToolDefinition } from './tools/shared.js'

const run = (tool: ToolDefinition, input: Record<string, unknown>) =>
  tool.execute(parseStrictToolInput(tool.schema, input))
const row = (id: string) =>
  state.db!.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
// Undo preserves the original creation time; the update stamp records the restoration.
const dump = (table: string, fresh: string[] = []) =>
  (state.db!.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[]).map(
    (stored) => Object.fromEntries(Object.entries(stored).filter(([key]) => !fresh.includes(key)))
  )
const ledgerDump = () => ({
  transactions: dump('transactions', ['updated_at']),
  transaction_splits: dump('transaction_splits'),
  balances: dump('accounts').map(({ id, balance }) => ({ id, balance })),
})
const undoAudit = (action: string) => {
  const { id } = state
    .db!.prepare("SELECT id FROM audit_log WHERE entity = 'transaction' AND action = ?")
    .get(action) as { id: string }
  return run(undo, { auditId: id, apply: true })
}

async function createPlaceholder() {
  const created = await run(createPlaceholderTransaction, {
    accountId: 'a',
    amount: 12,
    description: 'Unknown charge',
    date: '2026-01-02',
  })
  expect(created).toMatchObject({ success: true })
  const { transaction } = created as { transaction: { id: string } }
  return transaction.id
}

beforeEach(() => {
  state.db = new Database(':memory:')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO accounts (id,name,type,currency,balance,is_archived) VALUES ('a','Checking','checking','USD',700,0);
    INSERT INTO categories (id,name,type) VALUES ('food','Undo food','expense'),('fun','Undo fun','expense');
    INSERT INTO subcategories (id,category_id,name) VALUES ('lunch','food','Lunch'),('movies','fun','Movies');
    INSERT INTO transactions (id,account_id,category_id,subcategory_id,type,amount,currency,description,notes,date,status,created_at)
      VALUES ('t','a','food','lunch','expense',300,'USD','Night out','kept','2026-01-01','posted','2001-01-01T01:00:00.001Z');
    INSERT INTO transaction_splits (id,transaction_id,category_id,subcategory_id,amount,notes,created_at) VALUES
      ('s1','t','food','lunch',100,'dinner','2026-01-01T10:00:00.000Z'),
      ('s2','t','fun','movies',200,NULL,'2026-01-01T11:00:00.000Z');
  `)
})
afterEach(() => state.db?.close())

describe('CLI undo restores subcategories and split parts of CLI entries', () => {
  it('records and undoes a padded transaction without affecting its neighbor', async () => {
    state.db!.exec(`INSERT INTO transactions (id,account_id,type,amount,currency,description,date,status)
      VALUES (' t ','a','expense',15,'USD','Other','2026-01-02','posted')`)
    const before = ledgerDump()
    const transactionId = ' t '
    expect(await run(deleteTransaction, { transactionId, apply: true })).toMatchObject({
      success: true,
    })
    expect(dump('audit_log')).toMatchObject([{ entity_id: transactionId }])
    expect(await run(undo, { transactionId, apply: true })).toMatchObject({ success: true })
    expect(ledgerDump()).toEqual(before)
  })

  it('rejects an older deletion whose audit key and saved transaction disagree', async () => {
    expect(await run(deleteTransaction, { transactionId: 't', apply: true })).toMatchObject({
      success: true,
    })
    state.db!.exec("UPDATE audit_log SET entity_id='other' WHERE action='delete'")
    const before = state.db!.serialize()
    for (const apply of [false, true]) {
      expect(await run(undo, { transactionId: 'other', apply })).toMatchObject({
        success: false,
        reason: 'unsupported_undo_snapshot',
      })
      expect(state.db!.serialize().equals(before)).toBe(true)
    }
  })

  it('restores the recurring marker and balance after deleting a generated bill', async () => {
    state.db!
      .exec(`INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, end_date, account_id)
      VALUES ('r', 'Rent', 150, 'USD', 'expense', 'daily', '2001-01-01', '2001-01-01', 'a')`)
    const materialize = recurringTools.find((tool) => tool.name === 'materialize-recurring')!
    expect(await run(materialize, {})).toMatchObject({ success: true, created: 1 })
    const transactionId = state
      .db!.prepare("SELECT id FROM transactions WHERE recurring_rule_id = 'r'")
      .pluck()
      .get()
    const before = ledgerDump()
    expect(await run(deleteTransaction, { transactionId, apply: true })).toMatchObject({
      success: true,
    })
    expect(dump('accounts')[0]).toMatchObject({ balance: 700 })
    expect(await undoAudit('delete')).toMatchObject({ success: true })
    expect(ledgerDump()).toEqual(before)
  })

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

describe('placeholder split and undo safety', () => {
  it('refuses partial undo of a placeholder split even with a dependent-write override', async () => {
    const transactionId = await createPlaceholder()
    expect(
      await run(splitPlaceholderTransaction, {
        transactionId,
        splits: [{ amount: 4 }, { amount: 8 }],
      })
    ).toMatchObject({ success: true })
    state.db!.exec("UPDATE audit_log SET created_at = '2026-01-02T00:00:00.000Z'")
    const { id: auditId } = state
      .db!.prepare("SELECT id FROM audit_log WHERE action = 'update'")
      .get() as {
      id: string
    }
    const bytes = state.db!.serialize()
    for (const flags of [{ apply: true, allowDependentWrites: true }, { apply: true }, {}]) {
      expect(await run(undo, { auditId, ...flags })).toMatchObject({
        success: false,
        reason: 'dedicated_financial_undo_required',
      })
    }
    expect(state.db!.serialize().equals(bytes)).toBe(true)
    expect(dump('accounts')[0]).toMatchObject({ balance: -500 })
    expect(row(transactionId)).toMatchObject({ status: 'pending', placeholder_status: 'split' })
  })

  it.each([
    {
      ledgerTreatment: 'staged_no_balance_impact',
      stagingBatchId: 'batch',
      balance: 700,
    },
    { ledgerTreatment: 'normal', stagingBatchId: null, balance: -500 },
  ])(
    'keeps $ledgerTreatment split children in the previewed ledger and reporting treatments',
    async ({ ledgerTreatment, stagingBatchId, balance }) => {
      const transactionId = await createPlaceholder()
      expect(
        await run(updateTransaction, {
          transactionId,
          ledgerTreatment,
          ...(stagingBatchId ? { stagingBatchId } : {}),
          reportingTreatment: 'exclude_from_cashflow',
        })
      ).toMatchObject({ success: true })
      state
        .db!.prepare('UPDATE transactions SET tags = ? WHERE id = ?')
        .run('[{"key":"trip-1","label":"Trip"}]', transactionId)
      const split = { transactionId, splits: [{ amount: 5 }, { amount: 7 }] }
      const treatment = {
        ledgerTreatment,
        stagingBatchId,
        reportingTreatment: 'exclude_from_cashflow',
        tagDetails: [{ key: 'trip-1', label: 'Trip' }],
      }
      const expected = [500, 700].map((amountCentavos) => ({ amountCentavos, ...treatment }))
      const bytes = state.db!.serialize()
      expect(await run(splitPlaceholderTransaction, { ...split, dryRun: true })).toMatchObject({
        success: true,
        wouldSplit: { children: expected },
      })
      expect(state.db!.serialize().equals(bytes)).toBe(true)
      expect(await run(splitPlaceholderTransaction, split)).toMatchObject({
        success: true,
        transactions: expected,
      })
      expect(
        state
          .db!.prepare(
            `SELECT amount, status, ledger_treatment, staging_batch_id, reporting_treatment, tags
         FROM transactions WHERE placeholder_parent_transaction_id = ? ORDER BY amount`
          )
          .all(transactionId)
      ).toEqual(
        [500, 700].map((amount) => ({
          amount,
          status: 'posted',
          ledger_treatment: ledgerTreatment,
          staging_batch_id: stagingBatchId,
          reporting_treatment: 'exclude_from_cashflow',
          tags: '[{"key":"trip-1","label":"Trip"}]',
        }))
      )
      expect(dump('accounts')[0]).toMatchObject({ balance })
    }
  )

  it('refuses to resolve a placeholder to an amount inconsistent with its allocations', async () => {
    const transactionId = await createPlaceholder()
    expect(
      await run(currencyAndSplitTools.find((tool) => tool.name === 'split-transaction')!, {
        transactionId,
        splits: [
          { categoryId: 'food', amount: 4 },
          { categoryId: 'fun', amount: 8 },
        ],
      })
    ).toMatchObject({ success: true })
    const bytes = state.db!.serialize()
    for (const dryRun of [true, false]) {
      expect(
        await run(resolvePlaceholderTransaction, { transactionId, amount: 20, dryRun })
      ).toMatchObject({ success: false, reason: 'split_financial_edit' })
    }
    expect(state.db!.serialize().equals(bytes)).toBe(true)
    expect(
      await run(resolvePlaceholderTransaction, { transactionId, description: 'Itemized' })
    ).toMatchObject({
      success: true,
      transaction: { amountCentavos: 1200, placeholderStatus: 'resolved' },
    })
  })

  it('finds the account’s undo candidate behind 200 newer audits for another account', async () => {
    const transactionId = await createPlaceholder()
    state
      .db!.prepare(
        `
      WITH RECURSIVE newer(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM newer WHERE n < 200)
      INSERT INTO audit_log (id, entity, entity_id, action, before_json, after_json, created_at)
      SELECT 'new-' || n, 'transaction', 'new-' || n, 'create', '{invalid json',
             json_set(a.after_json, '$.transaction.id', 'new-' || n, '$.transaction.accountId', 'recent'),
             '2099-01-01T00:00:00.000Z'
      FROM newer CROSS JOIN audit_log a WHERE a.entity_id = ?
    `
      )
      .run(transactionId)
    expect(await run(undo, { last: true, account: 'Checking' })).toMatchObject({
      success: true,
      dryRun: true,
      wouldUndo: { entityId: transactionId, inverseAction: 'delete' },
    })
  })

  it('recreates a deleted transaction with its original creation time', async () => {
    expect(await run(deleteTransaction, { transactionId: 't', apply: true })).toMatchObject({
      success: true,
    })
    expect(await undoAudit('delete')).toMatchObject({ success: true })
    expect(row('t')).toMatchObject({ created_at: '2001-01-01T01:00:00.001Z' })
  })

  it('reports a missing creation timestamp when recreating from a legacy delete audit', async () => {
    await run(deleteTransaction, { transactionId: 't', apply: true })
    state.db!.exec(
      "UPDATE audit_log SET before_json = json_remove(before_json, '$.transaction.createdAt', '$.transaction.isRecurring')"
    )
    expect(await run(undo, { transactionId: 't' })).toMatchObject({
      success: true,
      dryRun: true,
      message: expect.stringContaining('original creation time is missing'),
    })
    expect(await undoAudit('delete')).toMatchObject({
      success: true,
      message: expect.stringContaining('original creation time is missing'),
    })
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
