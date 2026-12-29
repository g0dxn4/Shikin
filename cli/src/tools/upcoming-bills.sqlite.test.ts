// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../backend-foundation-test-schema.js'

const holder = vi.hoisted(() => ({ db: null as unknown as Database.Database }))

vi.mock('../database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    holder.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: holder.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => holder.db.transaction(fn).immediate(),
}))

import { getUpcomingBills } from './upcoming-bills.js'

const call = (daysAhead = 30) =>
  getUpcomingBills.execute(getUpcomingBills.schema.parse({ daysAhead }))

function addRule(id: string, description: string, amount: number, nextDate: string) {
  holder.db
    .prepare(
      `INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, active, anchor_kind, anchor_day)
       VALUES (?, ?, ?, 'MXN', 'expense', 'monthly', ?, 'checking', 1, 'fixed_day', ?)`
    )
    .run(id, description, amount, nextDate, Number(nextDate.slice(8)))
}

function addOccurrence(
  id: string,
  ruleId: string,
  description: string,
  amount: number,
  date: string,
  status: string
) {
  holder.db
    .prepare(
      `INSERT INTO transactions (id, account_id, type, amount, currency, description, date, status, recurring_rule_id)
       VALUES (?, 'checking', 'expense', ?, 'MXN', ?, ?, ?, ?)`
    )
    .run(id, amount, description, date, status, ruleId)
}

function addStatement(id: string, accountId: string, dueDate: string, balance: number, paid = 0) {
  holder.db
    .prepare(
      `INSERT INTO credit_card_statements
       (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, paid_amount, unattributed_paid_amount, currency, status)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'MXN', 'open')`
    )
    .run(id, accountId, dueDate, dueDate, balance, paid, paid)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 9, 12))
  holder.db = new Database(':memory:')
  holder.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(holder.db)
  holder.db.exec(`
    INSERT OR REPLACE INTO settings (key, value) VALUES ('main_currency', 'MXN');
    INSERT INTO accounts (id, name, type, currency, balance)
      VALUES ('checking', 'Checking', 'checking', 'MXN', 0);
    INSERT INTO accounts (id, name, type, currency, balance, payment_due_day)
      VALUES ('card', 'Banamex Oro', 'credit_card', 'MXN', -500000, 25),
             ('card-guess', 'Liverpool', 'credit_card', 'MXN', -3931319, 15),
             ('card-clear', 'Clear Card', 'credit_card', 'MXN', 0, 12);
  `)
})

afterEach(() => {
  vi.useRealTimers()
  holder.db.close()
})

