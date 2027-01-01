// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { builtInTools } from './tools/index.js'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

function run(name: string, input: Record<string, unknown> = {}) {
  const tool = builtInTools.find((candidate) => candidate.name === name)!
  return tool.execute(tool.schema.parse(input))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 12, 12))
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO settings (key, value) VALUES ('main_currency', 'USD');
    INSERT INTO accounts
      (id, name, type, currency, balance, credit_limit, statement_closing_day, payment_due_day)
    VALUES ('card', 'Fixture Card', 'credit_card', 'USD', -4000, 50000, 10, 25);
    INSERT INTO credit_card_statements
      (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, currency)
    VALUES ('statement', 'card', '2026-05-10', '2026-05-25', 4000, 2500, 'USD');
  `)
})

afterEach(() => {
  state.db.close()
  vi.useRealTimers()
})

describe('credit card reads', () => {
  it('does not count foreign-denominated spending as card-currency spending', async () => {
    state.db.exec(`
      INSERT INTO transactions (id, account_id, type, amount, currency, date, description)
      VALUES ('home', 'card', 'expense', 2500, 'USD', '2026-12-11', 'Home');
    `)
    const before = await run('get-credit-card-status', { accountId: 'card' })
    expect(before.cards[0].currentPeriod).toMatchObject({ complete: true, spendingCentavos: 2500 })

    state.db.exec(`
      INSERT INTO transactions (id, account_id, type, amount, currency, date, description)
      VALUES ('foreign', 'card', 'expense', 1500, 'EUR', '2026-12-11', 'Foreign');
    `)
    const after = await run('get-credit-card-status', { accountId: 'card' })
    expect(after.cards[0]).toMatchObject({
      currentPeriodSpending: null,
      currentPeriod: {
        complete: false,
        reason: 'currency_mismatch',
        spending: null,
        spendingCentavos: null,
      },
    })
  })

  it('uses the closing schedule for a stale statement and labels an unscheduled window', async () => {
    state.db.exec(`
      INSERT INTO transactions (id, account_id, type, amount, currency, date, description)
      VALUES ('old', 'card', 'expense', 2500, 'USD', '2026-06-01', 'Earlier in the year'),
             ('new', 'card', 'expense', 600, 'USD', '2026-12-11', 'Current cycle');
    `)
    const status = await run('get-credit-card-status', { accountId: 'card' })
    expect(status.cards[0].currentPeriod).toMatchObject({
      startDate: '2026-12-11',
      endDate: '2026-12-12',
      complete: true,
      spendingCentavos: 600,
    })

    state.db.exec("UPDATE accounts SET statement_closing_day = NULL WHERE id = 'card'")
    const unscheduled = await run('get-credit-card-status', { accountId: 'card' })
    expect(unscheduled.cards[0].currentPeriodSpending).toBeNull()
    expect(unscheduled.cards[0].currentPeriod).toMatchObject({
      basis: 'since_last_statement',
      startDate: '2026-05-11',
      spendingCentavos: 3100,
    })
  })

  it('keeps aggregate availability unknown by currency when a limit is missing', async () => {
    state.db.exec(`
      INSERT INTO accounts (id, name, type, currency, balance, credit_limit) VALUES
        ('unknown', 'Unknown limit', 'credit_card', 'USD', -12000, NULL),
        ('zero', 'No credit line', 'credit_card', 'EUR', -1200, 0);
    `)
    const result = await run('get-credit-card-status')
    expect(result.summary.totalsByCurrency).toMatchObject([
      {
        currency: 'EUR',
        totalBalance: 12,
        totalLimit: 0,
        totalAvailable: -12,
        overallUtilization: null,
      },
      {
        currency: 'USD',
        totalBalance: 160,
        totalLimit: null,
        totalAvailable: null,
        overallUtilization: null,
      },
    ])
    expect(result.cards.find((card: { id: string }) => card.id === 'zero')).toMatchObject({
      creditLimit: 0,
      availableCredit: -12,
      utilizationPercent: null,
    })
  })

  it('explains a historical due date only using statements already closed', async () => {
    state.db.exec(`
      INSERT INTO credit_card_statements
        (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, currency)
      VALUES ('january', 'card', '2026-01-10', '2026-02-03', 900, 300, 'USD');
    `)
    const historical = await run('credit-card-cycle-explain', {
      accountId: 'card',
      asOf: '2026-01-10',
    })
    expect(historical).toMatchObject({
      latestStatement: { id: 'january', paymentStatus: 'open' },
      nextUpcomingDueDate: '2026-02-03',
    })
    const earlier = await run('credit-card-cycle-explain', {
      accountId: 'card',
      asOf: '2026-01-05',
    })
    expect(earlier).toMatchObject({ latestStatement: null, nextUpcomingDueDate: '2026-01-25' })
  })

  it('finds an effectively overdue statement below 1,000 newer paid rows', async () => {
    state.db.exec(`
      WITH RECURSIVE seq(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM seq WHERE n < 1001)
      INSERT INTO credit_card_statements
        (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, paid_amount,
         unattributed_paid_amount, currency, status)
      SELECT 'history-' || n, 'card', date('2020-01-01', '+' || n || ' days'),
             date('2020-02-01', '+' || n || ' days'), 100, 50,
             CASE WHEN n = 1 THEN 0 ELSE 100 END, CASE WHEN n = 1 THEN 0 ELSE 100 END,
             'USD', CASE WHEN n = 1 THEN 'open' ELSE 'paid' END
      FROM seq;
      UPDATE credit_card_statements SET paid_amount = 4000, unattributed_paid_amount = 4000
      WHERE id = 'statement';
    `)
    const result = await run('list-credit-card-statements', {
      accountId: 'card',
      status: 'overdue',
      limit: 1,
    })
    expect(result).toMatchObject({
      count: 1,
      statements: [{ id: 'history-1', status: 'open', paymentStatus: 'overdue' }],
    })
  })

  it('checks ambiguity among visible credit cards, not same-name ineligible accounts', async () => {
    state.db.exec(`
      INSERT INTO accounts (id, name, type, currency, balance, is_archived) VALUES
        ('a-bank', 'Duplicate', 'checking', 'USD', 0, 0),
        ('b-archived', 'Duplicate', 'credit_card', 'USD', 0, 1),
        ('c-active', 'Duplicate', 'credit_card', 'USD', 0, 0),
        ('d-active', 'Duplicate', 'credit_card', 'USD', 0, 0);
    `)
    const ambiguous = await run('list-credit-card-statements', { account: 'Duplicate' })
    expect(ambiguous).toMatchObject({ success: false, reason: 'account_match_ambiguous' })

    state.db.exec("UPDATE accounts SET is_archived = 1 WHERE id = 'd-active'")
    const unique = await run('list-credit-card-statements', { account: 'Duplicate' })
    expect(unique).toMatchObject({ success: true, count: 0 })

    state.db.exec("UPDATE accounts SET is_archived = 1 WHERE id = 'c-active'")
    const archived = await run('list-credit-card-statements', { account: 'Duplicate' })
    expect(archived).toMatchObject({ success: false, reason: 'account_archived' })
  })
})

describe('automation context reads', () => {
  it.each(['summary', 'full'])('withholds only unsafe currency totals in %s', async (detail) => {
    state.db.exec(`
      DELETE FROM credit_card_statements;
      UPDATE accounts SET balance = -9007199254740991 WHERE id = 'card';
      INSERT INTO accounts (id, name, type, currency, balance)
      VALUES ('other', 'Second', 'credit_card', 'USD', -2),
             ('third', 'Third', 'credit_card', 'USD', -1),
             ('safe', 'Safe', 'credit_card', 'EUR', -701);
      INSERT INTO credit_card_statements
        (id, account_id, statement_end_date, due_date, statement_balance, currency)
      SELECT id, id, '2026-12-10', '2026-12-25', -balance, currency FROM accounts;
      INSERT INTO investments
        (id, symbol, name, type, shares, quantity_decimal, avg_cost_basis, avg_cost_basis_decimal,
         cost_basis_known, currency)
      VALUES ('a', 'A', 'First', 'stock', 1, '1', 9007199254740991, '90071992547409.91', 1, 'USD'),
             ('b', 'B', 'Second', 'stock', 1, '1', 2, '0.02', 1, 'USD'),
             ('c', 'C', 'Third', 'stock', 1, '1', 1, '0.01', 1, 'USD'),
             ('d', 'D', 'Safe', 'stock', 1, '1', 701, '7.01', 1, 'EUR');
    `)
    const before = state.db.serialize()
    const result = await run('automation-context', { detail })
    expect(state.db.serialize().equals(before)).toBe(true)
    const safe = { currency: 'EUR', amount: 7.01, amountCentavos: 701 }
    const unsafe = { currency: 'USD', amount: null, amountCentavos: null }
    expect(result.creditCards.summary).toMatchObject({
      dueCount: 4,
      dueComplete: false,
      totalDueByCurrency: [
        { ...safe, dueComplete: true },
        { ...unsafe, dueComplete: false },
      ],
    })
    expect(result.support.debt.summary.totalDebtByCurrency).toMatchObject([
      safe,
      { ...unsafe, reason: 'unsafe_amount' },
    ])
    expect(result.support.investments.summary.costBasisByCurrency).toMatchObject([
      { ...safe, complete: true },
      { ...unsafe, complete: false, unknownHoldingCount: 0 },
    ])
    for (const section of ['creditCards', 'support.debt', 'support.investments']) {
      expect(result.gaps).toContainEqual(
        expect.objectContaining({ section, message: expect.stringMatching(/USD.*safe centavo/) })
      )
    }
    if (detail === 'full') {
      expect(result.creditCards.dues).toHaveLength(4)
      expect(result.support.debt.debts).toHaveLength(4)
      expect(result.support.investments.holdings[0].costBasisCentavos).toBe(Number.MAX_SAFE_INTEGER)
    }
  })

  it('retains the known subtotal when one position exceeds safe centavos', async () => {
    state.db.exec(`
      INSERT INTO investments
        (id, symbol, name, type, shares, quantity_decimal, avg_cost_basis, avg_cost_basis_decimal,
         cost_basis_known, currency)
      VALUES ('a', 'A', 'Large', 'stock', 2, '2', 9007199254740991, '90071992547409.91', 1, 'USD'),
             ('b', 'B', 'Other', 'stock', 1, '1', 2, '0.02', 1, 'USD');
    `)
    const result = await run('automation-context', { detail: 'full' })
    expect(result.support.investments.summary.costBasisByCurrency).toMatchObject([
      { currency: 'USD', amountCentavos: 2, complete: false, unknownHoldingCount: 1 },
    ])
    expect(result.support.investments.holdings).toMatchObject([
      { id: 'a', costBasisCentavos: null },
      { id: 'b', costBasisCentavos: 2 },
    ])
    expect(result.gaps).toContainEqual(expect.objectContaining({ section: 'support.investments' }))
  })

  it('reports all 51 dues and status counts before either presentation cap', async () => {
    state.db.exec(`
      DELETE FROM credit_card_statements;
      DELETE FROM accounts WHERE id = 'card';
      WITH RECURSIVE seq(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM seq WHERE n < 51)
      INSERT INTO accounts (id, name, type, currency, balance, statement_closing_day)
      SELECT 'card-' || n, 'Fixture ' || n, 'credit_card', 'USD', -100, 10 FROM seq;
      INSERT INTO credit_card_statements
        (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, currency)
      SELECT 'statement-' || id, id, '2026-12-10', '2026-12-25', 100, 50, 'USD' FROM accounts;
      INSERT INTO credit_card_statements
        (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment, currency)
      VALUES ('future', 'card-1', '2027-01-10', '2027-01-25', 10000, 5000, 'USD');
    `)
    const summary = await run('automation-context')
    const full = await run('automation-context', { detail: 'full' })
    const totals = {
      statementCount: 51,
      dueCount: 51,
      dueComplete: true,
      paymentStatusCounts: { open: 51, partial: 0, paid: 0, overdue: 0 },
      totalDueByCurrency: [
        { currency: 'USD', amount: 51, amountCentavos: 5100, dueComplete: true },
      ],
    }
    expect(summary.creditCards.summary).toMatchObject(totals)
    expect(full.creditCards.summary).toMatchObject(totals)
    expect(summary.creditCards.dues).toHaveLength(10)
    expect(summary.creditCards.duesOmitted).toBe(41)
    expect(full.creditCards.statements).toHaveLength(50)
    expect(full.creditCards.dues).toHaveLength(50)
    expect(full.creditCards.statementsOmitted).toBe(1)
    expect(full.creditCards.duesOmitted).toBe(1)

    state.db.exec("UPDATE credit_card_statements SET currency = '' WHERE id = 'statement-card-9'")
    const withUnknown = await run('automation-context')
    expect(withUnknown.creditCards.summary).toMatchObject({
      dueCount: 51,
      dueComplete: false,
      cardsWithUnknownDue: [{ id: 'card-9', reason: 'statement_currency_missing' }],
      totalDueByCurrency: [{ currency: 'USD', amountCentavos: 5000, dueComplete: false }],
    })
  })

  it('distinguishes exact holding cost from known zero and unknown cost', async () => {
    state.db.exec(`
      INSERT INTO investments
        (id, symbol, name, type, shares, quantity_decimal, avg_cost_basis, avg_cost_basis_decimal,
         cost_basis_known, currency)
      VALUES ('exact', 'EXACT', 'Exact', 'stock', 1000, '1000', 0, '0.004', 1, 'USD'),
             ('unknown', 'UNKNOWN', 'Unknown', 'stock', 10, '10', 0, NULL, 0, 'USD'),
             ('unknown-only', 'EURO', 'Euro', 'stock', 10, '10', 0, NULL, 0, 'EUR'),
             ('zero', 'ZERO', 'Zero', 'stock', 10, '10', 0, '0', 1, 'MXN');
    `)
    const result = await run('automation-context', { detail: 'full' })
    const investments = result.support.investments
    expect(investments.summary.costBasisByCurrency).toMatchObject([
      {
        currency: 'EUR',
        amount: null,
        amountCentavos: null,
        complete: false,
        unknownHoldingCount: 1,
      },
      { currency: 'MXN', amount: 0, amountCentavos: 0, complete: true, unknownHoldingCount: 0 },
      { currency: 'USD', amount: 4, amountCentavos: 400, complete: false, unknownHoldingCount: 1 },
    ])
    expect(investments.holdings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'exact',
          avgCostBasis: 0.004,
          costBasisCentavos: 400,
          costBasisKnown: true,
        }),
        expect.objectContaining({
          id: 'unknown',
          avgCostBasis: null,
          costBasisCentavos: null,
          costBasisKnown: false,
        }),
        expect.objectContaining({
          id: 'zero',
          avgCostBasis: 0,
          costBasisCentavos: 0,
          costBasisKnown: true,
        }),
      ])
    )
  })
})
