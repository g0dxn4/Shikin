// @vitest-environment node
import Database from 'better-sqlite3'
import dayjs from 'dayjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'

const holder = vi.hoisted(() => ({ db: null as unknown as Database.Database }))

vi.mock('@/lib/database', () => {
  const query = async (sql: string, params: unknown[] = []) => holder.db.prepare(sql).all(...params)
  const execute = async (sql: string, params: unknown[] = []) => ({
    rowsAffected: holder.db.prepare(sql).run(...params).changes,
  })
  return { query, execute, withTransaction: vi.fn() }
})

import type { Account } from '@/types/database'
import { useAccountStore } from '../account-store'

const today = dayjs().format('YYYY-MM-DD')
const history = () =>
  holder.db
    .prepare('SELECT account_id, date, balance FROM account_balance_history ORDER BY account_id')
    .all()

function seedAccounts(balances: Record<string, number>) {
  for (const [id, balance] of Object.entries(balances)) {
    holder.db
      .prepare(
        "INSERT INTO accounts (id, name, type, currency, balance) VALUES (?, ?, 'checking', 'USD', ?)"
      )
      .run(id, id, balance)
  }
  useAccountStore.setState({
    accounts: Object.entries(balances).map(([id, balance]) => ({
      id,
      name: id,
      type: 'checking',
      currency: 'USD',
      balance,
    })) as unknown as Account[],
    error: null,
  })
}

beforeEach(() => {
  holder.db = new Database(':memory:')
  holder.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(holder.db)
})
afterEach(() => holder.db.close())

describe('snapshotBalances against real SQLite', () => {
  it('writes one row per account when two sessions snapshot concurrently', async () => {
    seedAccounts({ acc_a: 1_000, acc_b: 2_000 })

    await Promise.all([
      useAccountStore.getState().snapshotBalances(),
      useAccountStore.getState().snapshotBalances(),
    ])

    expect(useAccountStore.getState().error).toBeNull()
    expect(history()).toEqual([
      { account_id: 'acc_a', date: today, balance: 1_000 },
      { account_id: 'acc_b', date: today, balance: 2_000 },
    ])
  })

  it('updates today’s existing snapshot in place', async () => {
    seedAccounts({ acc_a: 1_000 })
    await useAccountStore.getState().snapshotBalances()
    const [{ id }] = holder.db.prepare('SELECT id FROM account_balance_history').all() as {
      id: string
    }[]

    useAccountStore.setState({
      accounts: useAccountStore.getState().accounts.map((a) => ({ ...a, balance: 1_500 })),
    })
    await useAccountStore.getState().snapshotBalances()

    expect(history()).toEqual([{ account_id: 'acc_a', date: today, balance: 1_500 }])
    expect(holder.db.prepare('SELECT id FROM account_balance_history').all()).toEqual([{ id }])
  })
})
