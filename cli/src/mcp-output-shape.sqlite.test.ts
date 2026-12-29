// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => {
    const result = state.db!.prepare(sql.replace(/\$\d+/g, '?')).run(...params)
    return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
  },
  transaction: (fn: () => unknown) => state.db!.transaction(fn).immediate(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))
vi.mock('./notebook.js', () => ({
  readNote: vi.fn(),
  writeNote: vi.fn(),
  appendNote: vi.fn(),
  noteExists: vi.fn(),
  listNotes: vi.fn(),
}))
vi.mock('./notebook-path.js', () => ({ isSafeNotebookPathInput: () => true }))

import { builtInTools as tools } from './tools/index.js'

function run(name: string, input: Record<string, unknown> = {}) {
  const tool = tools.find((t) => t.name === name)!
  return tool.execute(tool.schema.parse(input))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
  const db = (state.db = new Database(':memory:'))
  db.pragma('foreign_keys = ON')
  runHostedTestMigrations(db)
  db.exec(`
    INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES ('main_currency','MXN','2026-01-01');
    INSERT INTO accounts (id,name,type,currency,balance,account_mode) VALUES
      ('cash','Efectivo','cash','MXN',203226,'transactional'),
      ('bank','BBVA','checking','MXN',1520000,'transactional'),
      ('sav','Ahorro','savings','MXN',3000000,'transactional'),
      ('usd','Wise','checking','USD',250000,'transactional');
    INSERT INTO accounts (id,name,type,currency,balance,credit_limit,account_mode,statement_closing_day,payment_due_day)
      VALUES ('card','Banamex Oro','credit_card','MXN',-3931319,6000000,'transactional',5,25);
    DELETE FROM categories;
    INSERT INTO manual_exchange_rates (id,from_currency,to_currency,rate_decimal,effective_from,created_at)
      VALUES ('r1','USD','MXN','17.25','2026-01-01','2026-01-01');
  `)
  const cats = [
    'Groceries',
    'Restaurants',
    'Delivery',
    'Coffee',
    'Bars',
    'Transport',
    'Fuel',
    'Rent',
    'Utilities',
    'Phone',
    'Health',
    'Gym',
    'Fun',
    'Travel',
    'Clothes',
    'Gifts',
    'Education',
    'Other',
  ]
  const ins = db.prepare("INSERT INTO categories (id,name,type) VALUES (?,?,'expense')")
  cats.forEach((c, i) => ins.run(`c${i}`, c))
  const tx = db.prepare(
    "INSERT INTO transactions (id,account_id,type,amount,currency,description,date,category_id) VALUES (?,?,'expense',?,?,?,?,?)"
  )
  for (let i = 0; i < 150; i += 1) {
    const day = String((i % 28) + 1).padStart(2, '0')
    const usd = i % 10 === 0
    tx.run(
      `t${i}`,
      usd ? 'usd' : i % 2 ? 'cash' : 'bank',
      10000 + i * 731,
      usd ? 'USD' : 'MXN',
      `Purchase ${i} merchant`,
      `2026-11-${day}`,
      `c${i % 18}`
    )
  }
  for (let i = 0; i < 40; i += 1) {
    tx.run(
      `d${i}`,
      'bank',
      8000 + i * 311,
      'MXN',
      `Recent ${i}`,
      `2026-12-0${(i % 8) + 1}`,
      `c${i % 18}`
    )
  }
  db.exec(`
    INSERT INTO transactions (id,account_id,type,amount,currency,description,date) VALUES
      ('inc1','bank','income',3500000,'MXN','Salary','2026-11-15'),('inc2','bank','income',3500000,'MXN','Salary','2026-12-01');
    INSERT INTO transaction_splits (id,transaction_id,category_id,amount) VALUES ('s1','t1','c0',5000),('s2','t1','c1',5731);
    INSERT INTO budgets (id,name,category_id,amount,period,currency) VALUES ('b1','Restaurants','c1',300000,'monthly','MXN'),('b2','Groceries','c0',500000,'monthly','MXN');
    INSERT INTO subscriptions (id,name,amount,currency,billing_cycle,next_billing_date,account_id,category_id,is_active) VALUES
      ('sub1','Netflix',22900,'MXN','monthly','2026-12-20','bank','c12',1),('sub2','Spotify',1099,'USD','monthly','2026-12-22','usd','c12',1),
      ('sub3','Smart Fit',69900,'MXN','monthly','2026-12-12','bank','c11',1);
    INSERT INTO goals (id,name,target_amount,current_amount,currency) VALUES ('g1','Emergency fund',12000000,7850000,'MXN');
    INSERT INTO credit_card_statements (id,account_id,statement_end_date,due_date,statement_balance,paid_amount,currency)
      VALUES ('st1','card','2026-11-05','2026-11-25',3000000,0,'MXN');
  `)
})
afterEach(() => {
  state.db?.close()
  vi.useRealTimers()
})

