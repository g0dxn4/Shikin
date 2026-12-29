// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { budgetsandnetworthTools } from './tools/budgets-and-net-worth.js'
import { addTransaction, deleteTransaction, updateTransaction } from './tools/transactions.js'
import { undo } from './tools/undo.js'
import { loadScopedDataset, scopedActual } from './scoped-report-read.js'
import { correctTransactionMetadata } from './transaction-corrections.js'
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

const runUndo = (input: Record<string, unknown>) => undo.execute(undo.schema.parse(input))

describe('safe integer account balances', () => {
  const setBalance = (value: number, id = 'a') =>
    state.db!.prepare('UPDATE accounts SET balance = ? WHERE id = ?').run(value, id)
  const addExpense = (dryRun: boolean) =>
    addTransaction.execute(
      addTransaction.schema.parse({
        accountId: 'a',
        type: 'expense',
        amount: 0.02,
        date: form.date,
        description: form.description,
        dryRun,
      })
    )
  async function expectOverflow(operation: () => Promise<unknown>) {
    const before = state.db!.serialize()
    await expect(operation()).rejects.toMatchObject({
      name: 'RangeError',
      message: expect.stringMatching(/safe.*centavo/i),
    })
    expect(state.db!.serialize().equals(before)).toBe(true)
  }

  it.each([true, false])('refuses CLI expense overflow with dryRun=%s', async (dryRun) => {
    setBalance(Number.MIN_SAFE_INTEGER)
    await expectOverflow(() => addExpense(dryRun))
  })

  it('previews and posts the exact negative limit', async () => {
    setBalance(Number.MIN_SAFE_INTEGER + 2)
    expect(await addExpense(true)).toMatchObject({
      success: true,
      balanceImpact: { accounts: [{ newBalanceCentavos: Number.MIN_SAFE_INTEGER }] },
    })
    expect(balance('a')).toBe(Number.MIN_SAFE_INTEGER + 2)
    expect(await addExpense(false)).toMatchObject({ success: true })
    expect(balance('a')).toBe(Number.MIN_SAFE_INTEGER)
  })

  it.each([true, false])(
    'checks the current balance before undo with dryRun=%s',
    async (dryRun) => {
      await store().add({ ...form, amount: 0.02 }, { skipRefresh: true })
      const id = auditId(onlyTransactionId(), 'create')
      setBalance(Number.MAX_SAFE_INTEGER)
      await expectOverflow(() => runUndo({ auditId: id, dryRun, apply: !dryRun }))
      setBalance(Number.MAX_SAFE_INTEGER - 2)
      expect(await runUndo({ auditId: id, dryRun, apply: !dryRun })).toMatchObject({
        success: true,
        dryRun,
      })
      expect(balance('a')).toBe(Number.MAX_SAFE_INTEGER - (dryRun ? 2 : 0))
    }
  )

  it('leaves both accounts untouched if an app transfer would overflow its destination', async () => {
    setBalance(Number.MAX_SAFE_INTEGER, 'b')
    const transfer = {
      ...form,
      type: 'transfer',
      transferToAccountId: 'b',
      categoryId: null,
      amount: 0.02,
    }
    await expectOverflow(() => store().add(transfer, { skipRefresh: true }))
    setBalance(Number.MAX_SAFE_INTEGER - 2, 'b')
    await store().add(transfer, { skipRefresh: true })
    expect([balance('a'), balance('b')]).toEqual([998, Number.MAX_SAFE_INTEGER])
  })

  it('refuses unsafe app edits and reversals without changing the row or its audit trail', async () => {
    await store().add(form, { skipRefresh: true })
    const id = onlyTransactionId()
    setBalance(Number.MIN_SAFE_INTEGER)
    await expectOverflow(() => store().update(id, { ...form, amount: 1.02 }))
    setBalance(Number.MAX_SAFE_INTEGER)
    await expectOverflow(() => store().remove(id))
  })
})