describe('get-upcoming-bills reads the saved schedule', () => {
  it.each([true, false])(
    'distinguishes shared transaction and statement IDs (configured %s)',
    async (configured) => {
      if (!configured) holder.db.exec("DELETE FROM settings WHERE key='main_currency'")
      addRule('rent', 'Rent', 100, '2026-12-10')
      addOccurrence('shared', 'rent', 'Rent', 100, '2026-12-10', 'pending')
      addStatement('shared', 'card', '2026-12-10', 200)
      addRule('gas', 'Gas', 400, '2026-12-11')
      addOccurrence('statement:shared', 'gas', 'Gas', 400, '2026-12-11', 'pending')
      const before = holder.db.serialize()
      const result = await call(2)
      expect(holder.db.serialize().equals(before)).toBe(true)
      expect(result.summary).toMatchObject({ count: 3, complete: true })
      expect(result.bills).toMatchObject([
        { id: 'shared', ruleId: 'rent' },
        { id: 'shared', statementId: 'shared' },
        { id: 'statement:shared', ruleId: 'gas' },
      ])
      const ids = result.bills.map(
        (bill: { id: string; conversionId?: string }) => bill.conversionId ?? bill.id
      )
      expect(new Set(ids).size).toBe(3)
      expect(ids[2]).toBe('statement:shared')
      expect(result.mainConversion).toMatchObject(
        configured
          ? {
              complete: true,
              totalCentavos: 700,
              converted: ids.map((id: string, index: number) => ({
                id,
                amountCentavos: [100, 200, 400][index],
              })),
            }
          : { complete: false, reason: 'main_currency_unconfigured', unresolvedIds: ids.sort() }
      )
    }
  )

  it.each(['CHF', 'MXN'])(
    'retains individual bills when their %s subtotal overflows',
    async (currency) => {
      addRule('large', 'Large bill', 5000000000000000, '2026-12-09')
      holder.db
        .prepare("UPDATE recurring_rules SET frequency = 'daily', currency = ?")
        .run(currency)
      holder.db.prepare("UPDATE accounts SET currency = ? WHERE id = 'checking'").run(currency)
      const before = holder.db.serialize()
      const result = await call(1)
      expect(result.bills).toHaveLength(2)
      expect(result.summary).toMatchObject({
        complete: false,
        totalsByCurrency: [{ currency, totalCentavos: null, complete: false }],
      })
      expect(result.mainConversion).toMatchObject({
        complete: false,
        reason: 'unsafe_amount',
        totalCentavos: null,
        knownTotalCentavos: null,
        unresolvedIds: result.bills.map((bill: { id: string }) => bill.id).sort(),
      })
      expect(holder.db.serialize().equals(before)).toBe(true)
    }
  )

  it('keeps a valid native total even when a valid rate would overflow the converted amount', async () => {
    addRule('large', 'Large bill', 5000000000000000, '2026-12-09')
    holder.db.exec(`UPDATE settings SET value='USD' WHERE key='main_currency';
      INSERT INTO manual_exchange_rates
        (id, from_currency, to_currency, rate_decimal, effective_from, created_at)
        VALUES ('mxn-usd', 'MXN', 'USD', '2', '2026-01-01', '2026-01-01T00:00:00Z')`)
    const result = await call(1)
    expect(result.summary.complete).toBe(true)
    expect(result.mainConversion).toMatchObject({
      complete: false,
      reason: 'unsafe_amount',
      nativeTotals: [{ currency: 'MXN', amountCentavos: 5000000000000000 }],
      totalCentavos: null,
      knownTotalCentavos: null,
    })
  })

  it('lists a saved occurrence on its saved date, not last expense plus 30 days', async () => {
    addRule('gnp', 'Seguro de auto GNP', 432000, '2026-12-20')
    // An older posted expense must not move the saved date.
    addOccurrence('old-gnp', 'gnp', 'Seguro de auto GNP', 432000, '2026-11-20', 'posted')

    const result = await call()

    expect(result.bills).toEqual([
      expect.objectContaining({
        name: 'Seguro de auto GNP',
        source: 'saved_schedule',
        status: 'scheduled',
        dueDate: '2026-12-20',
        daysUntilDue: 11,
        amount: 4320,
        amountCentavos: 432000,
        currency: 'MXN',
        ruleId: 'gnp',
      }),
    ])
    expect(result.summary.totalsByCurrency).toEqual([
      { currency: 'MXN', totalAmount: 4320, totalCentavos: 432000, complete: true },
    ])
    expect(result.summary.complete).toBe(true)
  })

  it('settles an occurrence only by a posted entry; pending stays owed', async () => {
    addRule('rent', 'Renta', 1200000, '2026-12-10')
    addOccurrence('rent-paid', 'rent', 'Renta', 1200000, '2026-12-10', 'posted')
    addRule('gym', 'Smart Fit', 59900, '2026-12-12')
    addOccurrence('gym-pending', 'gym', 'Smart Fit', 59900, '2026-12-12', 'pending')

    const result = await call()

    expect(result.paid).toEqual([
      expect.objectContaining({ name: 'Renta', status: 'paid', dueDate: '2026-12-10' }),
    ])
    expect(result.bills).toEqual([
      expect.objectContaining({ name: 'Smart Fit', status: 'pending', amountCentavos: 59900 }),
    ])
    expect(result.summary.totalsByCurrency).toEqual([
      { currency: 'MXN', totalAmount: 599, totalCentavos: 59900, complete: true },
    ])
  })

  it('marks an unrecorded past occurrence overdue', async () => {
    addRule('cfe', 'CFE', 85000, '2026-12-05')

    const result = await call()

    expect(result.bills).toEqual([
      expect.objectContaining({ name: 'CFE', status: 'overdue', daysUntilDue: -4 }),
      expect.objectContaining({ name: 'CFE', status: 'scheduled', dueDate: '2027-01-05' }),
    ])
  })

  it('lists an unpaid statement and keeps a balance guess out of the totals', async () => {
    addStatement('stmt-1', 'card', '2026-12-28', 250000, 50000)

    const result = await call()

    expect(result.bills).toEqual([
      expect.objectContaining({
        name: 'Banamex Oro payment',
        source: 'card_statement',
        status: 'unpaid',
        statementId: 'stmt-1',
        dueDate: '2026-12-28',
        amountCentavos: 200000,
      }),
    ])
    expect(result.estimated).toEqual([
      expect.objectContaining({
        name: 'Liverpool payment',
        basis: 'card_balance',
        dueDate: '2026-12-15',
        amountCentavos: 3931319,
        currency: 'MXN',
      }),
    ])
    expect(result.summary.totalsByCurrency).toEqual([
      { currency: 'MXN', totalAmount: 2000, totalCentavos: 200000, complete: true },
    ])
    expect(result.summary).toMatchObject({ count: 1, estimatedCount: 1 })
    expect(result.message).toContain('estimated')
  })

  it('reports a statement whose payments do not add up as unknown, never zero', async () => {
    addStatement('stmt-odd', 'card', '2026-12-28', 250000, 50000)
    holder.db
      .prepare('UPDATE credit_card_statements SET unattributed_paid_amount = 0 WHERE id = ?')
      .run('stmt-odd')

    const result = await call()

    expect(result.bills).toEqual([
      expect.objectContaining({ statementId: 'stmt-odd', amount: null, amountCentavos: null }),
    ])
    expect(result.summary).toMatchObject({
      complete: false,
      totalsByCurrency: [{ currency: 'MXN', totalAmount: null, complete: false }],
    })
    expect(result.summary.incompleteReasons).toContain('MXN total is unknown')
  })

  it('does not report a settled statement or add currencies together', async () => {
    addStatement('stmt-done', 'card', '2026-12-20', 250000, 250000)
    holder.db.exec(`
      INSERT INTO accounts (id, name, type, currency, balance)
        VALUES ('usd-card', 'USD Card', 'credit_card', 'USD', 0);
      INSERT INTO credit_card_statements
        (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, paid_amount, unattributed_paid_amount, currency, status)
        VALUES ('stmt-usd', 'usd-card', '2026-12-22', '2026-12-22', 10000, 0, 0, 0, 'USD', 'open');
    `)
    addRule('gnp', 'Seguro de auto GNP', 432000, '2026-12-20')

    const result = await call()

    expect(result.bills.map((bill: { name: string }) => bill.name)).toEqual([
      'Seguro de auto GNP',
      'USD Card payment',
    ])
    expect(result.summary.totalsByCurrency).toEqual([
      { currency: 'MXN', totalAmount: 4320, totalCentavos: 432000, complete: true },
      { currency: 'USD', totalAmount: 100, totalCentavos: 10000, complete: true },
    ])
    expect(result.message).toContain('no FX conversion was applied')
  })

  it('withholds the converted total when a recurring date cannot be projected', async () => {
    addRule('gnp', 'Seguro de auto GNP', 432000, '2026-12-20')
    // Legacy day 29 without a stored anchor: January 29 or the clamped date cannot be told apart.
    holder.db
      .prepare(
        `INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, active)
         VALUES ('legacy', 'Legacy', 100000, 'MXN', 'expense', 'monthly', '2026-12-29', 'checking', 1)`
      )
      .run()

    const result = await call(60)

    expect(result.summary).toMatchObject({ complete: false })
    expect(result.summary.incompleteReasons).toContain(
      'some recurring dates could not be projected; bills may be missing'
    )
    expect(result.mainConversion).toMatchObject({
      complete: false,
      totalCentavos: null,
      reason: 'recurring_dates_unresolved',
    })
  })

  it('warns about an impossible stored billing date without projecting or writing it', async () => {
    addRule('broken', 'Broken date', 10000, '2026-02-30')
    holder.db.exec(
      "UPDATE recurring_rules SET frequency = 'daily', end_date = '2026-03-01' WHERE id = 'broken'"
    )

    const result = await call()

    expect(result.bills).toEqual([])
    expect(result.summary).toMatchObject({ complete: false })
    expect(result.summary.incompleteReasons).toContain(
      'some recurring dates could not be projected; bills may be missing'
    )
    expect(result.mainConversion).toMatchObject({
      totalCentavos: null,
      reason: 'recurring_dates_unresolved',
    })
    expect(holder.db.prepare('SELECT id FROM transactions').all()).toEqual([])
  })

  it('gives an unknown statement amount a reason and no partial converted total', async () => {
    addRule('gnp', 'Seguro de auto GNP', 432000, '2026-12-20')
    addStatement('stmt-odd', 'card', '2026-12-28', 250000, 50000)
    holder.db
      .prepare('UPDATE credit_card_statements SET unattributed_paid_amount = 0 WHERE id = ?')
      .run('stmt-odd')

    const result = await call()

    expect(result.mainConversion).toMatchObject({
      complete: false,
      totalCentavos: null,
      reason: 'unknown_amount',
    })
  })

  it('reports a complete converted total when nothing is missing', async () => {
    addRule('gnp', 'Seguro de auto GNP', 432000, '2026-12-20')
    addStatement('stmt-1', 'card', '2026-12-28', 250000)

    const result = await call()

    expect(result.summary).toMatchObject({ complete: true })
    expect(result.mainConversion).toMatchObject({
      complete: true,
      totalCentavos: 682000,
      reason: null,
    })
  })

  it('lists an owed card with no statement and no due day as unknown and incomplete', async () => {
    holder.db.exec(`
      INSERT INTO accounts (id, name, type, currency, balance)
        VALUES ('card-nodue', 'Nu', 'credit_card', 'MXN', -150000);
    `)

    const result = await call()

    expect(result.bills).toEqual([])
    expect(result.dueDateUnknown).toEqual([
      expect.objectContaining({
        name: 'Nu payment',
        reason: 'payment_due_day_missing',
        dueDate: null,
        amountCentavos: 150000,
        currency: 'MXN',
      }),
    ])
    expect(result.summary).toMatchObject({ complete: false, dueDateUnknownCount: 1 })
    expect(result.summary.incompleteReasons).toEqual([
      '1 owed card(s) have no statement and no payment due day; due date unknown',
    ])
    expect(result.mainConversion).toMatchObject({ complete: false, totalCentavos: null })
    expect(result.message).toContain('incomplete: 1 owed card(s)')
  })

  it('still estimates a card whose only statement is already paid', async () => {
    holder.db
      .prepare(
        `INSERT INTO credit_card_statements
         (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, paid_amount, unattributed_paid_amount, currency, status)
         VALUES ('old', 'card-guess', '2026-10-15', '2026-11-15', 100000, 0, 100000, 100000, 'MXN', 'paid')`
      )
      .run()

    const result = await call()

    expect(result.estimated).toContainEqual(
      expect.objectContaining({ accountId: 'card-guess', dueDate: '2026-12-15' })
    )
  })
})