describe('spending summary: short by default, full on request', () => {
  const window = { start: '2026-11-01', end: '2026-11-30' }

  it('keeps completeness, currencies and top categories in the short form, with no raw report', async () => {
    const result = await run('get-spending-summary', window)
    expect(result).toMatchObject({
      success: true,
      detail: 'summary',
      complete: true,
      reason: null,
      mixedCurrency: true,
    })
    expect(result.totalsByCurrency.map((row: { currency: string }) => row.currency)).toEqual([
      'MXN',
      'USD',
    ])
    expect(result.report).toBeUndefined()
    expect(result.allocations).toBeUndefined()
    expect(result.contributors).toBeUndefined()
    expect(result.issues.length).toBeLessThanOrEqual(10)
    expect(result.issueCount).toBeGreaterThanOrEqual(result.issues.length)
    const perCurrency = new Map<string, number>()
    for (const row of result.byCategory as { currency: string; isRemainder?: true }[])
      if (!row.isRemainder) perCurrency.set(row.currency, (perCurrency.get(row.currency) ?? 0) + 1)
    expect([...perCurrency.values()].every((count) => count <= 5)).toBe(true)
    expect(result.byCategoryCount).toBeGreaterThan(result.byCategory.length)
    expect(JSON.stringify(result).length).toBeLessThan(20_000)
  })

  it('returns one report copy with detail "full" and pages it only on request', async () => {
    const full = await run('get-spending-summary', { ...window, detail: 'full' })
    expect(full.detail).toBe('full')
    expect(full.allocations).toBeUndefined()
    expect(full.report.allocations.length).toBeGreaterThan(50)
    expect(full.byCategory.length).toBe(full.byCategoryCount)

    const page = await run('get-spending-summary', {
      ...window,
      detail: 'full',
      limit: 5,
      offset: 2,
    })
    expect(page.report.allocations).toEqual(full.report.allocations.slice(2, 7))
    expect(page.paging).toBeDefined()
    expect(page.complete).toBe(full.complete)
  })

  it('refuses limit and offset on the short form instead of ignoring them', async () => {
    expect(await run('get-spending-summary', { ...window, limit: 5 })).toEqual({
      success: false,
      reason: 'detail_full_required',
      message: 'limit and offset page the full report; also pass detail: "full".',
    })
  })
})

describe('forecast: short by default, full on request', () => {
  it('drops the daily points but keeps the horizon end and conversion completeness', async () => {
    const short = await run('get-forecasted-cash-flow', { days: 30 })
    const full = await run('get-forecasted-cash-flow', { days: 30, detail: 'full' })
    expect(short.detail).toBe('summary')
    const [shortMxn] = short.forecastsByCurrency
    const [fullMxn] = full.forecastsByCurrency
    expect(shortMxn.points).toBeUndefined()
    expect(fullMxn.points).toHaveLength(31)
    expect(fullMxn.points.at(-1)).toMatchObject(shortMxn.endOfHorizon)
    expect(short.mainConversion.complete).toBe(full.mainConversion.complete)
    expect(short.mainConversion.converted).toBeUndefined()
    expect(JSON.stringify(short).length).toBeLessThan(JSON.stringify(full).length / 5)
  })
})

