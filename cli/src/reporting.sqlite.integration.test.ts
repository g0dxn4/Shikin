// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { CASH_FLOW_SQL, isCashFlowEligible, type CashFlowCandidate } from '@shikin/finance-core'

// The actual readers run against SQLite, but never initialize app storage or notebooks.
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
import { reportingReadFailure } from './reporting-read.js'

function run(name: string, input: Record<string, unknown> = {}) {
  const tool = tools.find((tool) => tool.name === name)!
  return tool.execute(tool.schema.parse(input))
}
function snapshot() {
  const tables = state
    .db!.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[]
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      state.db!.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(),
    ])
  )
}
function expense(id: string, amount: number, currency = 'USD', category: string | null = 'food') {
  state
    .db!.prepare(
      `INSERT INTO transactions (id, account_id, type, amount, currency, description, date, category_id)
    VALUES (?, 'account', 'expense', ?, ?, ?, '2026-06-15', ?)`
    )
    .run(id, amount, currency, id, category)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-18T12:00:00Z'))
  const db = (state.db = new Database(':memory:'))
  db.pragma('foreign_keys = ON')
  runHostedTestMigrations(db)
  db.exec(`
    INSERT INTO settings (key,value,updated_at) VALUES ('main_currency','USD','2026-06-01');
    INSERT INTO accounts (id,name,type,currency,account_mode) VALUES ('account','Synthetic account','checking','USD','transactional');
    DELETE FROM categories;
    INSERT INTO categories (id,name,type) VALUES ('food','Food','expense'),('other','Other Expenses','expense');
    INSERT INTO budgets (id,name,category_id,amount,period) VALUES ('budget','Food','food',1000,'monthly');
  `)
  expense('split', 1001)
  db.exec(
    `INSERT INTO transaction_splits (id,transaction_id,category_id,amount) VALUES ('split-food', 'split', 'food', 401), ('split-other', 'split', 'other', 600)`
  )
  expense('unsplit', 199, 'USD', 'other')
})
afterEach(() => {
  state.db?.close()
  state.db = null
  vi.useRealTimers()
})

