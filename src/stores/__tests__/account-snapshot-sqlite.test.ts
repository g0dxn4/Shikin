// @vitest-environment node
import Database from 'better-sqlite3'
import dayjs from 'dayjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'

const holder = vi.hoisted(() => ({ db: null as unknown as Database.Database }))

vi.mock('@/lib/database', () => {
  const prepare = (sql: string) => holder.db.prepare(sql.replace(/\$\d+/g, '?'))
  const tx: TransactionClient = {
    query: async <T>(sql: string, params: unknown[] = []) => prepare(sql).all(...params) as T[],
    execute: async (sql, params = []) => {
      const result = prepare(sql).run(...params)
      return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
    },
  }
  // Use the browser's actual serialization for simultaneous requests on this connection.
  return import('@/lib/browser-operation-queue').then(({ enqueueBrowserOperation }) => ({
    ...tx,
    withTransaction: <T>(run: (client: TransactionClient) => Promise<T>) =>
      enqueueBrowserOperation(async () => {
        holder.db.exec('BEGIN IMMEDIATE')
        try {
          const result = await run(tx)
          holder.db.exec('COMMIT')
          return result
        } catch (error) {
          holder.db.exec('ROLLBACK')
          throw error
        }
      }),
  }))
})

import type { TransactionClient } from '@/lib/database'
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
  it('captures committed balances and active membership even when the store is stale', async () => {
    seedAccounts({ acc_a: 1000, acc_b: 2000, archived: 3000 })
    holder.db.exec(`
      UPDATE accounts SET balance = balance - 400 WHERE id = 'acc_a';
      UPDATE accounts SET balance = balance + 400 WHERE id = 'acc_b';
      UPDATE accounts SET is_archived = 1 WHERE id = 'archived';
      INSERT INTO accounts (id, name, type, currency, balance)
        VALUES ('new', 'New', 'checking', 'USD', 800);
    `)
    await useAccountStore.getState().snapshotBalances()
    expect(history()).toEqual([
      { account_id: 'acc_a', date: today, balance: 600 },
      { account_id: 'acc_b', date: today, balance: 2400 },
      { account_id: 'new', date: today, balance: 800 },
    ])
  })

  it('rolls back a partial daily snapshot and allows retry', async () => {
    seedAccounts({ acc_a: 1000, acc_b: 2000 })
    holder.db.exec(`
      CREATE TRIGGER fail_second BEFORE INSERT ON account_balance_history
      WHEN EXISTS (SELECT 1 FROM account_balance_history)
      BEGIN SELECT RAISE(ABORT, 'Second snapshot failed'); END;
    `)
    await expect(useAccountStore.getState().snapshotBalances()).rejects.toThrow(
      'Second snapshot failed'
    )
    expect(history()).toEqual([])
    holder.db.exec('DROP TRIGGER fail_second')
    await useAccountStore.getState().snapshotBalances()
    expect(history()).toHaveLength(2)
    expect(useAccountStore.getState().error).toBeNull()
  })

  it('retains a manual history-only observation when refreshing automatic balances', async () => {
    seedAccounts({ observed: 1000, automatic: 1000 })
    holder.db
      .prepare(
        `INSERT INTO account_balance_history (id,account_id,date,balance)
      VALUES ('manual','observed',?,23150)`
      )
      .run(today)
    holder.db
      .prepare(
        `INSERT INTO audit_log (id,entity,entity_id,action,after_json)
      VALUES ('audit','account','observed','balance-snapshot',?)`
      )
      .run(JSON.stringify({ balanceObservation: { date: today, balanceCentavos: 23150 } }))
    await useAccountStore.getState().snapshotBalances()
    expect(history()).toEqual([
      { account_id: 'automatic', date: today, balance: 1000 },
      { account_id: 'observed', date: today, balance: 23150 },
    ])
  })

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

    holder.db.exec("UPDATE accounts SET balance = 1500 WHERE id = 'acc_a'")
    useAccountStore.setState({
      accounts: useAccountStore.getState().accounts.map((a) => ({ ...a, balance: 1_500 })),
    })
    await useAccountStore.getState().snapshotBalances()

    expect(history()).toEqual([{ account_id: 'acc_a', date: today, balance: 1_500 }])
    expect(holder.db.prepare('SELECT id FROM account_balance_history').all()).toEqual([{ id }])
  })
})
