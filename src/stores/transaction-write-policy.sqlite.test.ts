// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../../cli/src/backend-foundation-test-schema'

const state = vi.hoisted(() => ({ db: null as Database.Database | null, writes: [] as string[] }))
vi.mock('@/lib/database', () => {
  const query = async (sql: string, params: unknown[] = []) => state.db!.prepare(sql).all(...params)
  const execute = async (sql: string, params: unknown[] = []) => {
    state.writes.push(sql)
    return { rowsAffected: state.db!.prepare(sql).run(...params).changes }
  }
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
vi.mock('./account-store', () => ({
  useAccountStore: { getState: () => ({ fetch: async () => {} }) },
}))
vi.mock('@/lib/auto-categorize', () => ({ learnFromTransaction: async () => {} }))

import { TransactionWriteRefusalError } from '@shikin/finance-core'
import { createSplits } from '@/lib/split-service'
import { useTransactionStore } from './transaction-store'

const store = () => useTransactionStore.getState()
const form = {
  amount: 1,
  type: 'expense' as const,
  description: 'Lunch',
  categoryId: 'food',
  accountId: 'a',
  transferToAccountId: null,
  currency: 'USD' as const,
  date: '2026-01-02',
  notes: null,
}
const balance = (id: string) =>
  (state.db!.prepare('SELECT balance FROM accounts WHERE id = ?').get(id) as { balance: number })
    .balance
const row = (id = 't') =>
  state.db!.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
const onlyTransactionId = () => {
  const ids = state.db!.prepare('SELECT id FROM transactions').pluck().all() as string[]
  expect(ids).toHaveLength(1)
  return ids[0]
}
const auditRows = (entityId: string) =>
  state
    .db!.prepare(
      "SELECT id, action, source, before_json, after_json FROM audit_log WHERE entity = 'transaction' AND entity_id = ? ORDER BY rowid"
    )
    .all(entityId) as Array<{
    id: string
    action: string
    source: string
    before_json: string
    after_json: string
  }>

function seed(patch: Record<string, unknown> = {}) {
  state
    .db!.prepare(
      "INSERT INTO transactions (id,account_id,category_id,subcategory_id,type,amount,currency,description,date,status) VALUES ('t','a','food','food-sub','expense',100,'USD','Old','2026-01-01','posted')"
    )
    .run()
  for (const [key, value] of Object.entries(patch))
    state.db!.prepare(`UPDATE transactions SET ${key} = ? WHERE id = 't'`).run(value)
}

async function expectRefusedWithoutWrites(
  operation: () => Promise<unknown>,
  reason: string,
  message: string
) {
  const before = state.db!.serialize()
  state.writes.length = 0
  const error = await operation().then(
    () => null,
    (failure: unknown) => failure
  )
  expect(error).toBeInstanceOf(TransactionWriteRefusalError)
  expect(error).toMatchObject({ reason, message: expect.stringContaining(message) })
  expect(state.writes).toEqual([])
  expect(state.db!.serialize().equals(before)).toBe(true)
}

beforeEach(() => {
  state.db = new Database(':memory:')
  state.writes = []
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO accounts (id,name,type,currency,balance,is_archived) VALUES
      ('a','Checking','checking','USD',1000,0),
      ('b','Savings','checking','USD',0,0),
      ('z','Old card','checking','USD',500,1);
    INSERT INTO categories (id,name,type) VALUES
      ('food','Policy food','expense'),('other','Policy other','expense'),
      ('salary','Policy salary','income');
    INSERT INTO subcategories (id,category_id,name) VALUES
      ('food-sub','food','Groceries'),('other-sub','other','Misc');
    INSERT INTO recurring_rules (id,description,amount,type,frequency,next_date,account_id,currency)
      VALUES ('rule-b','Rent','100','expense','monthly','2026-02-01','b','USD');
  `)
})
afterEach(() => state.db?.close())

describe('app transaction write policy refusals happen before any write', () => {
  it('refuses creating an entry on a date that does not exist', async () => {
    await expectRefusedWithoutWrites(
      () => store().add({ ...form, date: '2026-02-30' }, { skipRefresh: true }),
      'invalid_date',
      'Date must be a real calendar date'
    )
  })

  it('refuses creating an amount above the maximum and accepts the maximum itself', async () => {
    await expectRefusedWithoutWrites(
      () => store().add({ ...form, amount: 1_000_000_000.01 }, { skipRefresh: true }),
      'amount_out_of_range',
      'less than or equal to 1000000000'
    )
    await store().add({ ...form, amount: 1_000_000_000 }, { skipRefresh: true })
    expect(balance('a')).toBe(1000 - 100_000_000_000)
  })

  it('refuses an edit that re-enters an amount above the maximum', async () => {
    seed()
    await expectRefusedWithoutWrites(
      () =>
        store().update('t', {
          ...form,
          description: 'Old',
          date: '2026-01-01',
          amount: 1_000_000_001,
        }),
      'amount_out_of_range',
      'less than or equal to 1000000000'
    )
  })

  it('refuses moving an entry to a date that does not exist', async () => {
    seed()
    await expectRefusedWithoutWrites(
      () => store().update('t', { ...form, description: 'Old', date: '2026-02-29' }),
      'invalid_date',
      'real calendar date'
    )
  })

  it('refuses a money change to a split entry', async () => {
    seed()
    state.db!.exec(
      "INSERT INTO transaction_splits (id,transaction_id,category_id,amount) VALUES ('s1','t','food',60),('s2','t','other',40)"
    )
    await expectRefusedWithoutWrites(
      () => store().update('t', { ...form, description: 'Old', date: '2026-01-01', amount: 2 }),
      'split_financial_edit',
      'Split transactions require their dedicated split workflow.'
    )
  })

  it('refuses an edit that keeps a link to another account’s repeating rule', async () => {
    seed({ recurring_rule_id: 'rule-b' })
    await expectRefusedWithoutWrites(
      () => store().update('t', { ...form, description: 'Old', date: '2026-01-01', amount: 3 }),
      'recurring_rule_mismatch',
      'Recurring rule rule-b belongs to account b, not a.'
    )
  })

  it('refuses deleting an entry whose account is archived', async () => {
    seed({ account_id: 'z' })
    const error = await store()
      .remove('t')
      .then(
        () => null,
        (failure: unknown) => failure
      )
    expect(error).toMatchObject({ reason: 'archived_account_balance_mutation', accountIds: ['z'] })
    expect(row()).toBeDefined()
    await expectRefusedWithoutWrites(
      () => store().remove('t'),
      'archived_account_balance_mutation',
      'Cannot mutate balances for archived account Old card (z).'
    )
  })

  it('refuses moving an entry out of an archived account', async () => {
    seed({ account_id: 'z' })
    await expectRefusedWithoutWrites(
      () => store().update('t', { ...form, description: 'Old', date: '2026-01-01' }),
      'archived_account_balance_mutation',
      'archived account Old card (z)'
    )
  })

  it('refuses one-part splits on create and on replacement', async () => {
    await expectRefusedWithoutWrites(
      () => store().addWithSplits(form, [{ categoryId: 'food', amount: 100 }]),
      'split_parts_minimum',
      'A split needs at least two parts.'
    )
    seed()
    await expectRefusedWithoutWrites(
      () => createSplits('t', [{ categoryId: 'food', amount: 100 }], 100),
      'split_parts_minimum',
      'A split needs at least two parts.'
    )
  })
})

describe('app transaction write policy allowances', () => {
  it('allows a date-only edit of an entry in an archived account without touching balances', async () => {
    seed({ account_id: 'z' })
    state.db!.exec("UPDATE accounts SET updated_at = '2000-01-01T00:00:00.000Z'")
    await store().update('t', {
      ...form,
      accountId: 'z',
      categoryId: 'food',
      subcategoryId: 'food-sub',
      description: 'Old',
      date: '2026-01-05',
    })
    expect(row()).toMatchObject({ date: '2026-01-05', account_id: 'z', amount: 100 })
    expect(balance('z')).toBe(500)
    expect(
      state
        .db!.prepare("SELECT id FROM accounts WHERE updated_at <> '2000-01-01T00:00:00.000Z'")
        .all()
    ).toEqual([])
  })
})

describe('stale subcategories', () => {
  it('clears the stored subcategory when an edit changes the category', async () => {
    seed()
    await store().update('t', { ...form, description: 'Old', categoryId: 'other' })
    expect(row()).toMatchObject({ category_id: 'other', subcategory_id: null, amount: 100 })
  })

  it('keeps refusing a chosen subcategory that belongs to another category', async () => {
    seed({ subcategory_id: null })
    const before = state.db!.serialize()
    await expect(
      store().update('t', {
        ...form,
        description: 'Old',
        categoryId: 'other',
        subcategoryId: 'food-sub',
      })
    ).rejects.toThrow('Subcategory must belong to the selected category.')
    expect(state.db!.serialize().equals(before)).toBe(true)
  })

  it('updateReviewFields clears the stale subcategory when re-categorising', async () => {
    seed()
    await store().updateReviewFields('t', { categoryId: 'other' })
    expect(row()).toMatchObject({ category_id: 'other', subcategory_id: null })
  })

  it('updateReviewFields clears the stale subcategory on an account move with a new category', async () => {
    seed()
    await store().updateReviewFields('t', { categoryId: 'other', accountId: 'b' })
    expect(row()).toMatchObject({ account_id: 'b', category_id: 'other', subcategory_id: null })
    expect([balance('a'), balance('b')]).toEqual([1100, -100])
  })

  it('updateReviewFields keeps the subcategory when the category is unchanged', async () => {
    seed()
    await store().updateReviewFields('t', { accountId: 'b' })
    expect(row()).toMatchObject({
      account_id: 'b',
      category_id: 'food',
      subcategory_id: 'food-sub',
    })
  })
})

describe('app audit rows in the shape CLI undo reads', () => {
  it('records create, update and delete rows in the undo snapshot shape', async () => {
    await store().add(form, { skipRefresh: true })
    const id = onlyTransactionId()
    await store().update(id, { ...form, amount: 2 })
    await store().remove(id)
    const rows = auditRows(id)
    expect(rows.map(({ action, source }) => [action, source])).toEqual([
      ['create', 'frontend-transaction'],
      ['update', 'frontend-transaction'],
      ['delete', 'frontend-transaction'],
    ])
    const [created, updated, deleted] = rows
    expect(created.before_json).toBe('null')
    expect(JSON.parse(created.after_json)).toMatchObject({
      transaction: { id, accountId: 'a', amountCentavos: 100, type: 'expense', tags: [] },
      balanceChanges: [
        {
          accountId: 'a',
          deltaCentavos: -100,
          previousBalanceCentavos: 1000,
          newBalanceCentavos: 900,
        },
      ],
    })
    expect(JSON.parse(updated.before_json)).toMatchObject({ transaction: { amountCentavos: 100 } })
    expect(JSON.parse(updated.after_json)).toMatchObject({
      transaction: { amountCentavos: 200 },
      balanceChanges: [{ accountId: 'a', deltaCentavos: -100, newBalanceCentavos: 800 }],
    })
    expect(JSON.parse(deleted.before_json)).toMatchObject({ transaction: { amountCentavos: 200 } })
    expect(deleted.after_json).toBe('null')
  })
})