describe('itemized transaction category lookup', () => {
  it('shows the USD 7.99 category as a USD 6 split share and a USD 1.99 unsplit transaction', async () => {
    const result = await run('query-transactions', { categoryId: 'other' })
    expect(result).toMatchObject({
      success: true,
      count: 2,
      totalMatched: 2,
      hasMore: false,
      transactions: expect.arrayContaining([
        expect.objectContaining({
          id: 'split',
          amount: 10.01,
          currency: 'USD',
          category: 'Food',
          categoryMatchedAmount: 6,
          categoryMatchedAmountCentavos: 600,
          splits: expect.arrayContaining([
            expect.objectContaining({ categoryId: 'food', amount: 4.01, amountCentavos: 401 }),
            expect.objectContaining({ categoryId: 'other', amount: 6, amountCentavos: 600 }),
          ]),
        }),
        expect.objectContaining({
          id: 'unsplit',
          amount: 1.99,
          currency: 'USD',
          categoryMatchedAmount: 1.99,
          categoryMatchedAmountCentavos: 199,
          splits: [],
        }),
      ]),
    })

    const summary = await run('get-spending-summary', {
      scope: { categoryIds: ['other'] },
      asOf: '2026-06-18',
      currency: 'USD',
      detail: 'full',
    })
    expect(summary).toMatchObject({ complete: true, totalExpenses: 7.99, contributorCount: 2 })
    const scoped = await run('query-transactions', summary.contributorQuery)
    expect(scoped).toMatchObject({ success: true, totalMatched: 2 })
    for (const row of scoped.transactions) expect(row).not.toHaveProperty('categoryMatchedAmount')
  })

  it.each(['USDT', ' usdt '])('returns split and unsplit shares in stored %j', async (currency) => {
    const db = state.db!
    db.exec("UPDATE accounts SET currency = 'USDT' WHERE id = 'account'")
    db.prepare("UPDATE transactions SET currency = ? WHERE account_id = 'account'").run(currency)

    const result = await run('query-transactions', { categoryId: 'other' })
    expect(result).toMatchObject({
      success: true,
      totalMatched: 2,
      transactions: expect.arrayContaining([
        expect.objectContaining({
          id: 'split',
          currency,
          amount: 10.01,
          categoryMatchedAmount: 6,
          categoryMatchedAmountCentavos: 600,
        }),
        expect.objectContaining({
          id: 'unsplit',
          currency,
          amount: 1.99,
          categoryMatchedAmount: 1.99,
          categoryMatchedAmountCentavos: 199,
        }),
      ]),
    })
    for (const row of result.transactions) expect(row).not.toHaveProperty('categoryMatchIssue')
  })

  it('ignores a stale parent category and keeps itemized shares in their own currencies', async () => {
    state.db!.exec(`
      INSERT INTO categories (id,name,type) VALUES ('stale','Stale parent','expense');
      UPDATE transactions SET category_id = 'stale' WHERE id = 'split';
    `)
    expense('eur', 255, 'EUR', 'other')
    expect(await run('query-transactions', { categoryId: 'stale' })).toMatchObject({
      success: true,
      totalMatched: 0,
      transactions: [],
    })
    expect(await run('query-transactions', { categoryId: 'other' })).toMatchObject({
      success: true,
      totalMatched: 3,
      transactions: expect.arrayContaining([
        expect.objectContaining({
          id: 'split',
          currency: 'USD',
          categoryMatchedAmountCentavos: 600,
        }),
        expect.objectContaining({ id: 'eur', currency: 'EUR', categoryMatchedAmountCentavos: 255 }),
      ]),
    })
  })

  it('counts duplicate matching splits once and combines category, tag and dates through keyset pages', async () => {
    expense('untagged', 100, 'USD', 'other')
    expense('outside', 200, 'USD', 'other')
    state.db!.exec(`
      UPDATE transaction_splits SET amount = 350 WHERE id = 'split-other';
      INSERT INTO transaction_splits (id,transaction_id,category_id,amount)
        VALUES ('second-other', 'split', 'other', 250);
      UPDATE transactions SET tags = '["Receipt"]', created_at = '2026-06-15T13:00:00Z'
        WHERE id IN ('split', 'unsplit', 'outside');
      UPDATE transactions SET date = '2026-06-16' WHERE id = 'outside';
    `)
    const params = {
      categoryId: 'other',
      tag: 'Receipt',
      startDate: '2026-06-15',
      endDate: '2026-06-15',
      limit: 1,
    }
    const first = await run('query-transactions', params)
    expect(first).toMatchObject({
      success: true,
      totalMatched: 2,
      count: 1,
      hasMore: true,
      transactions: [{ id: 'unsplit', categoryMatchedAmountCentavos: 199 }],
    })
    const page = { ...params, tag: 'receipt', cursor: first.nextCursor }
    expect(await run('query-transactions', page)).toMatchObject({
      success: true,
      totalMatched: 2,
      count: 1,
      hasMore: false,
      nextCursor: null,
      transactions: [{ id: 'split', amount: 10.01, categoryMatchedAmountCentavos: 600 }],
    })

    expect(await run('query-transactions', { ...page, categoryId: 'food' })).toMatchObject({
      success: false,
      reason: 'cursor_filter_mismatch',
    })
    state.db!.exec("UPDATE transaction_splits SET amount = 251 WHERE id = 'second-other'")
    expect(await run('query-transactions', page)).toMatchObject({
      success: false,
      reason: 'cursor_stale',
    })
  })

  it.each([
    [
      "UPDATE transaction_splits SET amount = 400 WHERE id = 'split-food'",
      'invalid_category_allocations',
    ],
    [
      "UPDATE transaction_splits SET amount = -1 WHERE id = 'split-food'",
      'invalid_category_allocations',
    ],
    [
      "UPDATE transaction_splits SET amount = 400.5 WHERE id = 'split-food'",
      'invalid_category_allocations',
    ],
    ["UPDATE transactions SET currency = '' WHERE id = 'split'", 'invalid_currency_data'],
    ["UPDATE transactions SET currency = 'US-D' WHERE id = 'split'", 'invalid_currency_data'],
  ])('withholds the matched share without hiding the parent for %s', async (sql, issue) => {
    state.db!.exec(sql)
    expect(await run('query-transactions', { categoryId: 'other' })).toMatchObject({
      success: true,
      totalMatched: 2,
      transactions: expect.arrayContaining([
        expect.objectContaining({
          id: 'split',
          amount: 10.01,
          categoryMatchedAmount: null,
          categoryMatchedAmountCentavos: null,
          categoryMatchIssue: issue,
          splits: expect.arrayContaining([
            expect.objectContaining({ categoryId: 'other', amountCentavos: 600 }),
          ]),
        }),
        expect.objectContaining({ id: 'unsplit', categoryMatchedAmountCentavos: 199 }),
      ]),
    })
  })
})