describe('automation-context: short by default, full on request', () => {
  it('caps lists, counts what it omitted and keeps the card dues contract', async () => {
    const short = await run('automation-context')
    const full = await run('automation-context', { detail: 'full' })
    expect(short.detail).toBe('summary')
    expect(short.accounts.rows.length).toBeLessThanOrEqual(25)
    expect(full.detail).toBe('full')
    expect(full.creditCards.statements.length).toBeGreaterThan(0)
    expect(JSON.stringify(short).length).toBeLessThan(JSON.stringify(full).length)
    expect(short.creditCards.summary.totalDueByCurrency).toEqual(
      full.creditCards.summary.totalDueByCurrency
    )
  })

  it('counts at most ten recent audits without reading their payloads in summary', async () => {
    const db = state.db!
    const auditPayload = vi.fn(() => '{"description":"Private purchase"}')
    db.function('audit_payload', { deterministic: true }, auditPayload)
    db.exec(`
      ALTER TABLE audit_log RENAME COLUMN after_json TO stored_after_json;
      ALTER TABLE audit_log ADD COLUMN after_json TEXT GENERATED ALWAYS AS (audit_payload()) VIRTUAL;
      WITH RECURSIVE entries(n) AS (
        VALUES (1) UNION ALL SELECT n + 1 FROM entries WHERE n < 12
      )
      INSERT INTO audit_log (id, entity, action)
      SELECT printf('audit-%02d', n), 'transaction', 'update' FROM entries;
    `)
    auditPayload.mockClear()

    const short = await run('automation-context', { detail: 'summary', redacted: true })
    expect(short.recentAuditEntries).toEqual({ count: 10, redacted: true })
    expect(auditPayload).not.toHaveBeenCalled()

    const full = await run('automation-context', { detail: 'full', redacted: true })
    expect(full.recentAuditEntries.count).toBe(short.recentAuditEntries.count)
    expect(full.recentAuditEntries.rows).toHaveLength(10)
    expect(full.recentAuditEntries.rows[0]).toMatchObject({
      id: 'audit-12',
      after: { description: '[REDACTED]' },
    })
  })

  it('reports missing audit history as a gap in summary and full detail', async () => {
    state.db!.exec('DROP TABLE audit_log')
    for (const detail of ['summary', 'full']) {
      const result = await run('automation-context', { detail })
      expect(result.recentAuditEntries.count).toBe(0)
      expect(result.gaps).toContainEqual(
        expect.objectContaining({ section: 'recentAuditEntries', severity: 'gap' })
      )
    }
  })

  it('never turns a card without a statement into a zero due', async () => {
    state.db!.exec('DELETE FROM credit_card_statements')
    const context = await run('automation-context')
    expect(context.creditCards.summary).toMatchObject({
      dueComplete: false,
      cardsWithUnknownDue: [{ id: 'card', currency: 'MXN' }],
      totalDueByCurrency: [
        { currency: 'MXN', amount: null, amountCentavos: null, dueComplete: false },
      ],
    })
  })

  it('keeps closed-statement due reasons, notes and totals across a local closing day', async () => {
    const db = state.db!
    db.exec(`
      DELETE FROM credit_card_statements;
      UPDATE accounts SET name = 'Closing', balance = -1500, credit_limit = NULL,
        statement_closing_day = 31, payment_due_day = NULL WHERE id = 'card';
      INSERT INTO accounts (id, name, type, currency, balance, statement_closing_day)
        VALUES ('blank', 'Blank', 'credit_card', 'MXN', -100, 31),
               ('missing', 'Missing', 'credit_card', 'MXN', -100, NULL),
               ('paid', 'Paid', 'credit_card', 'MXN', -100, NULL);
      INSERT INTO credit_card_statements
        (id, account_id, statement_end_date, due_date, statement_balance, minimum_payment,
         paid_amount, unattributed_paid_amount, currency, status)
        VALUES ('s-closing', 'card', '2026-02-28', '2026-04-05', 1500, 500, 250, 250, 'MXN', 'partial'),
               ('s-blank', 'blank', '2026-02-27', '2026-03-20', 100, 50, 0, 0, '  ', 'open'),
               ('s-paid', 'paid', '2026-02-28', '2026-03-30', 100, 50, 100, 100, 'MXN', 'paid');
    `)
    const before = db.serialize()
    const missing = { id: 'missing', name: 'Missing', reason: 'statement_missing' }
    const blank = { id: 'blank', name: 'Blank', reason: 'statement_currency_missing' }
    const staleNote =
      'Latest statement is older than the last closing date (or is paid and past due while the card still owes); amount due unknown.'
    const closingNotes = [
      {
        id: 'blank',
        dueKnown: false,
        dueNote: 'Statement has no stored currency; amount due unknown.',
      },
      { id: 'card', dueKnown: true, dueNote: null },
      { id: 'missing', dueKnown: false, dueNote: 'Statement missing; amount due unknown.' },
      { id: 'paid', dueKnown: true, dueNote: null },
    ]
    vi.setSystemTime(new Date(2026, 2, 30, 12))
    const status = await run('get-credit-card-status')
    expect(status.cards).toMatchObject(closingNotes)
    expect(status.cards[1]).toMatchObject({
      amountToPay: 12.5,
      minimumPaymentDue: 2.5,
      nextPaymentDueDate: '2026-04-05',
      currentPeriod: { basis: 'billing_cycle', startDate: '2026-03-01', endDate: '2026-03-30' },
    })
    expect(status.summary.cardsWithUnknownDue).toEqual([blank, missing])
    expect(status.message).toContain(
      'Statements due (known only; incomplete): 12.50 total, 2.50 minimum. Amount due unknown for: Blank (statement has no stored currency), Missing (statement missing).'
    )

    const context = (await run('automation-context', { detail: 'full' })).creditCards
    expect(context.cards).toMatchObject(closingNotes)
    expect(context.summary).toEqual({
      cardCount: 4,
      statementCount: 3,
      dueCount: 2,
      dueComplete: false,
      cardsWithUnknownDue: [
        { ...blank, currency: 'MXN' },
        { ...missing, currency: 'MXN' },
      ],
      totalDueByCurrency: [
        {
          currency: 'MXN',
          amount: 12.5,
          amountCentavos: 1250,
          dueComplete: false,
          cardsWithUnknownDue: [blank, missing],
        },
      ],
      paymentStatusCounts: { open: 0, partial: 1, paid: 1, overdue: 1 },
    })
    expect(context.dues.map(({ id }: { id: string }) => id)).toEqual(['s-blank', 's-closing'])
    expect(context.duesOmitted).toBe(0)
    expect(context.statementsOmitted).toBe(0)

    vi.setSystemTime(new Date(2026, 2, 31, 12))
    const aged = await run('get-credit-card-status', { accountId: 'card' })
    expect(aged.cards[0]).toMatchObject({
      id: 'card',
      dueKnown: false,
      dueNote: staleNote,
      amountToPay: null,
      minimumPaymentDue: null,
      nextPaymentDueDate: null,
      statementDueDate: '2026-04-05',
    })
    expect(aged.message).toBe(
      '1 credit card(s). Total balance: MXN 15.00. Statements due: unknown. Amount due unknown for: Closing (latest statement is outdated).'
    )
    const agedContext = (await run('automation-context')).creditCards
    expect(agedContext.cards).toMatchObject([
      closingNotes[0],
      { id: 'card', dueKnown: false, dueNote: staleNote },
      closingNotes[2],
      { id: 'paid', dueKnown: false, dueNote: staleNote },
    ])
    expect(agedContext.summary.totalDueByCurrency).toEqual([
      {
        currency: 'MXN',
        amount: null,
        amountCentavos: null,
        dueComplete: false,
        cardsWithUnknownDue: [
          blank,
          { id: 'card', name: 'Closing', reason: 'statement_outdated' },
          missing,
          { id: 'paid', name: 'Paid', reason: 'statement_outdated' },
        ],
      },
    ])
    expect(db.serialize().equals(before)).toBe(true)
  })
})

