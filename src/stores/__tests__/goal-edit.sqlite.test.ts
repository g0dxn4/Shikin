// @vitest-environment node
import Database from 'better-sqlite3'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'
import type { TransactionClient } from '@/lib/database'
import { useCurrencyStore } from '../currency-store'
import { useGoalStore } from '../goal-store'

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

let other: Database.Database
let directory: string
const store = () => useGoalStore.getState()
const snapshot = () => ({
  goals: other.prepare('SELECT * FROM goals').all(),
  revision: other.prepare('SELECT * FROM app_data_state').all(),
})
const draft = {
  name: 'Renamed',
  currentAmount: 100,
  targetAmount: 500,
  currency: 'USD',
  deadline: null,
  accountId: null,
  notes: null,
  icon: '🎯',
  color: '#bf5af2',
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'goal-edit-'))
  const path = join(directory, 'test.sqlite')
  state.db = new Database(path)
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO goals (id, name, target_amount, current_amount, currency, updated_at)
      VALUES ('g', 'Reserve', 50000, 10000, 'USD', '');
  `)
  other = new Database(path)
  useCurrencyStore.setState({
    mainCurrency: 'USD',
    preferredCurrency: 'USD',
    manualRates: [],
    loadRates: async () => {},
  })
  await store().fetch()
})

afterEach(() => {
  other.close()
  state.db.close()
  rmSync(directory, { recursive: true, force: true })
})

it.each([
  "UPDATE goals SET current_amount = 11000 WHERE id = 'g'",
  "UPDATE goals SET notes = 'Keep this' WHERE id = 'g'",
  "UPDATE goals SET currency = 'EUR' WHERE id = 'g'",
  "DELETE FROM goals WHERE id = 'g'",
])('refuses an old goal draft without writes after %s', async (sql) => {
  const opened = store().getById('g')!
  other.exec(sql)
  const before = snapshot()
  await expect(store().update('g', draft, opened)).rejects.toThrow(/changed or was deleted/i)
  expect(snapshot()).toEqual(before)
  expect(store().goals).toMatchObject(before.goals)
})

it('accepts a fresh edit after reviewing another client’s contribution', async () => {
  other.exec("UPDATE goals SET current_amount = 11000 WHERE id = 'g'")
  await store().fetch()
  const opened = store().getById('g')!
  await store().update('g', { ...draft, currentAmount: 110 }, opened)
  expect(snapshot().goals).toMatchObject([{ name: 'Renamed', current_amount: 11000 }])
})

it.each([false, true])(
  'keeps a contribution made during delete confirmation (store refreshed: %s)',
  async (refresh) => {
    const opened = store().getById('g')!
    other.exec("UPDATE goals SET current_amount = current_amount + 1 WHERE id = 'g'")
    if (refresh) await store().fetch()
    const before = snapshot()
    await expect(store().remove('g', opened)).rejects.toThrow(/changed or was deleted/i)
    expect(snapshot()).toEqual(before)
    const reviewed = store().getById('g')!
    expect(reviewed.current_amount).toBe(10001)
    await store().remove('g', reviewed)
    expect(snapshot().goals).toEqual([])
  }
)
