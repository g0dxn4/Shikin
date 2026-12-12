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

import { RecurringRuleStaleError, useRecurringStore } from './recurring-store'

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

    await useRecurringStore.getState().remove(useRecurringStore.getState().getById('rule-1')!)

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

  it('deletes a legacy rule with blank timestamps when it is unchanged', async () => {
    state.db!.exec(
      "UPDATE recurring_rules SET created_at = '', updated_at = '' WHERE id = 'rule-2'"
    )
    await useRecurringStore.getState().fetch()
    const reviewed = useRecurringStore.getState().getById('rule-2')!

    await useRecurringStore.getState().remove(reviewed)

    expect(count("SELECT COUNT(*) FROM recurring_rules WHERE id = 'rule-2'")).toBe(0)
    expect(
      count("SELECT COUNT(*) FROM transactions WHERE id = 't3' AND recurring_rule_id IS NULL")
    ).toBe(1)
  })

  describe('refuses a rule that is not the one that was reviewed', () => {
    const untouched = () => {
      expect(count('SELECT COUNT(*) FROM recurring_rules')).toBe(2)
      expect(count('SELECT COUNT(*) FROM transactions WHERE recurring_rule_id IS NOT NULL')).toBe(3)
      expect(useRecurringStore.getState().revision).toBe(0)
    }

    it('after another client edited it, even in the same second and with a blank timestamp', async () => {
      state.db!.exec("UPDATE recurring_rules SET updated_at = '' WHERE id = 'rule-1'")
      await useRecurringStore.getState().fetch()
      const reviewed = useRecurringStore.getState().getById('rule-1')!
      state.db!.exec("UPDATE recurring_rules SET amount = '999' WHERE id = 'rule-1'")

      const failure = await useRecurringStore
        .getState()
        .remove(reviewed)
        .catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(RecurringRuleStaleError)
      expect((failure as RecurringRuleStaleError).reason).toBe('changed')
      untouched()
      // The list now shows the rule as it is stored.
      expect(useRecurringStore.getState().getById('rule-1')?.amount).toBe(999)
    })

    it('after another client edited it with an unchanged timestamp', async () => {
      await useRecurringStore.getState().fetch()
      const reviewed = useRecurringStore.getState().getById('rule-1')!
      state.db!.exec(
        "UPDATE recurring_rules SET description = 'Rent (new flat)' WHERE id = 'rule-1'"
      )

      await expect(useRecurringStore.getState().remove(reviewed)).rejects.toMatchObject({
        reason: 'changed',
      })
      untouched()
    })

    it('after another client already deleted it', async () => {
      await useRecurringStore.getState().fetch()
      const reviewed = useRecurringStore.getState().getById('rule-1')!
      state.db!.exec(
        "UPDATE transactions SET recurring_rule_id = NULL WHERE recurring_rule_id = 'rule-1'"
      )
      state.db!.exec("DELETE FROM recurring_rules WHERE id = 'rule-1'")

      await expect(useRecurringStore.getState().remove(reviewed)).rejects.toMatchObject({
        reason: 'missing',
      })
      expect(count('SELECT COUNT(*) FROM recurring_rules')).toBe(1)
      expect(count("SELECT COUNT(*) FROM transactions WHERE recurring_rule_id = 'rule-2'")).toBe(1)
      expect(useRecurringStore.getState().getById('rule-1')).toBeUndefined()
      expect(useRecurringStore.getState().revision).toBe(0)
    })

    it('and rolls the unlink back when the delete removes no row', async () => {
      state.db!.exec(
        'CREATE TRIGGER keep_rule BEFORE DELETE ON recurring_rules BEGIN SELECT RAISE(IGNORE); END'
      )
      await useRecurringStore.getState().fetch()
      const reviewed = useRecurringStore.getState().getById('rule-1')!

      await expect(useRecurringStore.getState().remove(reviewed)).rejects.toBeInstanceOf(
        RecurringRuleStaleError
      )
      untouched()
    })
  })
})