describe('Undo selection across consecutive app and CLI edits', () => {
  it.each(['app', 'CLI'])('stops at %s corrections even with account filters', async (via) => {
    await store().add(form, { skipRefresh: true })
    const transactionId = onlyTransactionId()
    await store().add({ ...form, amount: 2, description: 'Bus' }, { skipRefresh: true })
    if (via === 'app') {
      await store().update(transactionId, { ...form, description: 'Dinner' })
    } else {
      await correctTransactionMetadata.execute({
        transactionId,
        description: 'Dinner',
        auditSource: 'frontend-transaction',
      })
    }
    expect(row(transactionId)).toMatchObject({ description: 'Dinner' })
    // Same millisecond, with an ID that would sort behind both earlier creates.
    state.db!.exec(`
      UPDATE audit_log SET created_at = '2026-01-02T12:00:00.000Z';
      UPDATE audit_log SET id = '000' WHERE action = 'correct-metadata';
    `)
    const bytes = state.db!.serialize()
    for (const selector of [
      { last: true },
      { transactionId },
      { last: true, account: 'a' },
      { last: true, since: '2026-01-02T12:00:00.000Z', command: 'correct-metadata' },
      { auditId: '000' },
      ...(via === 'CLI' ? [{ last: true, source: 'frontend-transaction' }] : []),
    ]) {
      for (const apply of [false, true]) {
        expect(await runUndo({ ...selector, apply })).toMatchObject({
          success: false,
          reason: 'unsupported_undo_target',
          auditEntry: { id: '000', entityId: transactionId, action: 'correct-metadata' },
          message: expect.stringContaining('correct-transaction-metadata'),
        })
      }
    }
    expect(state.db!.serialize().equals(bytes)).toBe(true)
  })

  it('stops at budget edits but still allows an intentionally selected transaction', async () => {
    const upsert = budgetsandnetworthTools.find((tool) => tool.name === 'upsert-budget')!
    const budget = { budgetId: 'food-plan', name: 'Food', amount: 20, currency: 'USD' }
    await upsert.execute(upsert.schema.parse(budget))
    await store().add(form, { skipRefresh: true })
    const id = onlyTransactionId()
    const preview = await runUndo({ last: true })
    expect(preview).toMatchObject({ dryRun: true, auditEntry: { id: auditId(id, 'create') } })
    await upsert.execute(upsert.schema.parse({ budgetId: budget.budgetId, amount: 30 }))
    const bytes = state.db!.serialize()
    for (const apply of [false, true]) {
      expect(await runUndo({ last: true, apply })).toMatchObject({
        success: false,
        reason: 'unsupported_undo_target',
        auditEntry: { entity: 'budget', entityId: budget.budgetId, action: 'update' },
        message: expect.stringContaining('upsert-budget'),
      })
    }
    const audit = preview.auditEntry.id
    expect(await runUndo({ last: true, auditId: audit, apply: true })).toMatchObject({
      success: false,
      reason: 'undo_target_stale',
    })
    expect(state.db!.serialize().equals(bytes)).toBe(true)
    expect(await runUndo({ auditId: audit, apply: true })).toMatchObject({ success: true })
    expect(row(id)).toBeUndefined()
    expect(balance('a')).toBe(1000)
    expect(dump('budgets')).toMatchObject([{ id: budget.budgetId, amount: 3000 }])
  })

  it('requires the exact last preview, never switches to a new entry or skips an undo', async () => {
    await store().add(form, { skipRefresh: true })
    const first = onlyTransactionId()
    const old = await runUndo({ last: true })
    await store().add({ ...form, amount: 2, description: 'Bus' }, { skipRefresh: true })
    const before = state.db!.serialize()
    expect(await runUndo({ last: true, apply: true })).toMatchObject({
      success: false,
      reason: 'undo_audit_id_required',
    })
    expect(await runUndo({ last: true, auditId: old.auditEntry.id, apply: true })).toMatchObject({
      success: false,
      reason: 'undo_target_stale',
    })
    const current = await runUndo({ last: true })
    expect(current).toMatchObject({
      dryRun: true,
      wouldUndo: { balanceImpact: { accounts: [{ deltaCentavos: 200 }] } },
    })
    expect(state.db!.serialize().equals(before)).toBe(true)
    expect(
      await runUndo({ last: true, auditId: current.auditEntry.id, apply: true })
    ).toMatchObject({ success: true })
    expect(onlyTransactionId()).toBe(first)
    expect(balance('a')).toBe(900)
    const after = state.db!.serialize()
    for (const selector of [
      { last: true },
      { last: true, account: 'a' },
      { transactionId: current.auditEntry.entityId },
    ]) {
      expect(await runUndo({ ...selector, apply: true })).toMatchObject({
        success: false,
        reason: 'unsupported_undo_target',
        auditEntry: { action: 'undo' },
      })
    }
    expect(state.db!.serialize().equals(after)).toBe(true)
  })
})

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

    // The restored transfer lives in afterUndo, including the destination account.
    const restored = state.db!.serialize()
    for (const account of ['a', 'b']) {
      expect(await runUndo({ last: true, account })).toMatchObject({
        success: false,
        reason: 'unsupported_undo_target',
        auditEntry: { entityId: id, action: 'undo' },
      })
    }
    expect(state.db!.serialize().equals(restored)).toBe(true)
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