describe('receipts and previews carry units beside centavos', () => {
  it('update-transaction preview and receipt return amount, amountCentavos and currency', async () => {
    state
      .db!.prepare('UPDATE transactions SET amount = 25000, currency = ? WHERE id = ?')
      .run('MXN', 'd0')
    const input = { transactionId: 'd0', description: 'Corrected' }
    const preview = await run('update-transaction', { ...input, dryRun: true })
    for (const side of [preview.before, preview.after])
      expect(side).toMatchObject({ amount: 250, amountCentavos: 25000, currency: 'MXN' })
    const applied = await run('update-transaction', input)
    expect(applied.transaction).toMatchObject({
      amount: 250,
      amountCentavos: 25000,
      currency: 'MXN',
      description: 'Corrected',
    })
  })

  it('reconcile preview and apply publish the plan in units with Centavos beside it', async () => {
    const preview = await run('reconcile', { accountId: 'bank', actualBalance: 15000 })
    expect(preview.account).toMatchObject({ balance: 15200, balanceCentavos: 1520000 })
    for (const key of ['asOfLedger', 'currentLedger', 'adjustment', 'currentBalanceAfter']) {
      expect(preview[key]).toBe(preview[`${key}Centavos`] / 100)
    }
    const applied = await run('reconcile', {
      accountId: 'bank',
      actualBalance: 15000,
      apply: true,
      basis: 'effective_ledger',
    })
    expect(applied.applied).toBe(true)
    expect(applied.adjustment).toBe(applied.adjustmentCentavos / 100)
    expect(applied.currentBalanceAfter).toBe(applied.currentBalanceAfterCentavos / 100)
  })
})