describe('gross reporting cross-reader SQLite parity', () => {
  it('matches canonical eligibility including staged, technical, excluded and invalid states', async () => {
    const candidates: CashFlowCandidate[] = [
      { type: 'expense' },
      { type: 'income', status: '\u00a0CLEARED\t' },
      { type: 'expense', status: '' },
      { type: 'expense', status: 'pending' },
      { type: 'expense', ledgerTreatment: 'staged_no_balance_impact' },
      { type: 'expense', reportingTreatment: 'exclude_from_cashflow' },
      { type: 'income', transactionKind: 'reconciliation_bridge' },
      { type: 'expense', transactionKind: 'archived_transfer_mirror' },
      { type: 'expense', isArchived: 1 },
      { type: 'expense', isArchived: 2 },
      { type: 'expense', status: 'invalid' },
      { type: 'expense', ledgerTreatment: 'invalid' as never },
      { type: 'expense', reportingTreatment: 'invalid' as never },
      { type: 'expense', transactionKind: 'invalid' as never },
      { type: 'transfer' },
    ]
    for (const [index, candidate] of candidates.entries()) {
      expense(`matrix-${index}`, 100)
      try {
        state
          .db!.prepare(
            `UPDATE transactions SET type = ?, status = ?, ledger_treatment = ?, reporting_treatment = ?, transaction_kind = ?, is_archived = ? WHERE id = ?`
          )
          .run(
            candidate.type,
            candidate.status ?? 'posted',
            candidate.ledgerTreatment ?? 'normal',
            candidate.reportingTreatment ?? 'normal',
            candidate.transactionKind ?? 'standard',
            candidate.isArchived ?? 0,
            `matrix-${index}`
          )
      } catch (error) {
        // Latest schema rejects invalid enum evidence at write time rather than allowing
        // old nullable malformed rows. Retain the eligibility proof for accepted rows.
        expect(String(error)).toMatch(/Invalid transaction|constraint failed/)
        state.db!.prepare('DELETE FROM transactions WHERE id = ?').run(`matrix-${index}`)
        continue
      }
      const included = state
        .db!.prepare(`SELECT t.id FROM transactions t WHERE ${CASH_FLOW_SQL} AND t.id = ?`)
        .get(`matrix-${index}`)
      expect(Boolean(included), JSON.stringify(candidate)).toBe(isCashFlowEligible(candidate))
    }
    const summary = await run('get-spending-summary')
    expect(summary.totalExpenses).toBe(13)
    expect(summary.totalIncome).toBe(0)
    expect(
      (await run('get-spending-recap', { type: 'monthly' })).totalsByCurrency[0]
    ).toMatchObject({ totalExpenses: 13, totalIncome: 0 })
    expect((await run('analyze-spending-trends')).months[0]).toMatchObject({
      totalExpenses: 13,
      totalIncome: 0,
    })
    expect((await run('get-budget-status')).budgets[0].spentAmount).toBe(5.01)
  })

  it('allocates split categories once, preserves centavos and agrees across summary/recap/trends/budget/sanity', async () => {
    const before = snapshot()
    const summary = await run('get-spending-summary')
    const recap = await run('get-spending-recap', { type: 'monthly' })
    const trends = await run('analyze-spending-trends')
    const budget = await run('get-budget-status')
    const sanity = await run('finance-sanity-check', { otherExpensesThreshold: 7 })
    expect(summary).toMatchObject({ basis: 'gross_cashflow', totalExpenses: 12, netSavings: -12 })
    expect(summary.byCategory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'Food', amount: 4.01, transactionCount: 1 }),
        expect.objectContaining({ category: 'Other Expenses', amount: 7.99, transactionCount: 2 }),
      ])
    )
    expect(recap.totalsByCurrency[0]).toMatchObject({ totalExpenses: 12, savings: -12 })
    expect(recap.recap.summary).toContain('deficit -$12.00')
    expect(recap.recap.summary).toContain('gross_cashflow')
    expect(recap.totalsByCurrency[0].topCategories).toEqual(
      expect.arrayContaining([expect.objectContaining({ category: 'Food', total: 4.01 })])
    )
    expect(trends.months[0]).toMatchObject({
      totalExpenses: 12,
      topCategories: expect.arrayContaining([
        expect.objectContaining({ category: 'Food', amount: 4.01 }),
      ]),
    })
    expect(budget.budgets[0]).toMatchObject({ spentAmount: 4.01 })
    expect(sanity.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'high_other_expenses',
          amountCentavos: 799,
          currency: 'USD',
        }),
      ])
    )
    expect(snapshot()).toEqual(before)
  })

  it('counts a parent only once within a category containing multiple splits', async () => {
    state.db!.exec(
      "UPDATE transaction_splits SET amount = 201 WHERE id = 'split-food'; INSERT INTO transaction_splits (id,transaction_id,category_id,amount) VALUES ('second-food', 'split', 'food', 200)"
    )
    const summary = await run('get-spending-summary')
    expect(summary.byCategory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'Food', amount: 4.01, transactionCount: 1 }),
      ])
    )
    const recap = await run('get-spending-recap', { type: 'monthly' })
    expect(recap.totalsByCurrency[0].topCategories).toEqual(
      expect.arrayContaining([expect.objectContaining({ category: 'Food', total: 4.01, count: 1 })])
    )
  })

  it('never mixes currencies and reports signed deficits in mixed-currency recaps', async () => {
    expense('eur', 501, 'EUR', 'other')
    const summary = await run('get-spending-summary')
    const recap = await run('get-spending-recap', { type: 'monthly' })
    expect(summary.totalExpenses).toBeNull()
    expect(summary.totalsByCurrency).toEqual([
      { currency: 'EUR', totalExpenses: 5.01, totalIncome: 0, netSavings: -5.01 },
      { currency: 'USD', totalExpenses: 12, totalIncome: 0, netSavings: -12 },
    ])
    expect(recap.totalsByCurrency.map((row: { savings: number }) => row.savings)).toEqual([
      -5.01, -12,
    ])
    expect(recap.recap.summary).toContain('deficit')
    const sanity = await run('finance-sanity-check', { otherExpensesThreshold: 7 })
    expect(
      sanity.findings.filter((row: { type: string }) => row.type === 'high_other_expenses')
    ).toEqual([expect.objectContaining({ amountCentavos: 799, currency: 'USD' })])
    expense('eur-food', 100, 'EUR')
    expect(await run('get-budget-status')).toMatchObject({
      success: false,
      complete: false,
      reason: 'budget_currency_conversion_required',
    })
  })

  it.each([
    {
      name: 'currency before an invalid amount on the same first row',
      sql: "UPDATE transactions SET currency = '', amount = 9007199254740992 WHERE id = 'z-first'",
      reason: 'invalid_currency_data',
      transactionId: 'z-first',
    },
    {
      name: 'the first invalid allocation before a later invalid currency',
      sql: "UPDATE transactions SET amount = -1 WHERE id = 'z-first'; UPDATE transactions SET currency = '' WHERE id = 'a-later'",
      reason: 'invalid_category_allocations',
      transactionId: 'z-first',
    },
    {
      name: 'invalid splits before overflow on the same row and later invalid currency',
      sql: "INSERT INTO transaction_splits (id, transaction_id, category_id, amount) VALUES ('bad-split', 'm-second', 'food', 2); UPDATE transactions SET currency = '' WHERE id = 'a-later'",
      reason: 'invalid_category_allocations',
      transactionId: 'm-second',
    },
    {
      name: 'the first overflowing row before a later invalid currency',
      sql: "UPDATE transactions SET currency = '' WHERE id = 'a-later'",
      reason: 'unsafe_cashflow_total',
      transactionId: 'm-second',
    },
  ])('preserves first-failure precedence: $name', ({ sql, reason, transactionId }) => {
    state.db!.exec('DELETE FROM transaction_splits; DELETE FROM transactions')
    expense('z-first', Number.MAX_SAFE_INTEGER)
    expense('m-second', 1)
    expense('a-later', 1)
    state.db!.exec(sql)

    expect(reportingReadFailure('2026-06-01', '2026-06-30')).toEqual({
      success: false,
      complete: false,
      basis: 'gross_cashflow',
      reason,
      transactionIds: [transactionId],
      message: `Gross cash-flow report is incomplete: transaction ${transactionId} has invalid currency, centavo totals or category allocations. No partial totals are reported.`,
    })
  })

  it.each([
    "UPDATE transaction_splits SET amount = 400 WHERE id = 'split-food'",
    "UPDATE transaction_splits SET amount = -1 WHERE id = 'split-food'",
    "UPDATE transaction_splits SET amount = 400.5 WHERE id = 'split-food'",
    "UPDATE transactions SET currency = '' WHERE id = 'split'",
    "UPDATE transactions SET currency = 'US D' WHERE id = 'split'",
    'DELETE FROM transaction_splits; UPDATE transactions SET amount = 9007199254740991',
  ])('withholds complete reports for malformed data: %s', async (sql) => {
    state.db!.exec(sql)
    const before = snapshot()
    for (const name of [
      'get-spending-summary',
      'analyze-spending-trends',
      'get-budget-status',
      'finance-sanity-check',
      'get-spending-recap',
      'save-spending-recap',
    ]) {
      if (sql.includes('9007199254740991') && name === 'get-spending-summary') {
        await expect(run(name), name).rejects.toThrow(/safe integer|Unsafe|exceeds safe/)
      } else if (sql.includes('9007199254740991') && name === 'get-budget-status') {
        // Selected Food remains one safe-integer parent despite the all-category overflow.
        expect(
          (await run(name, { detail: 'full' })).budgets[0].spending.budgetUsage.amountCentavos
        ).toBe(Number.MAX_SAFE_INTEGER)
      } else {
        expect(
          await run(name, name.includes('recap') ? { type: 'monthly' } : {}),
          name
        ).toMatchObject({ success: false, complete: false })
      }
    }
    expect(snapshot()).toEqual(before)
  })

  it('rolls back the recap when its required audit write fails', async () => {
    state.db!.exec(
      `CREATE TRIGGER reject_recap_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`
    )
    const before = snapshot()
    await expect(run('save-spending-recap', { type: 'monthly' })).rejects.toThrow(
      'test audit failure'
    )
    expect(snapshot()).toEqual(before)
  })

  it('saves only recap/audit tables, reuses ULIDs, refreshes new currencies, and leaves legacy duplicates intact', async () => {
    const before = snapshot()
    const read = await run('get-spending-recap', { type: 'monthly' })
    expect(snapshot()).toEqual(before)
    expect(read.recap.id).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/)
    const saved = await run('save-spending-recap', { type: 'monthly' })
    const after = snapshot()
    expect(
      Object.keys(after).filter(
        (table) => JSON.stringify(after[table]) !== JSON.stringify(before[table])
      )
    ).toEqual(['audit_log', 'recaps'])
    expect(after.audit_log).toHaveLength(1)
    expect(after.recaps).toHaveLength(1)
    expect((after.audit_log as { action: string }[])[0].action).toBe('create')
    const again = await run('save-spending-recap', { type: 'monthly' })
    expect(again.recap.id).toBe(saved.recap.id)
    expect(snapshot()).toEqual(after)
    // Simulate a pre-existing older duplicate. Never silently consolidate history.
    state
      .db!.prepare(
        `INSERT INTO recaps SELECT '01ARZ3NDEKTSV4RRFFQ69G5FAV', type, period_start, period_end, title, summary, highlights_json, '2026-01-01', basis, currency_scope FROM recaps`
      )
      .run()
    expense('new-currency', 201, 'EUR', 'other')
    const refreshed = await run('save-spending-recap', { type: 'monthly' })
    expect(refreshed.recap.id).toBe(saved.recap.id)
    expect(refreshed.recap.currencies).toEqual(['EUR', 'USD'])
    expect(snapshot().recaps).toHaveLength(2)
    expect(snapshot().audit_log).toHaveLength(2)
    expect((snapshot().audit_log as { action: string }[])[1].action).toBe('replace')
  })
})