// Undo preserves the original creation time and records a new update time.
const dump = (table: string, fresh: string[] = []) =>
  (state.db!.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[]).map(
    (stored) => Object.fromEntries(Object.entries(stored).filter(([key]) => !fresh.includes(key)))
  )
const ledgerDump = () => ({
  transactions: dump('transactions', ['updated_at']),
  transaction_splits: dump('transaction_splits'),
  balances: dump('accounts').map(({ id, balance }) => ({ id, balance })),
})
const undoAudit = (entityId: string, action: string) =>
  undo.execute({ auditId: auditId(entityId, action), apply: true })

describe('CLI undo preserves transaction tags', () => {
  const storedTags =
    '[ {"key":"client-34","label":"Work"}, {"name":"Train","value":"Trip"}, "meal" ]'
  const tagTotals = () => {
    const dataset = loadScopedDataset()
    return ['client-34', 'Work', 'Train', 'Trip'].map(
      (tag) =>
        scopedActual({
          dataset,
          basis: 'gross_cashflow',
          scope: { tags: [tag] },
          currency: 'USD',
          window: { asOf: '2026-01-31', timeZone: 'UTC' },
        }).totals.expenseCentavos
    )
  }
  const setTags = (tags: string | null) =>
    state.db!.prepare("UPDATE transactions SET tags = ? WHERE id = 't'").run(tags)
  beforeEach(() => {
    state.db!.exec(`
      INSERT INTO transactions (id, account_id, category_id, type, amount, currency, description, date, status)
        VALUES ('t', 'a', 'food', 'expense', 100, 'USD', 'Lunch', '2026-01-02', 'posted');
      UPDATE accounts SET balance = 900 WHERE id = 'a';
    `)
    setTags(storedTags)
  })

  it.each(['delete', 'update'])('restores exact tag evidence after app %s', async (action) => {
    const before = ledgerDump()
    expect(tagTotals()).toEqual([100, 100, 100, 100])
    if (action === 'delete') await store().remove('t')
    else await store().update('t', { ...form, amount: 2 })
    const id = auditId('t', action)
    const bytes = state.db!.serialize()
    const preview = await runUndo({ auditId: id })
    expect(preview.wouldUndo.afterUndo.tags).toEqual(['Work', 'meal'])
    expect(state.db!.serialize().equals(bytes)).toBe(true)
    const applied = await runUndo({ auditId: id, apply: true })
    expect(applied).toMatchObject({
      success: true,
      undone: { afterUndo: { tags: ['Work', 'meal'] } },
    })
    for (const response of [preview, applied]) {
      expect(JSON.stringify(response)).not.toContain('storedTags')
      expect(JSON.stringify(response)).not.toContain('client-34')
    }
    expect(tagTotals()).toEqual([100, 100, 100, 100])
    expect(ledgerDump()).toEqual(before)
  })

  it.each(['delete', 'update'])('keeps every report tag after CLI %s and undo', async (action) => {
    const before = ledgerDump()
    const change = (dryRun: boolean) =>
      action === 'delete'
        ? deleteTransaction.execute(
            deleteTransaction.schema.parse({ transactionId: 't', apply: !dryRun })
          )
        : updateTransaction.execute(
            updateTransaction.schema.parse({ transactionId: 't', amount: 2, dryRun })
          )
    const bytes = state.db!.serialize()
    const preview = await change(true)
    expect(preview).toMatchObject({ success: true, dryRun: true })
    expect(state.db!.serialize().equals(bytes)).toBe(true)
    const changed = await change(false)
    expect(changed).toMatchObject({ success: true })
    const check = await runUndo({ transactionId: 't' })
    const restored = await runUndo({ auditId: check.auditEntry.id, apply: true })
    expect(restored).toMatchObject({
      success: true,
      auditEntry: {
        before: {
          transaction: {
            tagDetails: [
              { key: 'client-34', label: 'Work' },
              { key: 'train', label: 'Train' },
              { key: 'meal', label: 'meal' },
            ],
          },
        },
      },
      undone: { afterUndo: { tags: ['Work', 'Train', 'meal'] } },
    })
    for (const result of [preview, changed, check, restored]) {
      expect(JSON.stringify(result)).not.toContain('storedTags')
      expect(JSON.stringify(result)).not.toContain('Trip')
    }
    expect(tagTotals()).toEqual([100, 100, 100, 100])
    expect(ledgerDump()).toEqual(before)
  })

  it('detects a changed legacy value even if normalized CLI tag details match', async () => {
    await updateTransaction.execute({ transactionId: 't', amount: 2 })
    setTags(storedTags.replace('Trip', 'Weekend'))
    const bytes = state.db!.serialize()
    await expect(runUndo({ transactionId: 't', apply: true })).rejects.toThrow(
      /changed after audit entry/
    )
    expect(state.db!.serialize().equals(bytes)).toBe(true)
  })

  it('keeps matching live tags for an older CLI amount audit with only tagDetails', async () => {
    await updateTransaction.execute({ transactionId: 't', amount: 2 })
    state.db!.exec(`
      UPDATE audit_log SET before_json = json_remove(before_json, '$.storedTags'),
        after_json = json_remove(after_json, '$.storedTags') WHERE action = 'update'
    `)
    expect(await runUndo({ transactionId: 't', apply: true })).toMatchObject({ success: true })
    expect(row('t')).toMatchObject({ amount: 100, tags: storedTags })
  })

  it('rejects a changed key even when the label still matches', async () => {
    await store().update('t', { ...form, amount: 2 })
    setTags(storedTags.replace('client-34', 'client-99'))
    const bytes = state.db!.serialize()
    for (const apply of [false, true])
      await expect(runUndo({ auditId: auditId('t', 'update'), apply })).rejects.toThrow(
        /changed after audit entry/
      )
    expect(state.db!.serialize().equals(bytes)).toBe(true)
  })

  it('preserves live tags when a label-only app update did not edit them', async () => {
    await store().update('t', { ...form, amount: 2 })
    state.db!.exec(`
      UPDATE audit_log SET before_json = json_remove(before_json, '$.storedTags'),
        after_json = json_remove(after_json, '$.storedTags') WHERE action = 'update'
    `)
    expect(await undoAudit('t', 'update')).toMatchObject({ success: true })
    expect(row('t')).toMatchObject({ amount: 100, tags: storedTags })
  })

  it('uses the recorded labels for an old delete without stored tag evidence', async () => {
    await store().remove('t')
    state.db!.exec(
      "UPDATE audit_log SET before_json = json_remove(before_json, '$.storedTags') WHERE action = 'delete'"
    )
    expect(await undoAudit('t', 'delete')).toMatchObject({ success: true })
    expect(row('t')?.tags).toBe('["Work","meal"]')
  })

  it('distinguishes a stored SQL null from an audit missing tag evidence', async () => {
    setTags(null)
    await store().remove('t')
    expect(await undoAudit('t', 'delete')).toMatchObject({ success: true })
    expect(row('t')?.tags).toBeNull()
  })
})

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

  it.each([
    { marker: 1, link: null },
    { marker: 0, link: 'r' },
  ])(
    'restores the original creation time and recurring marker $marker independently of the rule link',
    async ({ marker, link }) => {
      state.db!
        .exec(`INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id)
      VALUES ('r', 'Night out', 300, 'USD', 'expense', 'monthly', '2026-02-01', 'a')`)
      state
        .db!.prepare(
          "UPDATE transactions SET is_recurring = ?, recurring_rule_id = ?, created_at = '2001-01-01T01:00:00.001Z'"
        )
        .run(marker, link)
      const before = ledgerDump()
      await store().remove('t')
      expect(balance('a')).toBe(1000)
      expect(await undoAudit('t', 'delete')).toMatchObject({ success: true })
      expect(ledgerDump()).toEqual(before)
    }
  )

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