describe('short summary keeps every breakdown honest', () => {
  const window = { start: '2026-11-01', end: '2026-11-30' }
  const cents = (value: number) => Math.round(value * 100)

  it('adds one remainder row per currency so category rows add up to the currency total', async () => {
    const result = await run('get-spending-summary', window)
    expect(result.byCategoryTruncated).toBe(true)
    expect(result.byCategoryNote).toContain('other categories')
    for (const { currency, totalExpenses } of result.totalsByCurrency as {
      currency: string
      totalExpenses: number
    }[]) {
      const rows = (
        result.byCategory as { currency: string; amount: number; isRemainder?: true }[]
      ).filter((row) => row.currency === currency)
      expect(rows.filter((row) => row.isRemainder)).toHaveLength(1)
      expect(rows.reduce((sum, row) => sum + cents(row.amount), 0)).toBe(cents(totalExpenses))
    }
    const full = await run('get-spending-summary', { ...window, detail: 'full' })
    expect(full.byCategoryTruncated).toBe(false)
    expect(full.byCategory.some((row: { isRemainder?: true }) => row.isRemainder)).toBe(false)
  })

  it.each(['account', 'month', 'none'] as const)(
    'returns the %s groups in the short form, without transaction ids',
    async (groupBy) => {
      const result = await run('get-spending-summary', { ...window, groupBy })
      expect(result.byCategory).toEqual([])
      expect(result.groups.length).toBe(result.groupCount)
      expect(result.groups.length).toBeGreaterThan(0)
      expect(result.detailNote).toContain('groups')
      for (const group of result.groups) {
        expect(group).toMatchObject({ complete: true, label: expect.any(String) })
        expect(group.transactionIds).toBeUndefined()
      }
      for (const { currency, totalExpenses } of result.totalsByCurrency as {
        currency: string
        totalExpenses: number
      }[]) {
        const sum = (
          result.groups as { nativeTotals: { currency: string; expenseCentavos: number }[] }[]
        )
          .flatMap((group) => group.nativeTotals)
          .filter((row) => row.currency === currency)
          .reduce((total, row) => total + row.expenseCentavos, 0)
        expect(sum).toBe(cents(totalExpenses))
      }
      if (groupBy === 'account')
        expect(result.groups.map((group: { label: string }) => group.label)).toContain('BBVA')
    }
  )
})

