// @vitest-environment node
import Database from 'better-sqlite3'
import dayjs from 'dayjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'
const holder = vi.hoisted(() => ({ db: null as unknown as Database.Database, fail: '' }))
vi.mock('@/lib/database', () => {
  const query = async (sql: string, params: unknown[] = []) =>
    holder.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params)
  const execute = async (sql: string, params: unknown[] = []) => {
    if (holder.fail && sql.includes(holder.fail)) throw new Error('Injected native failure')
    return { rowsAffected: holder.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes }
  }
  return {
    query,
    execute,
    withTransaction: async (
      fn: (tx: { query: typeof query; execute: typeof execute }) => Promise<unknown>
    ) => {
      holder.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn({ query, execute })
        holder.db.exec('COMMIT')
        return result
      } catch (error) {
        holder.db.exec('ROLLBACK')
        throw error
      }
    },
  }
})
import { useAccountStore } from '../account-store'
const store = () => useAccountStore.getState()
const rows = (table: string) =>
  holder.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[]
const history = () =>
  Object.fromEntries(
    [
      'accounts',
      'transactions',
      'account_reconciliations',
      'account_balance_history',
      'audit_log',
      'app_data_state',
    ].map((t) => [t, rows(t)])
  )
const data = { name: 'Synthetic', type: 'checking' as const, currency: 'USD' }
beforeEach(() => {
  holder.db = new Database(':memory:')
  holder.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(holder.db)
  holder.fail = ''
  useAccountStore.setState({
    accounts: [],
    archivedAccounts: [],
    error: null,
    lastReconciliation: null,
  })
})
afterEach(() => holder.db.close())
describe('native account domain real SQLite parity', () => {
  it.each([false, true])(
    'refuses malformed reconciliation account evidence with existing rows=%s',
    async (hasRows) => {
      holder.db.exec(
        "INSERT INTO accounts (id,name,type,currency,balance) VALUES ('bad','Bad','checking','US-D',0)"
      )
      if (hasRows)
        holder.db.exec(
          "INSERT INTO transactions (id,account_id,type,amount,currency,description,date) VALUES ('old','bad','expense',100,'US-D','Old','2026-01-01')"
        )
      const before = history()
      await expect(
        store().update('bad', { ...data, currency: 'US-D', balance: 0, observedDate: '2026-01-02' })
      ).rejects.toThrow('Account bad has invalid reconciliation ledger evidence')
      expect(history()).toEqual(before)
      await store().update('bad', { ...data, name: 'Corrected metadata', currency: 'US-D' })
      expect(rows('accounts')[0]).toMatchObject({
        name: 'Corrected metadata',
        currency: 'US-D',
        balance: 0,
      })
      expect(rows('transactions')).toEqual(before.transactions)
    }
  )
  it('preserves accepted account currency bytes on new reconciliation bridges', async () => {
    await store().add({ ...data, currency: ' usd ', balance: 1, observedDate: '2026-01-02' })
    expect(rows('transactions')[0]).toMatchObject({
      currency: ' usd ',
      amount: 100,
      type: 'income',
      date: '2026-01-02',
    })
    expect(rows('accounts')[0]).toMatchObject({ currency: ' usd ', balance: 100 })
  })
  it('requires explicit portfolio choice and audits ownership without balance/history writes', async () => {
    const before = history()
    await expect(store().add({ ...data, type: 'investment', balance: 0 })).rejects.toThrow(
      'explicit valuationMode'
    )
    expect(history()).toEqual(before)
    await store().add({
      ...data,
      type: 'investment',
      valuationMode: 'portfolio_snapshot',
      balance: 12,
    })
    const account = rows('accounts')[0]!,
      transactions = rows('transactions'),
      observations = rows('account_reconciliations')
    await store().update(account.id as string, {
      ...data,
      type: 'investment',
      valuationMode: 'cash_plus_holdings',
    })
    expect(rows('accounts')[0]).toMatchObject({
      balance: 1200,
      valuation_mode: 'cash_plus_holdings',
    })
    expect(rows('transactions')).toEqual(transactions)
    expect(rows('account_reconciliations')).toEqual(observations)
    expect(rows('audit_log')[rows('audit_log').length - 1]?.action).toBe('update')
    expect(store().lastReconciliation).toBeNull()
  })
  it('distinguishes omission, clear and value for nullable fields, including zero credit limit', async () => {
    await store().add({
      ...data,
      type: 'credit_card',
      balance: 0,
      creditLimit: 0,
      statementClosingDay: 7,
      paymentDueDay: 20,
      icon: 'wallet',
      color: 'blue',
    })
    const id = rows('accounts')[0]!.id as string
    await store().update(id, { ...data, type: 'credit_card' })
    expect(rows('accounts')[0]).toMatchObject({
      credit_limit: 0,
      statement_closing_day: 7,
      payment_due_day: 20,
      icon: 'wallet',
      color: 'blue',
    })
    const before = history()
    await expect(store().update(id, { ...data, clearIcon: true, icon: null })).rejects.toThrow(
      'conflicts'
    )
    expect(history()).toEqual(before)
    await store().update(id, {
      ...data,
      creditLimit: null,
      clearStatementClosingDay: true,
      paymentDueDay: null,
      icon: null,
      clearColor: true,
    })
    expect(rows('accounts')[0]).toMatchObject({
      credit_limit: null,
      statement_closing_day: null,
      payment_due_day: null,
      icon: null,
      color: null,
    })
  })
  it.each(['transactional', 'snapshot_only'] as const)(
    'preserves a newer %s balance when renaming an account without an observation',
    async (accountMode) => {
      await store().add({ ...data, balance: 100, accountMode, observedDate: '2025-01-01' })
      const id = store().accounts[0]!.id

      holder.db.transaction(() => {
        if (accountMode === 'transactional') {
          holder.db
            .prepare(
              `INSERT INTO transactions (id, account_id, type, amount, currency, date, description)
               VALUES ('payment', ?, 'income', 2000, 'USD', '2025-01-02', 'Payment')`
            )
            .run(id)
        }
        holder.db.prepare('UPDATE accounts SET balance = 12000 WHERE id = ?').run(id)
      })()
      const before = history()

      await expect(
        store().update(id, { ...data, name: 'Renamed', balance: 100 })
      ).resolves.toBeNull()

      expect(store().getById(id)).toMatchObject({ name: 'Renamed', balance: 12000 })
      expect(rows('transactions')).toEqual(before.transactions)
      expect(rows('account_reconciliations')).toEqual(before.account_reconciliations)
      expect(rows('account_balance_history')).toEqual(before.account_balance_history)
    }
  )

  it('keeps the newer snapshot balance while saving an older dated observation', async () => {
    await store().add({
      ...data,
      accountMode: 'snapshot_only',
      balance: 200,
      observedDate: '2025-02-15',
    })
    const id = store().accounts[0]!.id
    await store().update(id, { ...data, balance: 100, observedDate: '2025-01-15' })

    expect(store().getById(id)?.balance).toBe(20_000)
    expect(rows('account_balance_history')).toMatchObject([
      { account_id: id, date: '2025-02-15', balance: 20_000 },
      { account_id: id, date: '2025-01-15', balance: 10_000 },
    ])
    expect(rows('transactions')).toEqual([])

    await store().update(id, { ...data, balance: 300, observedDate: '2025-03-15' })
    expect(store().getById(id)?.balance).toBe(30_000)
  })

  it('promotes a newer backdated app observation past a later daily chart copy', async () => {
    await store().add({
      ...data,
      accountMode: 'snapshot_only',
      balance: 100,
      observedDate: '2025-01-31',
    })
    const id = store().accounts[0]!.id
    await store().snapshotBalances()
    await store().update(id, { ...data, balance: 150, observedDate: '2025-02-28' })

    expect(store().getById(id)?.balance).toBe(15_000)
    expect(rows('account_balance_history')).toMatchObject([
      { account_id: id, date: '2025-01-31', balance: 10_000 },
      { account_id: id, date: dayjs().format('YYYY-MM-DD'), balance: 10_000 },
      { account_id: id, date: '2025-02-28', balance: 15_000 },
    ])

    await store().update(id, { ...data, balance: 120, observedDate: '2025-02-15' })
    expect(store().getById(id)?.balance).toBe(15_000)
    expect(rows('account_balance_history')[3]).toMatchObject({
      account_id: id,
      date: '2025-02-15',
      balance: 12_000,
    })
  })

  it.each(['archive', 'remove'] as const)(
    'does not restore primary status after %s archives a linked account',
    async (action) => {
      await store().add({ ...data, balance: 100, observedDate: '2025-01-01' })
      const first = store().accounts[0]!.id
      await store().add({ ...data, name: 'Second' })
      const second = store().accounts.find((account) => account.name === 'Second')!.id
      await store().setPrimary(first)

      await store()[action](first)
      const archived = store().getById(first)
      await store().setPrimary(second)
      await store().unarchive(first)

      expect(store().accounts.filter((account) => account.is_primary === 1)).toEqual([
        expect.objectContaining({ id: second }),
      ])
      expect(archived).toMatchObject({ is_archived: 1, is_primary: 0 })
    }
  )

  it('clears legacy archived primary flags when selecting a primary account', async () => {
    holder.db.exec(
      `INSERT INTO accounts (id, name, type, currency, is_archived, is_primary)
       VALUES ('old', 'Old', 'checking', 'USD', 1, 1), ('new', 'New', 'checking', 'USD', 0, 0);`
    )

    await store().setPrimary('new')

    expect(store().getById('old')?.is_primary).toBe(0)
    expect(store().getById('new')?.is_primary).toBe(1)
  })

  it('restores a legacy archived primary without replacing the active primary', async () => {
    holder.db.exec(
      `INSERT INTO accounts (id, name, type, currency, is_archived, is_primary)
       VALUES ('old', 'Old', 'checking', 'USD', 1, 1), ('new', 'New', 'checking', 'USD', 0, 1);`
    )

    await store().unarchive('old')

    expect(store().getById('old')).toMatchObject({ is_archived: 0, is_primary: 0 })
    expect(store().getById('new')?.is_primary).toBe(1)
  })

  it('keeps the current primary when an archived account is selected', async () => {
    holder.db.exec(
      `INSERT INTO accounts (id, name, type, currency, is_archived, is_primary)
       VALUES ('old', 'Old', 'checking', 'USD', 1, 0), ('new', 'New', 'checking', 'USD', 0, 1);`
    )

    await expect(store().setPrimary('old')).rejects.toThrow('cannot be set as primary')
    expect(rows('accounts').map(({ id, is_primary }) => ({ id, is_primary }))).toEqual([
      { id: 'old', is_primary: 0 },
      { id: 'new', is_primary: 1 },
    ])
  })

  it('reconciles as of a date, retains later activity, discloses discrepancy, protects later anchors and rolls back failures', async () => {
    await store().add({ ...data, balance: 0 })
    const id = rows('accounts')[0]!.id as string
    holder.db
      .prepare(
        "INSERT INTO transactions (id, account_id, type, amount, currency, date, description) VALUES ('early', ?, 'income', 1000, 'USD', '2025-01-01', 'early'), ('later', ?, 'expense', 200, 'USD', '2025-02-01', 'later')"
      )
      .run(id, id)
    holder.db.prepare('UPDATE accounts SET balance = 777 WHERE id = ?').run(id)
    await store().update(id, { ...data, balance: 12, observedDate: '2025-01-31' })
    expect(rows('accounts')[0]?.balance).toBe(1000)
    expect(store().lastReconciliation).toMatchObject({
      asOfLedger: 1000,
      currentLedger: 800,
      adjustment: 200,
      currentBalanceAfter: 1000,
      storedVsLedgerDiscrepancy: -23,
      laterActivityRetained: -200,
    })
    await store().update(id, { ...data, balance: 10, observedDate: '2025-02-28' })
    const before = history()
    await expect(
      store().update(id, {
        ...data,
        name: 'Must rollback',
        balance: 13,
        observedDate: '2025-01-31',
      })
    ).rejects.toThrow('later anchor')
    expect(history()).toEqual(before)
    holder.fail = 'UPDATE account_reconciliations SET adjustment_transaction_id'
    await expect(
      store().update(id, { ...data, balance: 20, observedDate: '2025-03-31' })
    ).rejects.toThrow('Injected native failure')
    expect(history()).toEqual(before)
    expect(store().lastReconciliation).toBeNull()
  })
})

