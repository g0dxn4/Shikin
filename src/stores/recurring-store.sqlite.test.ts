// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../../cli/src/backend-foundation-test-schema'

const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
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
    materializeRecurringTransactionsBrowser: async () => 0,
  }
})
vi.mock('./account-store', () => ({
  useAccountStore: { getState: () => ({ fetch: async () => {} }) },
}))
vi.mock('./transaction-store', () => ({
  useTransactionStore: { getState: () => ({ fetch: async () => {} }) },
}))

import { useRecurringStore } from './recurring-store'

const count = (sql: string) => (state.db!.prepare(sql).pluck().get() as number) ?? 0

beforeEach(() => {
  state.db = new Database(':memory:')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO accounts (id,name,type,currency,balance,is_archived) VALUES
      ('a','Checking','checking','USD',1000,0);
    INSERT INTO recurring_rules (id,description,amount,type,frequency,next_date,account_id,currency) VALUES
      ('rule-1','Rent','100','expense','monthly','2026-03-01','a','USD'),
      ('rule-2','Gym','20','expense','monthly','2026-03-05','a','USD');
    INSERT INTO transactions (id,account_id,type,amount,currency,description,date,status,recurring_rule_id) VALUES
      ('t1','a','expense',100,'USD','Rent','2026-01-01','posted','rule-1'),
      ('t2','a','expense',100,'USD','Rent','2026-02-01','posted','rule-1'),
      ('t3','a','expense',20,'USD','Gym','2026-02-05','posted','rule-2');
  `)
  useRecurringStore.setState({ rules: [], error: null, fetchError: null, revision: 0 })
})
afterEach(() => state.db?.close())

describe('removing a recurring rule on real SQLite', () => {
  it('deletes only that rule and keeps every transaction it created, unlinked', async () => {
    const balanceBefore = count("SELECT balance FROM accounts WHERE id = 'a'")
    await useRecurringStore.getState().fetch()
    expect(
      useRecurringStore
        .getState()
        .rules.map((rule) => rule.id)
        .sort()
    ).toEqual(['rule-1', 'rule-2'])

    await useRecurringStore.getState().remove('rule-1')

    expect(count("SELECT COUNT(*) FROM recurring_rules WHERE id = 'rule-1'")).toBe(0)
    expect(count("SELECT COUNT(*) FROM recurring_rules WHERE id = 'rule-2'")).toBe(1)
    expect(count('SELECT COUNT(*) FROM transactions')).toBe(3)
    expect(
      count(
        "SELECT COUNT(*) FROM transactions WHERE id IN ('t1','t2') AND recurring_rule_id IS NULL"
      )
    ).toBe(2)
    expect(count("SELECT recurring_rule_id = 'rule-2' FROM transactions WHERE id = 't3'")).toBe(1)
    expect(count("SELECT balance FROM accounts WHERE id = 'a'")).toBe(balanceBefore)
    // The list drops the row at once and consumers of the schedule are told to read again.
    expect(useRecurringStore.getState().rules.map((rule) => rule.id)).toEqual(['rule-2'])
    expect(useRecurringStore.getState().revision).toBe(1)
  })
})