describe('reconciliation audit rows store raw centavos on both sides', () => {
  it('keeps before and after balances in the same unit and returns units only in the receipt', async () => {
    state.db!.exec(
      "INSERT INTO accounts (id,name,type,currency,balance,account_mode) VALUES ('snap','Snapshot','savings','MXN',100000,'snapshot_only')"
    )
    const applied = await run('reconcile', {
      accountId: 'snap',
      actualBalance: 1500,
      apply: true,
      basis: 'effective_ledger',
    })
    expect(applied.account).toMatchObject({ balance: 1500 - 500, balanceCentavos: 100000 })
    const audit = state
      .db!.prepare("SELECT before_json, after_json FROM audit_log WHERE action = 'reconcile'")
      .get() as { before_json: string; after_json: string }
    const before = JSON.parse(audit.before_json)
    const after = JSON.parse(audit.after_json)
    expect(before.balance).toBe(100000)
    expect(after.account.balance).toBe(100000)
    expect(after.storedBalanceEffect).toBe(after.storedBalanceEffectCentavos)
  })
})

describe('budget status: short by default, full on request', () => {
  const insertBudgets = (count: number) => {
    for (let i = 2; i < count; i += 1)
      state
        .db!.prepare(
          "INSERT INTO budgets (id,name,category_id,amount,period,currency) VALUES (?,?,?,?,'monthly','MXN')"
        )
        .run(`bx${i}`, `Budget ${String(i).padStart(2, '0')}`, `c${i % 18}`, 100000 + i * 5000)
  }

  it('gives one short row per budget with limit, spent, left, pace and completeness', async () => {
    const result = await run('get-budget-status', { asOf: '2026-11-15' })
    expect(result).toMatchObject({ detail: 'summary', budgetCount: 2, budgetsOmitted: 0 })
    const row = result.budgets.find((budget: { id: string }) => budget.id === 'b1')
    expect(row).toMatchObject({
      name: 'Restaurants',
      currency: 'MXN',
      period: 'monthly',
      budgetAmount: 3000,
      complete: true,
      reason: null,
      pace: { elapsedPercent: 50, usedPercent: row.percentUsed },
    })
    expect(row.spentAmount).toBe(row.budgetAmount - row.remaining)
    expect(row.spending).toBeUndefined()
    expect(row.contributors).toBeUndefined()
    expect(row.mainComparison.plan).toBeUndefined()
    expect(row.mainComparison.spending).toBeUndefined()
  })

  it('keeps the heavy evidence behind detail "full" and is far smaller by default', async () => {
    insertBudgets(12)
    const short = await run('get-budget-status')
    const full = await run('get-budget-status', { detail: 'full' })
    expect(full.detail).toBe('full')
    expect(full.budgets[0].spending.allocations).toBeDefined()
    expect(full.budgets[0].mainComparison.plan).toBeDefined()
    expect(short.budgets.map((budget: { id: string }) => budget.id)).toEqual(
      full.budgets.map((budget: { id: string }) => budget.id)
    )
    expect(JSON.stringify(short).length).toBeLessThan(JSON.stringify(full).length / 10)
    expect(short.totalsByCurrency).toEqual(full.totalsByCurrency)
  })

  it('names how many budgets it left out instead of dropping them silently', async () => {
    insertBudgets(30)
    const result = await run('get-budget-status')
    expect(result.budgets).toHaveLength(25)
    expect(result).toMatchObject({ budgetCount: 30, budgetsOmitted: 5 })
    expect(result.detailNote).toContain('first 25 of 30')
  })
})

describe('forecast message', () => {
  it('limits "no FX conversion" to the per-currency projections and names the combined one', async () => {
    const result = await run('get-forecasted-cash-flow', { days: 30 })
    expect(result.mainConversion.complete).toBe(true)
    expect(result.message).toContain('per-currency projections, which apply no FX conversion')
    expect(result.message).toContain(
      'combined MXN projection in mainConversion uses saved dated rates'
    )
    state.db!.exec(
      "INSERT INTO accounts (id,name,type,currency,balance,account_mode) VALUES ('eur','Euros','checking','EUR',50000,'transactional')"
    )
    const incomplete = await run('get-forecasted-cash-flow', { days: 30 })
    expect(incomplete.mainConversion.complete).toBe(false)
    expect(incomplete.message).toMatch(/combined MXN projection in mainConversion is incomplete \(/)
  })
})