it('native reconciliation uses archived matched-leg dates and rejects corrupt pair evidence atomically', async () => {
  await store().add({ ...data, name: 'Source', balance: 0 })
  await store().add({ ...data, name: 'Destination', balance: 0 })
  const source = rows('accounts')[0]!.id as string,
    dest = rows('accounts')[1]!.id as string
  holder.db
    .prepare(
      `INSERT INTO transactions (id, account_id, type, amount, currency, date, description, transfer_to_account_id, matched_transaction_id, reporting_treatment)
    VALUES ('pair-source', ?, 'transfer', 1000, 'USD', '2025-01-30', 'original expense', ?, NULL, 'exclude_from_cashflow')`
    )
    .run(source, dest)
  holder.db
    .prepare(
      `INSERT INTO transactions (id, account_id, type, amount, currency, date, description, matched_transaction_id, transaction_kind, is_archived, reporting_treatment)
    VALUES ('pair-mirror', ?, 'income', 1000, 'USD', '2025-02-02', 'original income', 'pair-source', 'archived_transfer_mirror', 1, 'exclude_from_cashflow')`
    )
    .run(dest)
  holder.db.exec(
    "UPDATE transactions SET matched_transaction_id='pair-mirror' WHERE id='pair-source'"
  )
  const originals = rows('transactions')
  const result = await store().update(dest, {
    ...data,
    name: 'Destination',
    balance: 0,
    observedDate: '2025-01-31',
  })
  expect(result).toMatchObject({
    asOfLedger: 0,
    currentLedger: 1000,
    adjustment: 0,
    currentBalanceAfter: 1000,
    laterActivityRetained: 1000,
  })
  expect(rows('transactions')).toEqual(originals)
  holder.db.exec("UPDATE transactions SET amount=999 WHERE id='pair-mirror'")
  const before = history()
  await expect(
    store().update(dest, { ...data, balance: 0, observedDate: '2025-01-31' })
  ).rejects.toThrow('Broken or ambiguous')
  expect(history()).toEqual(before)
})
