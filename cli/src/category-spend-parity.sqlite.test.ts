// @vitest-environment node
import Database from 'better-sqlite3'
import { CASH_FLOW_SQL, LINKED_REPAYMENT_SQL, projectScopedReport, resolveReportWindow } from '@shikin/finance-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { setExchangeRate, setMainCurrency } from './fx-service.js'
import { REPORTED_CASH_FLOW_SQL, readConvertedCashFlow, readNativeCategorySpend } from './reporting-read.js'
import { loadScopedDataset } from './scoped-report-read.js'
import { builtInTools as tools } from './tools/index.js'

// Real migrations and SQL; the database boundary points only at owned in-memory SQLite.
const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => {
    const result = state.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params)
    return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
  },
  transaction: (fn: () => unknown) => state.db.transaction(fn).immediate(),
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

const today = '2026-06-18'
const juneStart = '2026-06-01'
const juneEnd = '2026-06-30'

function run(name: string, input: Record<string, unknown> = {}) {
  const tool = tools.find((tool) => tool.name === name)!
  return tool.execute(tool.schema.parse(input))
}

function tx(
  id: string,
  amount: number,
  date = today,
  category: string | null = 'food',
  account = 'mxn',
  type = 'expense'
) {
  state.db.prepare(`
    INSERT INTO transactions (id, account_id, type, amount, currency, description, date, category_id)
    VALUES (?, ?, ?, ?, (SELECT currency FROM accounts WHERE id = ?), ?, ?, ?)
  `).run(id, account, type, amount, account, id, date, category)
}

function split(id: string, parent: string, category: string, amount: number) {
  state.db.prepare(`
    INSERT INTO transaction_splits (id, transaction_id, category_id, amount) VALUES (?, ?, ?, ?)
  `).run(id, parent, category, amount)
}

function budget(category: string | null, scope = JSON.stringify(category ? { categoryIds: [category] } : {})) {
  state.db.prepare(`
    INSERT INTO budgets (id, name, category_id, amount, currency, period, scope_json)
    VALUES ('plan', 'Fixture plan', ?, 50000, 'MXN', 'monthly', ?)
  `).run(category, scope)
}

function rate() {
  // Give the two provenance writes distinct times; sanity orders them by timestamp then ID.
  vi.setSystemTime(new Date(2026, 5, 18, 11, 59, 59))
  try {
    setExchangeRate({
      fromCurrency: 'USD',
      toCurrency: 'MXN',
      rateDecimal: '18.5',
      effectiveFrom: '2026-05-15',
      today,
      auditNote: 'Synthetic fixture rate',
      acknowledgeHistoricalChange: true,
    })
  } finally {
    vi.setSystemTime(new Date(2026, 5, 18, 12))
  }
}

function core(start = juneStart, end = juneEnd) {
  return projectScopedReport({
    dataset: loadScopedDataset(),
    scope: {},
    basis: 'gross_cashflow',
    currency: 'MXN',
    groupBy: 'category',
    window: resolveReportWindow({ start, end, asOf: today, through: 'period_end' }),
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 5, 18, 12))
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    DELETE FROM categories;
    INSERT INTO categories (id, name, type) VALUES
      ('food', 'Food', 'expense'), ('transport', 'Transport', 'expense'),
      ('z-coffee', 'Coffee', 'expense'), ('a-coffee', 'coffee', 'expense'),
      ('a-other', 'Other', 'expense'), ('b-other', 'Other Expenses', 'expense'),
      ('gone', 'Gone', 'expense');
    INSERT INTO subcategories (id, category_id, name) VALUES
      ('food-snacks', 'food', 'Snacks'), ('transport-snacks', 'transport', 'Snacks');
    INSERT INTO accounts (id, name, type, currency) VALUES
      ('mxn', 'Peso cash', 'checking', 'MXN'), ('usd', 'Dollar cash', 'checking', 'USD'),
      ('archive', 'Old peso account', 'checking', 'MXN');
  `)
  setMainCurrency('MXN')
})

afterEach(() => {
  state.db.close()
  vi.useRealTimers()
})

function seedCategoryLedger() {
  rate()
  budget('food')
  tx('march-food', 1000, '2026-03-10')
  tx('may-food', 2000, '2026-05-01')
  tx('may-no-fx', 101, '2026-05-10', 'food', 'usd')
  tx('may-transport', 1000, '2026-05-31', 'transport')
  tx('june-first', 3001, juneStart, 'transport')
  tx('other', 26000, '2026-06-04', 'a-other')
  tx('archived-account', 1000, '2026-06-09', 'food', 'archive')
  tx('mxn-split', 6001, '2026-06-15', null)
  split('mxn-a', 'mxn-split', 'food', 4001)
  split('mxn-b', 'mxn-split', 'transport', 2000)
  tx('usd-split', 100, '2026-06-16', 'b-other', 'usd')
  split('sp-a', 'usd-split', 'food', 33)
  split('sp-b', 'usd-split', 'transport', 33)
  split('sp-c', 'usd-split', 'z-coffee', 34)
  tx('refund', 1500, '2026-06-17', 'food', 'mxn', 'income')
  tx('deleted-category', 350, '2026-06-17', 'gone')
  tx('uncategorized', 450, today, null)
  tx('food-today', 7001)
  tx('Coffee', 12001, today, 'z-coffee')
  tx('coffee', 12001, today, 'a-coffee')
  tx('other-expenses', 30000, today, 'b-other')
  tx('pending', 10000, '2026-06-10', null)
  tx('staged', 10000, '2026-06-11', null)
  tx('excluded', 10000, '2026-06-12', null)
  tx('archived', 90000, today, 'food')
  tx('transfer', 90000, today, null, 'mxn', 'transfer')
  tx('future-food', 8001, '2026-06-25')
  tx('june-last', 2500, juneEnd, 'a-other')
  tx('july-first', 90000, '2026-07-01', 'food')
  state.db.exec(`
    UPDATE accounts SET is_archived = 1 WHERE id = 'archive';
    UPDATE transactions SET subcategory_id = 'food-snacks' WHERE id = 'food-today';
    UPDATE transactions SET subcategory_id = 'transport-snacks' WHERE id = 'june-first';
    UPDATE transactions SET status = 'pending' WHERE id = 'pending';
    UPDATE transactions SET ledger_treatment = 'staged_no_balance_impact' WHERE id = 'staged';
    UPDATE transactions SET reporting_treatment = 'exclude_from_cashflow' WHERE id = 'excluded';
    UPDATE transactions SET is_archived = 1 WHERE id = 'archived';
    UPDATE transactions SET transfer_to_account_id = 'archive' WHERE id = 'transfer';
    DELETE FROM categories WHERE id = 'gone';
  `)
}

function normalizeGenerated(value: unknown): unknown {
  const ids = new Map<string, string>()
  function visit(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(visit)
    if (item !== null && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, visit(child)]))
    }
    if (typeof item !== 'string') return item
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(item)) {
      return '<ISO timestamp>'
    }
    return item.replace(/\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g, (id) => {
      if (!ids.has(id)) ids.set(id, `<generated id ${ids.size + 1}>`)
      return ids.get(id)!
    })
  }
  return visit(value)
}

// Block A: complete public results on the original SQL, including array order.
describe('A: public characterization', () => {
  beforeEach(seedCategoryLedger)

  it.each([
    ['trends-3', 'analyze-spending-trends', { months: 3 }],
    ['trends-12', 'analyze-spending-trends', { months: 12 }],
    ['recap-june', 'get-spending-recap', { type: 'monthly' }],
    ['recap-may', 'get-spending-recap', { type: 'monthly', period: '2026-05-20' }],
    ['recap-week', 'get-spending-recap', { type: 'weekly' }],
    ['anomalies', 'get-spending-anomalies', {}],
    ['sanity-today', 'finance-sanity-check', { asOf: today }],
    ['sanity-end', 'finance-sanity-check', { asOf: juneEnd }],
    ['summary-today', 'get-spending-summary', {}],
    ['summary-end', 'get-spending-summary', { period: 'month', through: 'period_end' }],
    ['budget-status', 'get-budget-status', {}],
  ] as const)('%s', async (label, tool, input) => {
    expect(normalizeGenerated(await run(tool, input))).toStrictEqual(expectedOutputs[label])
  })

  it.each([
    ['monthly', 'recap-june'],
    ['weekly', 'recap-week'],
  ] as const)('pins the full %s save result and persisted recap and audit rows', async (type, label) => {
    // Use the frozen original read expectation; never derive the expected save from a live read.
    const expectedRead = expectedOutputs[label] as {
      recap: {
        id: string
        generated_at: string
        basis: string
        currencyScope: string
        period_start: string
        period_end: string
        title: string
        summary: string
        highlights: unknown[]
      }
    }
    const expectedRecap = expectedRead.recap
    const saved = await run('save-spending-recap', { type })
    expect(normalizeGenerated(saved)).toStrictEqual({
      ...expectedRead,
      saved: true,
      message: `Saved ${type} gross_cashflow recap.`,
    })

    const rows = state.db.prepare('SELECT * FROM recaps').all() as Record<string, unknown>[]
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe(saved.recap.id)
    expect(rows[0].generated_at).toBe(saved.recap.generated_at)
    expect(normalizeGenerated(rows)).toStrictEqual([{
      id: '<generated id 1>',
      type,
      period_start: expectedRecap.period_start,
      period_end: expectedRecap.period_end,
      title: expectedRecap.title,
      summary: expectedRecap.summary,
      highlights_json: JSON.stringify(expectedRecap.highlights),
      generated_at: '<ISO timestamp>',
      basis: expectedRecap.basis,
      currency_scope: expectedRecap.currencyScope,
    }])

    const auditRows = state.db.prepare("SELECT * FROM audit_log WHERE entity = 'recap'").all() as
      (Record<string, unknown> & { after_json: string })[]
    expect(auditRows).toHaveLength(1)
    const [audit] = auditRows
    expect(audit.entity_id).toBe(saved.recap.id)
    expect(audit.created_at).toBe(saved.recap.generated_at)
    expect(normalizeGenerated([{ ...audit, after_json: JSON.parse(audit.after_json) }]))
      .toStrictEqual([{
        id: '<generated id 1>',
        entity: 'recap',
        entity_id: '<generated id 2>',
        action: 'create',
        before_json: 'null',
        after_json: expectedRecap,
        source: 'save-spending-recap',
        note: null,
        created_at: '<ISO timestamp>',
      }])
  })
})

// Exact full-output expectations from the original public tool paths.
// Reuse identical expected allocations and report sections, not live tool output.
const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

const expectedAprilToJuneTrends = [
  { currency: 'MXN', category: 'Food', direction: 'up', changePercent: 900, changeType: 'changed' },
  { currency: 'MXN', category: 'Transport', direction: 'up', changePercent: 400, changeType: 'changed' },
  { currency: 'MXN', category: 'Other Expenses', direction: 'up', changePercent: null, changeType: 'new' },
  { currency: 'MXN', category: 'Other', direction: 'up', changePercent: null, changeType: 'new' },
  { currency: 'MXN', category: 'coffee', direction: 'up', changePercent: null, changeType: 'new' },
  { currency: 'MXN', category: 'Coffee', direction: 'up', changePercent: null, changeType: 'new' },
  { currency: 'MXN', category: 'Uncategorized', direction: 'up', changePercent: null, changeType: 'new' },
  { currency: 'USD', category: 'Coffee', direction: 'up', changePercent: null, changeType: 'new' },
  { currency: 'USD', category: 'Transport', direction: 'up', changePercent: null, changeType: 'new' },
  { currency: 'USD', category: 'Food', direction: 'down', changePercent: 67, changeType: 'changed' },
]

const expectedMayFxConversion = {
  complete: false, toCurrency: 'MXN', totalCentavos: null, knownTotalCentavos: 3000,
  nativeTotals: [ { currency: 'MXN', amountCentavos: 3000 }, { currency: 'USD', amountCentavos: 101 } ],
  unresolvedIds: [ 'may-no-fx' ],
  converted: [
    { id: 'may-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2000, missingReason: null },
    { id: 'may-no-fx', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-05-10', rateId: null, effectiveFrom: null, rateDecimal: null, direction: 'USD->MXN', complete: false, amountCentavos: null, missingReason: 'missing_direct_rate' },
    { id: 'may-transport', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-31', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
  ],
  reason: 'missing_direct_rate',
}

const expectedMayConvertedCashFlow = {
  success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
  period: { start: '2026-05-01', end: '2026-05-31' }, toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false,
  incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 3000,
  conversion: expectedMayFxConversion,
  allocations: [
    { transactionId: 'may-food', allocationId: 'may-food', categoryId: 'food', type: 'expense', date: '2026-05-01', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
    { transactionId: 'may-no-fx', allocationId: 'may-no-fx', categoryId: 'food', type: 'expense', date: '2026-05-10', currency: 'USD', nativeAmountCentavos: 101, amountCentavos: null },
    { transactionId: 'may-transport', allocationId: 'may-transport', categoryId: 'transport', type: 'expense', date: '2026-05-31', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
  ],
  months: [ { month: '2026-05', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 3000 } ],
  categories: [
    { categoryId: 'food', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 2000 },
    { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000 },
  ],
}

const expectedJuneFoodParentConversions = [
  { id: 'archived-account', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
  { id: 'mxn-split', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null },
  { id: 'usd-split', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null },
  { id: 'food-today', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null },
  { id: 'future-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-25', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 8001, missingReason: null },
]

const expectedJuneFoodConversion = {
  complete: true, toCurrency: 'MXN', totalCentavos: 23853, knownTotalCentavos: 23853,
  nativeTotals: [ { currency: 'MXN', amountCentavos: 22003 }, { currency: 'USD', amountCentavos: 100 } ], unresolvedIds: [],
  converted: expectedJuneFoodParentConversions, reason: null,
}

const expectedJuneFoodConvertedAllocations = [
  { transactionId: 'archived-account', allocationId: 'archived-account', categoryId: 'food', type: 'expense', date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
  { transactionId: 'mxn-split', allocationId: 'mxn-a', categoryId: 'food', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 4001, amountCentavos: 4001 },
  { transactionId: 'usd-split', allocationId: 'sp-a', categoryId: 'food', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 611 },
  { transactionId: 'food-today', allocationId: 'food-today', categoryId: 'food', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001 },
  { transactionId: 'future-food', allocationId: 'future-food', categoryId: 'food', type: 'expense', date: '2026-06-25', currency: 'MXN', nativeAmountCentavos: 8001, amountCentavos: 8001 },
]

const expectedJuneFoodConvertedCashFlow = {
  success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
  period: { start: '2026-06-01', end: '2026-06-30' }, toCurrency: 'MXN', reason: null, complete: true, incomeCentavos: 0,
  expenseCentavos: 20614, netCentavos: -20614, knownIncomeCentavos: 0, knownExpenseCentavos: 20614,
  conversion: expectedJuneFoodConversion, allocations: expectedJuneFoodConvertedAllocations,
  months: [ { month: '2026-06', complete: true, incomeCentavos: 0, expenseCentavos: 20614, netCentavos: -20614, knownIncomeCentavos: 0, knownExpenseCentavos: 20614 } ],
  categories: [ { categoryId: 'food', complete: true, incomeCentavos: 0, expenseCentavos: 20614, netCentavos: -20614, knownIncomeCentavos: 0, knownExpenseCentavos: 20614 } ],
}

const expectedFoodPlanConversion = {
  complete: true, toCurrency: 'MXN', totalCentavos: 50000, knownTotalCentavos: 50000,
  nativeTotals: [ { currency: 'MXN', amountCentavos: 50000 } ], unresolvedIds: [],
  converted: [ { id: 'plan', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 50000, missingReason: null } ],
  reason: null, asOfDate: '2026-06-18', policy: 'current_value_today',
}

const expectedMayFoodConvertedCashFlow = {
  success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
  period: { start: '2026-05-01', end: '2026-05-31' }, toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false,
  incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 2000,
  conversion: {
    complete: false, toCurrency: 'MXN', totalCentavos: null, knownTotalCentavos: 2000,
    nativeTotals: [ { currency: 'MXN', amountCentavos: 2000 }, { currency: 'USD', amountCentavos: 101 } ],
    unresolvedIds: [ 'may-no-fx' ],
    converted: [
      { id: 'may-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2000, missingReason: null },
      { id: 'may-no-fx', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-05-10', rateId: null, effectiveFrom: null, rateDecimal: null, direction: 'USD->MXN', complete: false, amountCentavos: null, missingReason: 'missing_direct_rate' },
    ],
    reason: 'missing_direct_rate',
  },
  allocations: [
    { transactionId: 'may-food', allocationId: 'may-food', categoryId: 'food', type: 'expense', date: '2026-05-01', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
    { transactionId: 'may-no-fx', allocationId: 'may-no-fx', categoryId: 'food', type: 'expense', date: '2026-05-10', currency: 'USD', nativeAmountCentavos: 101, amountCentavos: null },
  ],
  months: [ { month: '2026-05', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 2000 } ],
  categories: [ { categoryId: 'food', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 2000 } ],
}

const expectedDuplicateCoffeeFinding = {
  severity: 'warning', type: 'duplicate_looking_transactions', duplicateKind: 'exact_duplicate',
  duplicateReason: 'duplicate_transaction', transactionIds: [ 'coffee', 'Coffee' ], accountId: 'mxn', accountName: 'Peso cash',
  date: '2026-06-18', matchedDate: '2026-06-18', amount: 120.01, amountCentavos: 12001, currency: 'MXN',
  transactionType: 'expense', status: 'posted', transferToAccountId: null, description: 'coffee', daysApart: 0,
  descriptionSimilarity: 1, windowDays: 7, similarityThreshold: 0.86,
  duplicateSignals: [ 'same_account', 'same_amount', 'same_type', 'same_status', 'same_date', 'same_normalized_description' ],
  provenance: { candidateSource: null, existingSource: null, candidateExternalIds: [], existingExternalIds: [] },
  message: 'Transactions coffee and Coffee match on same_account, same_amount, same_type, same_status, same_date, same_normalized_description.',
}

const expectedAllocationsJuneFirst = {
  transactionId: 'june-first', allocationId: 'june-first', accountId: 'mxn', categoryId: 'transport', date: '2026-06-01',
  currency: 'MXN', nativeAmountCentavos: 3001, amountCentavos: 3001,
  nativeAmounts: { expenseCentavos: 3001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 3001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsOther = {
  transactionId: 'other', allocationId: 'other', accountId: 'mxn', categoryId: 'a-other', date: '2026-06-04', currency: 'MXN',
  nativeAmountCentavos: 26000, amountCentavos: 26000,
  nativeAmounts: { expenseCentavos: 26000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 26000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsArchivedAccount = {
  transactionId: 'archived-account', allocationId: 'archived-account', accountId: 'archive', categoryId: 'food',
  date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000,
  nativeAmounts: { expenseCentavos: 1000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 1000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsMxnA = {
  transactionId: 'mxn-split', allocationId: 'mxn-a', accountId: 'mxn', categoryId: 'food', date: '2026-06-15', currency: 'MXN',
  nativeAmountCentavos: 4001, amountCentavos: 4001,
  nativeAmounts: { expenseCentavos: 4001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 4001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsMxnB = {
  transactionId: 'mxn-split', allocationId: 'mxn-b', accountId: 'mxn', categoryId: 'transport', date: '2026-06-15',
  currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000,
  nativeAmounts: { expenseCentavos: 2000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 2000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsSpA = {
  transactionId: 'usd-split', allocationId: 'sp-a', accountId: 'usd', categoryId: 'food', date: '2026-06-16', currency: 'USD',
  nativeAmountCentavos: 33, amountCentavos: 611,
  nativeAmounts: { expenseCentavos: 33, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 611, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsSpB = {
  transactionId: 'usd-split', allocationId: 'sp-b', accountId: 'usd', categoryId: 'transport', date: '2026-06-16',
  currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 610,
  nativeAmounts: { expenseCentavos: 33, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 610, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsSpC = {
  transactionId: 'usd-split', allocationId: 'sp-c', accountId: 'usd', categoryId: 'z-coffee', date: '2026-06-16',
  currency: 'USD', nativeAmountCentavos: 34, amountCentavos: 629,
  nativeAmounts: { expenseCentavos: 34, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 629, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsRefund = {
  transactionId: 'refund', allocationId: 'refund', accountId: 'mxn', categoryId: 'food', date: '2026-06-17', currency: 'MXN',
  nativeAmountCentavos: 1500, amountCentavos: 1500,
  nativeAmounts: { expenseCentavos: 0, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 0, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsDeletedCategory = {
  transactionId: 'deleted-category', allocationId: 'deleted-category', accountId: 'mxn', categoryId: null, date: '2026-06-17',
  currency: 'MXN', nativeAmountCentavos: 350, amountCentavos: 350,
  nativeAmounts: { expenseCentavos: 350, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 350, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsUncategorized = {
  transactionId: 'uncategorized', allocationId: 'uncategorized', accountId: 'mxn', categoryId: null, date: '2026-06-18',
  currency: 'MXN', nativeAmountCentavos: 450, amountCentavos: 450,
  nativeAmounts: { expenseCentavos: 450, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 450, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsFoodToday = {
  transactionId: 'food-today', allocationId: 'food-today', accountId: 'mxn', categoryId: 'food', date: '2026-06-18',
  currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001,
  nativeAmounts: { expenseCentavos: 7001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 7001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedCapitalizedCoffeeAllocation = {
  transactionId: 'Coffee', allocationId: 'Coffee', accountId: 'mxn', categoryId: 'z-coffee', date: '2026-06-18',
  currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001,
  nativeAmounts: { expenseCentavos: 12001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 12001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedLowercaseCoffeeAllocation = {
  transactionId: 'coffee', allocationId: 'coffee', accountId: 'mxn', categoryId: 'a-coffee', date: '2026-06-18',
  currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001,
  nativeAmounts: { expenseCentavos: 12001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 12001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedAllocationsOtherExpenses = {
  transactionId: 'other-expenses', allocationId: 'other-expenses', accountId: 'mxn', categoryId: 'b-other', date: '2026-06-18',
  currency: 'MXN', nativeAmountCentavos: 30000, amountCentavos: 30000,
  nativeAmounts: { expenseCentavos: 30000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  amounts: { expenseCentavos: 30000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
}

const expectedJuneToDateAllocations = [
  expectedAllocationsJuneFirst, expectedAllocationsOther, expectedAllocationsArchivedAccount, expectedAllocationsMxnA,
  expectedAllocationsMxnB, expectedAllocationsSpA, expectedAllocationsSpB, expectedAllocationsSpC, expectedAllocationsRefund,
  expectedAllocationsDeletedCategory, expectedAllocationsUncategorized, expectedAllocationsFoodToday,
  expectedCapitalizedCoffeeAllocation, expectedLowercaseCoffeeAllocation, expectedAllocationsOtherExpenses,
]

const expectedJuneToDateContributors = [
  { transactionId: 'Coffee', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 12001, allocationIds: [ 'Coffee' ], classificationIds: [], issues: [] },
  { transactionId: 'archived-account', accountId: 'archive', date: '2026-06-09', currency: 'MXN', nativeParentAmountCentavos: 1000, allocationIds: [ 'archived-account' ], classificationIds: [], issues: [] },
  { transactionId: 'coffee', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 12001, allocationIds: [ 'coffee' ], classificationIds: [], issues: [] },
  { transactionId: 'deleted-category', accountId: 'mxn', date: '2026-06-17', currency: 'MXN', nativeParentAmountCentavos: 350, allocationIds: [ 'deleted-category' ], classificationIds: [], issues: [] },
  { transactionId: 'food-today', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 7001, allocationIds: [ 'food-today' ], classificationIds: [], issues: [] },
  { transactionId: 'june-first', accountId: 'mxn', date: '2026-06-01', currency: 'MXN', nativeParentAmountCentavos: 3001, allocationIds: [ 'june-first' ], classificationIds: [], issues: [] },
  { transactionId: 'mxn-split', accountId: 'mxn', date: '2026-06-15', currency: 'MXN', nativeParentAmountCentavos: 6001, allocationIds: [ 'mxn-a', 'mxn-b' ], classificationIds: [], issues: [] },
  { transactionId: 'other', accountId: 'mxn', date: '2026-06-04', currency: 'MXN', nativeParentAmountCentavos: 26000, allocationIds: [ 'other' ], classificationIds: [], issues: [] },
  { transactionId: 'other-expenses', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 30000, allocationIds: [ 'other-expenses' ], classificationIds: [], issues: [] },
  { transactionId: 'refund', accountId: 'mxn', date: '2026-06-17', currency: 'MXN', nativeParentAmountCentavos: 1500, allocationIds: [ 'refund' ], classificationIds: [], issues: [] },
  { transactionId: 'uncategorized', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 450, allocationIds: [ 'uncategorized' ], classificationIds: [], issues: [] },
  { transactionId: 'usd-split', accountId: 'usd', date: '2026-06-16', currency: 'USD', nativeParentAmountCentavos: 100, allocationIds: [ 'sp-a', 'sp-b', 'sp-c' ], classificationIds: [], issues: [] },
]

const expectedUncategorizedGroup = {
  key: null, complete: true,
  totals: { expenseCentavos: 800, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  known: { expenseCentavos: 800, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  transactionIds: [ 'deleted-category', 'uncategorized' ],
}

const expectedGroupsACoffee = {
  key: 'a-coffee', complete: true,
  totals: { expenseCentavos: 12001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  known: { expenseCentavos: 12001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  transactionIds: [ 'coffee' ],
}

const expectedGroupsBOther = {
  key: 'b-other', complete: true,
  totals: { expenseCentavos: 30000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  known: { expenseCentavos: 30000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  transactionIds: [ 'other-expenses' ],
}

const expectedGroupsFood = {
  key: 'food', complete: true,
  totals: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  known: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  transactionIds: [ 'archived-account', 'food-today', 'mxn-split', 'refund', 'usd-split' ],
}

const expectedGroupsTransport = {
  key: 'transport', complete: true,
  totals: { expenseCentavos: 5611, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  known: { expenseCentavos: 5611, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  transactionIds: [ 'june-first', 'mxn-split', 'usd-split' ],
}

const expectedGroupsZCoffee = {
  key: 'z-coffee', complete: true,
  totals: { expenseCentavos: 12630, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  known: { expenseCentavos: 12630, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
  transactionIds: [ 'Coffee', 'usd-split' ],
}

const expectedJuneToDateGroups = [
  expectedUncategorizedGroup, expectedGroupsACoffee,
  {
    key: 'a-other', complete: true,
    totals: { expenseCentavos: 26000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    known: { expenseCentavos: 26000, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    transactionIds: [ 'other' ],
  },
  expectedGroupsBOther, expectedGroupsFood, expectedGroupsTransport, expectedGroupsZCoffee,
]

const expectedJuneToDateConversions = [
  { id: 'june-first', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 3001, missingReason: null } },
  { id: 'other', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-04', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 26000, missingReason: null } },
  { id: 'archived-account', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null } },
  { id: 'mxn-split', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null } },
  { id: 'usd-split', conversion: { fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null } },
  { id: 'refund', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1500, missingReason: null } },
  { id: 'deleted-category', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null } },
  { id: 'uncategorized', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null } },
  { id: 'food-today', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null } },
  { id: 'Coffee', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null } },
  { id: 'coffee', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null } },
  { id: 'other-expenses', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null } },
]

const expectedFullJuneAllocations = [
  expectedAllocationsJuneFirst, expectedAllocationsOther, expectedAllocationsArchivedAccount, expectedAllocationsMxnA,
  expectedAllocationsMxnB, expectedAllocationsSpA, expectedAllocationsSpB, expectedAllocationsSpC, expectedAllocationsRefund,
  expectedAllocationsDeletedCategory, expectedAllocationsUncategorized, expectedAllocationsFoodToday,
  expectedCapitalizedCoffeeAllocation, expectedLowercaseCoffeeAllocation, expectedAllocationsOtherExpenses,
  {
    transactionId: 'future-food', allocationId: 'future-food', accountId: 'mxn', categoryId: 'food', date: '2026-06-25',
    currency: 'MXN', nativeAmountCentavos: 8001, amountCentavos: 8001,
    nativeAmounts: { expenseCentavos: 8001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    amounts: { expenseCentavos: 8001, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
  },
  {
    transactionId: 'june-last', allocationId: 'june-last', accountId: 'mxn', categoryId: 'a-other', date: '2026-06-30',
    currency: 'MXN', nativeAmountCentavos: 2500, amountCentavos: 2500,
    nativeAmounts: { expenseCentavos: 2500, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    amounts: { expenseCentavos: 2500, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    classificationId: null, typeRevisionId: null, role: null, referencedPurchaseId: null,
  },
]

const expectedFullJuneContributors = [
  { transactionId: 'Coffee', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 12001, allocationIds: [ 'Coffee' ], classificationIds: [], issues: [] },
  { transactionId: 'archived-account', accountId: 'archive', date: '2026-06-09', currency: 'MXN', nativeParentAmountCentavos: 1000, allocationIds: [ 'archived-account' ], classificationIds: [], issues: [] },
  { transactionId: 'coffee', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 12001, allocationIds: [ 'coffee' ], classificationIds: [], issues: [] },
  { transactionId: 'deleted-category', accountId: 'mxn', date: '2026-06-17', currency: 'MXN', nativeParentAmountCentavos: 350, allocationIds: [ 'deleted-category' ], classificationIds: [], issues: [] },
  { transactionId: 'food-today', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 7001, allocationIds: [ 'food-today' ], classificationIds: [], issues: [] },
  { transactionId: 'future-food', accountId: 'mxn', date: '2026-06-25', currency: 'MXN', nativeParentAmountCentavos: 8001, allocationIds: [ 'future-food' ], classificationIds: [], issues: [] },
  { transactionId: 'june-first', accountId: 'mxn', date: '2026-06-01', currency: 'MXN', nativeParentAmountCentavos: 3001, allocationIds: [ 'june-first' ], classificationIds: [], issues: [] },
  { transactionId: 'june-last', accountId: 'mxn', date: '2026-06-30', currency: 'MXN', nativeParentAmountCentavos: 2500, allocationIds: [ 'june-last' ], classificationIds: [], issues: [] },
  { transactionId: 'mxn-split', accountId: 'mxn', date: '2026-06-15', currency: 'MXN', nativeParentAmountCentavos: 6001, allocationIds: [ 'mxn-a', 'mxn-b' ], classificationIds: [], issues: [] },
  { transactionId: 'other', accountId: 'mxn', date: '2026-06-04', currency: 'MXN', nativeParentAmountCentavos: 26000, allocationIds: [ 'other' ], classificationIds: [], issues: [] },
  { transactionId: 'other-expenses', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 30000, allocationIds: [ 'other-expenses' ], classificationIds: [], issues: [] },
  { transactionId: 'refund', accountId: 'mxn', date: '2026-06-17', currency: 'MXN', nativeParentAmountCentavos: 1500, allocationIds: [ 'refund' ], classificationIds: [], issues: [] },
  { transactionId: 'uncategorized', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 450, allocationIds: [ 'uncategorized' ], classificationIds: [], issues: [] },
  { transactionId: 'usd-split', accountId: 'usd', date: '2026-06-16', currency: 'USD', nativeParentAmountCentavos: 100, allocationIds: [ 'sp-a', 'sp-b', 'sp-c' ], classificationIds: [], issues: [] },
]

const expectedFullJuneGroups = [
  expectedUncategorizedGroup, expectedGroupsACoffee,
  {
    key: 'a-other', complete: true,
    totals: { expenseCentavos: 28500, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    known: { expenseCentavos: 28500, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    transactionIds: [ 'june-last', 'other' ],
  },
  expectedGroupsBOther,
  {
    key: 'food', complete: true,
    totals: { expenseCentavos: 20614, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    known: { expenseCentavos: 20614, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    transactionIds: [ 'archived-account', 'food-today', 'future-food', 'mxn-split', 'refund', 'usd-split' ],
  },
  expectedGroupsTransport, expectedGroupsZCoffee,
]

const expectedFullJuneConversions = [
  { id: 'june-first', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 3001, missingReason: null } },
  { id: 'other', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-04', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 26000, missingReason: null } },
  { id: 'archived-account', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null } },
  { id: 'mxn-split', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null } },
  { id: 'usd-split', conversion: { fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null } },
  { id: 'refund', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1500, missingReason: null } },
  { id: 'deleted-category', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null } },
  { id: 'uncategorized', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null } },
  { id: 'food-today', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null } },
  { id: 'Coffee', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null } },
  { id: 'coffee', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null } },
  { id: 'other-expenses', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null } },
  { id: 'future-food', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-25', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 8001, missingReason: null } },
  { id: 'june-last', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-30', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2500, missingReason: null } },
]

const expectedFoodBudgetAllocations = [ expectedAllocationsArchivedAccount, expectedAllocationsMxnA, expectedAllocationsSpA, expectedAllocationsRefund, expectedAllocationsFoodToday ]

const expectedFoodBudgetContributors = [
  { transactionId: 'archived-account', accountId: 'archive', date: '2026-06-09', currency: 'MXN', nativeParentAmountCentavos: 1000, allocationIds: [ 'archived-account' ], classificationIds: [], issues: [] },
  { transactionId: 'food-today', accountId: 'mxn', date: '2026-06-18', currency: 'MXN', nativeParentAmountCentavos: 7001, allocationIds: [ 'food-today' ], classificationIds: [], issues: [] },
  { transactionId: 'mxn-split', accountId: 'mxn', date: '2026-06-15', currency: 'MXN', nativeParentAmountCentavos: 6001, allocationIds: [ 'mxn-a' ], classificationIds: [], issues: [] },
  { transactionId: 'refund', accountId: 'mxn', date: '2026-06-17', currency: 'MXN', nativeParentAmountCentavos: 1500, allocationIds: [ 'refund' ], classificationIds: [], issues: [] },
  { transactionId: 'usd-split', accountId: 'usd', date: '2026-06-16', currency: 'USD', nativeParentAmountCentavos: 100, allocationIds: [ 'sp-a' ], classificationIds: [], issues: [] },
]

const expectedFoodBudgetConversions = [
  { id: 'archived-account', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null } },
  { id: 'mxn-split', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null } },
  { id: 'usd-split', conversion: { fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null } },
  { id: 'refund', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1500, missingReason: null } },
  { id: 'food-today', conversion: { fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null } },
]

const expectedOutputs: Record<string, unknown> = {
  'trends-3': {
    mainConversion: {
      success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
      period: { start: '2026-04-01', end: '2026-06-30' }, toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false,
      incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 1500, knownExpenseCentavos: 113156,
      conversion: {
        complete: false, toCurrency: 'MXN', totalCentavos: null, knownTotalCentavos: 114656,
        nativeTotals: [ { currency: 'MXN', amountCentavos: 112806 }, { currency: 'USD', amountCentavos: 201 } ],
        unresolvedIds: [ 'may-no-fx' ],
        converted: [
          { id: 'may-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2000, missingReason: null },
          { id: 'may-no-fx', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-05-10', rateId: null, effectiveFrom: null, rateDecimal: null, direction: 'USD->MXN', complete: false, amountCentavos: null, missingReason: 'missing_direct_rate' },
          { id: 'may-transport', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-31', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
          { id: 'june-first', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 3001, missingReason: null },
          { id: 'other', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-04', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 26000, missingReason: null },
          { id: 'archived-account', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
          { id: 'mxn-split', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null },
          { id: 'usd-split', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null },
          { id: 'deleted-category', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null },
          { id: 'refund', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1500, missingReason: null },
          { id: 'Coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
          { id: 'coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
          { id: 'food-today', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null },
          { id: 'other-expenses', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null },
          { id: 'uncategorized', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null },
          { id: 'future-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-25', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 8001, missingReason: null },
          { id: 'june-last', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-30', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2500, missingReason: null },
        ],
        reason: 'missing_direct_rate',
      },
      allocations: [
        { transactionId: 'may-food', allocationId: 'may-food', categoryId: 'food', type: 'expense', date: '2026-05-01', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
        { transactionId: 'may-no-fx', allocationId: 'may-no-fx', categoryId: 'food', type: 'expense', date: '2026-05-10', currency: 'USD', nativeAmountCentavos: 101, amountCentavos: null },
        { transactionId: 'may-transport', allocationId: 'may-transport', categoryId: 'transport', type: 'expense', date: '2026-05-31', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
        { transactionId: 'june-first', allocationId: 'june-first', categoryId: 'transport', type: 'expense', date: '2026-06-01', currency: 'MXN', nativeAmountCentavos: 3001, amountCentavos: 3001 },
        { transactionId: 'other', allocationId: 'other', categoryId: 'a-other', type: 'expense', date: '2026-06-04', currency: 'MXN', nativeAmountCentavos: 26000, amountCentavos: 26000 },
        { transactionId: 'archived-account', allocationId: 'archived-account', categoryId: 'food', type: 'expense', date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
        { transactionId: 'mxn-split', allocationId: 'mxn-a', categoryId: 'food', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 4001, amountCentavos: 4001 },
        { transactionId: 'mxn-split', allocationId: 'mxn-b', categoryId: 'transport', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
        { transactionId: 'usd-split', allocationId: 'sp-a', categoryId: 'food', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 611 },
        { transactionId: 'usd-split', allocationId: 'sp-b', categoryId: 'transport', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 610 },
        { transactionId: 'usd-split', allocationId: 'sp-c', categoryId: 'z-coffee', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 34, amountCentavos: 629 },
        { transactionId: 'deleted-category', allocationId: 'deleted-category', categoryId: null, type: 'expense', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 350, amountCentavos: 350 },
        { transactionId: 'refund', allocationId: 'refund', categoryId: 'food', type: 'income', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 1500, amountCentavos: 1500 },
        { transactionId: 'Coffee', allocationId: 'Coffee', categoryId: 'z-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
        { transactionId: 'coffee', allocationId: 'coffee', categoryId: 'a-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
        { transactionId: 'food-today', allocationId: 'food-today', categoryId: 'food', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001 },
        { transactionId: 'other-expenses', allocationId: 'other-expenses', categoryId: 'b-other', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 30000, amountCentavos: 30000 },
        { transactionId: 'uncategorized', allocationId: 'uncategorized', categoryId: null, type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 450, amountCentavos: 450 },
        { transactionId: 'future-food', allocationId: 'future-food', categoryId: 'food', type: 'expense', date: '2026-06-25', currency: 'MXN', nativeAmountCentavos: 8001, amountCentavos: 8001 },
        { transactionId: 'june-last', allocationId: 'june-last', categoryId: 'a-other', type: 'expense', date: '2026-06-30', currency: 'MXN', nativeAmountCentavos: 2500, amountCentavos: 2500 },
      ],
      months: [
        { month: '2026-05', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 3000 },
        { month: '2026-06', complete: true, incomeCentavos: 1500, expenseCentavos: 110156, netCentavos: -108656, knownIncomeCentavos: 1500, knownExpenseCentavos: 110156 },
      ],
      categories: [
        { categoryId: 'food', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 1500, knownExpenseCentavos: 22614 },
        { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 6611, netCentavos: -6611, knownIncomeCentavos: 0, knownExpenseCentavos: 6611 },
        { categoryId: 'a-other', complete: true, incomeCentavos: 0, expenseCentavos: 28500, netCentavos: -28500, knownIncomeCentavos: 0, knownExpenseCentavos: 28500 },
        { categoryId: 'z-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12630, netCentavos: -12630, knownIncomeCentavos: 0, knownExpenseCentavos: 12630 },
        { categoryId: null, complete: true, incomeCentavos: 0, expenseCentavos: 800, netCentavos: -800, knownIncomeCentavos: 0, knownExpenseCentavos: 800 },
        { categoryId: 'a-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12001, netCentavos: -12001, knownIncomeCentavos: 0, knownExpenseCentavos: 12001 },
        { categoryId: 'b-other', complete: true, incomeCentavos: 0, expenseCentavos: 30000, netCentavos: -30000, knownIncomeCentavos: 0, knownExpenseCentavos: 30000 },
      ],
    },
    basis: 'gross_cashflow', complete: true, mixedCurrency: true,
    months: [
      { month: '2026-05', currency: 'MXN', totalExpenses: 30, totalIncome: 0, net: -30, topCategories: [ { category: 'Food', categoryKey: 'food', amount: 20 }, { category: 'Transport', categoryKey: 'transport', amount: 10 } ] },
      { month: '2026-05', currency: 'USD', totalExpenses: 1.01, totalIncome: 0, net: -1.01, topCategories: [ { category: 'Food', categoryKey: 'food', amount: 1.01 } ] },
      {
        month: '2026-06', currency: 'MXN', totalExpenses: 1083.06, totalIncome: 15, net: -1068.06,
        topCategories: [ { category: 'Other Expenses', categoryKey: 'b-other', amount: 300 }, { category: 'Other', categoryKey: 'a-other', amount: 285 }, { category: 'Food', categoryKey: 'food', amount: 200.03 } ],
      },
      {
        month: '2026-06', currency: 'USD', totalExpenses: 1, totalIncome: 0, net: -1,
        topCategories: [ { category: 'Coffee', categoryKey: 'z-coffee', amount: 0.34 }, { category: 'Food', categoryKey: 'food', amount: 0.33 }, { category: 'Transport', categoryKey: 'transport', amount: 0.33 } ],
      },
    ],
    trends: expectedAprilToJuneTrends,
    message: 'Analyzed 4 month/currency buckets across 2 currencies. See the currency field on months and trends for per-currency results; no FX conversion was applied. Notable trends: MXN Food up 900%, MXN Transport up 400%, MXN Other Expenses is new this month, MXN Other is new this month, MXN coffee is new this month, MXN Coffee is new this month, MXN Uncategorized is new this month, USD Coffee is new this month, USD Transport is new this month, USD Food down 67%.',
  },
  'trends-12': {
    mainConversion: {
      success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
      period: { start: '2025-07-01', end: '2026-06-30' }, toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false,
      incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 1500, knownExpenseCentavos: 114156,
      conversion: {
        complete: false, toCurrency: 'MXN', totalCentavos: null, knownTotalCentavos: 115656,
        nativeTotals: [ { currency: 'MXN', amountCentavos: 113806 }, { currency: 'USD', amountCentavos: 201 } ],
        unresolvedIds: [ 'may-no-fx' ],
        converted: [
          { id: 'march-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-03-10', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
          { id: 'may-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2000, missingReason: null },
          { id: 'may-no-fx', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-05-10', rateId: null, effectiveFrom: null, rateDecimal: null, direction: 'USD->MXN', complete: false, amountCentavos: null, missingReason: 'missing_direct_rate' },
          { id: 'may-transport', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-31', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
          { id: 'june-first', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 3001, missingReason: null },
          { id: 'other', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-04', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 26000, missingReason: null },
          { id: 'archived-account', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
          { id: 'mxn-split', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null },
          { id: 'usd-split', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null },
          { id: 'deleted-category', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null },
          { id: 'refund', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1500, missingReason: null },
          { id: 'Coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
          { id: 'coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
          { id: 'food-today', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null },
          { id: 'other-expenses', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null },
          { id: 'uncategorized', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null },
          { id: 'future-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-25', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 8001, missingReason: null },
          { id: 'june-last', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-30', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2500, missingReason: null },
        ],
        reason: 'missing_direct_rate',
      },
      allocations: [
        { transactionId: 'march-food', allocationId: 'march-food', categoryId: 'food', type: 'expense', date: '2026-03-10', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
        { transactionId: 'may-food', allocationId: 'may-food', categoryId: 'food', type: 'expense', date: '2026-05-01', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
        { transactionId: 'may-no-fx', allocationId: 'may-no-fx', categoryId: 'food', type: 'expense', date: '2026-05-10', currency: 'USD', nativeAmountCentavos: 101, amountCentavos: null },
        { transactionId: 'may-transport', allocationId: 'may-transport', categoryId: 'transport', type: 'expense', date: '2026-05-31', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
        { transactionId: 'june-first', allocationId: 'june-first', categoryId: 'transport', type: 'expense', date: '2026-06-01', currency: 'MXN', nativeAmountCentavos: 3001, amountCentavos: 3001 },
        { transactionId: 'other', allocationId: 'other', categoryId: 'a-other', type: 'expense', date: '2026-06-04', currency: 'MXN', nativeAmountCentavos: 26000, amountCentavos: 26000 },
        { transactionId: 'archived-account', allocationId: 'archived-account', categoryId: 'food', type: 'expense', date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
        { transactionId: 'mxn-split', allocationId: 'mxn-a', categoryId: 'food', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 4001, amountCentavos: 4001 },
        { transactionId: 'mxn-split', allocationId: 'mxn-b', categoryId: 'transport', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
        { transactionId: 'usd-split', allocationId: 'sp-a', categoryId: 'food', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 611 },
        { transactionId: 'usd-split', allocationId: 'sp-b', categoryId: 'transport', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 610 },
        { transactionId: 'usd-split', allocationId: 'sp-c', categoryId: 'z-coffee', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 34, amountCentavos: 629 },
        { transactionId: 'deleted-category', allocationId: 'deleted-category', categoryId: null, type: 'expense', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 350, amountCentavos: 350 },
        { transactionId: 'refund', allocationId: 'refund', categoryId: 'food', type: 'income', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 1500, amountCentavos: 1500 },
        { transactionId: 'Coffee', allocationId: 'Coffee', categoryId: 'z-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
        { transactionId: 'coffee', allocationId: 'coffee', categoryId: 'a-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
        { transactionId: 'food-today', allocationId: 'food-today', categoryId: 'food', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001 },
        { transactionId: 'other-expenses', allocationId: 'other-expenses', categoryId: 'b-other', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 30000, amountCentavos: 30000 },
        { transactionId: 'uncategorized', allocationId: 'uncategorized', categoryId: null, type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 450, amountCentavos: 450 },
        { transactionId: 'future-food', allocationId: 'future-food', categoryId: 'food', type: 'expense', date: '2026-06-25', currency: 'MXN', nativeAmountCentavos: 8001, amountCentavos: 8001 },
        { transactionId: 'june-last', allocationId: 'june-last', categoryId: 'a-other', type: 'expense', date: '2026-06-30', currency: 'MXN', nativeAmountCentavos: 2500, amountCentavos: 2500 },
      ],
      months: [
        { month: '2026-03', complete: true, incomeCentavos: 0, expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000 },
        { month: '2026-05', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 3000 },
        { month: '2026-06', complete: true, incomeCentavos: 1500, expenseCentavos: 110156, netCentavos: -108656, knownIncomeCentavos: 1500, knownExpenseCentavos: 110156 },
      ],
      categories: [
        { categoryId: 'food', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 1500, knownExpenseCentavos: 23614 },
        { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 6611, netCentavos: -6611, knownIncomeCentavos: 0, knownExpenseCentavos: 6611 },
        { categoryId: 'a-other', complete: true, incomeCentavos: 0, expenseCentavos: 28500, netCentavos: -28500, knownIncomeCentavos: 0, knownExpenseCentavos: 28500 },
        { categoryId: 'z-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12630, netCentavos: -12630, knownIncomeCentavos: 0, knownExpenseCentavos: 12630 },
        { categoryId: null, complete: true, incomeCentavos: 0, expenseCentavos: 800, netCentavos: -800, knownIncomeCentavos: 0, knownExpenseCentavos: 800 },
        { categoryId: 'a-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12001, netCentavos: -12001, knownIncomeCentavos: 0, knownExpenseCentavos: 12001 },
        { categoryId: 'b-other', complete: true, incomeCentavos: 0, expenseCentavos: 30000, netCentavos: -30000, knownIncomeCentavos: 0, knownExpenseCentavos: 30000 },
      ],
    },
    basis: 'gross_cashflow', complete: true, mixedCurrency: true,
    months: [
      { month: '2026-03', currency: 'MXN', totalExpenses: 10, totalIncome: 0, net: -10, topCategories: [ { category: 'Food', categoryKey: 'food', amount: 10 } ] },
      { month: '2026-05', currency: 'MXN', totalExpenses: 30, totalIncome: 0, net: -30, topCategories: [ { category: 'Food', categoryKey: 'food', amount: 20 }, { category: 'Transport', categoryKey: 'transport', amount: 10 } ] },
      { month: '2026-05', currency: 'USD', totalExpenses: 1.01, totalIncome: 0, net: -1.01, topCategories: [ { category: 'Food', categoryKey: 'food', amount: 1.01 } ] },
      {
        month: '2026-06', currency: 'MXN', totalExpenses: 1083.06, totalIncome: 15, net: -1068.06,
        topCategories: [ { category: 'Other Expenses', categoryKey: 'b-other', amount: 300 }, { category: 'Other', categoryKey: 'a-other', amount: 285 }, { category: 'Food', categoryKey: 'food', amount: 200.03 } ],
      },
      {
        month: '2026-06', currency: 'USD', totalExpenses: 1, totalIncome: 0, net: -1,
        topCategories: [ { category: 'Coffee', categoryKey: 'z-coffee', amount: 0.34 }, { category: 'Food', categoryKey: 'food', amount: 0.33 }, { category: 'Transport', categoryKey: 'transport', amount: 0.33 } ],
      },
    ],
    trends: expectedAprilToJuneTrends,
    message: 'Analyzed 5 month/currency buckets across 2 currencies. See the currency field on months and trends for per-currency results; no FX conversion was applied. Notable trends: MXN Food up 900%, MXN Transport up 400%, MXN Other Expenses is new this month, MXN Other is new this month, MXN coffee is new this month, MXN Coffee is new this month, MXN Uncategorized is new this month, USD Coffee is new this month, USD Transport is new this month, USD Food down 67%.',
  },
  'recap-june': {
    success: true, basis: 'gross_cashflow',
    mainConversion: {
      toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false, policy: 'transaction_date_parent_then_allocation',
      current: {
        success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
        period: { start: '2026-06-01', end: '2026-06-30' }, toCurrency: 'MXN', reason: null, complete: true,
        incomeCentavos: 1500, expenseCentavos: 110156, netCentavos: -108656, knownIncomeCentavos: 1500,
        knownExpenseCentavos: 110156,
        conversion: {
          complete: true, toCurrency: 'MXN', totalCentavos: 111656, knownTotalCentavos: 111656,
          nativeTotals: [ { currency: 'MXN', amountCentavos: 109806 }, { currency: 'USD', amountCentavos: 100 } ],
          unresolvedIds: [],
          converted: [
            { id: 'june-first', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 3001, missingReason: null },
            { id: 'other', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-04', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 26000, missingReason: null },
            { id: 'archived-account', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
            { id: 'mxn-split', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null },
            { id: 'usd-split', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null },
            { id: 'deleted-category', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null },
            { id: 'refund', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1500, missingReason: null },
            { id: 'Coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'food-today', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null },
            { id: 'other-expenses', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null },
            { id: 'uncategorized', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null },
            { id: 'future-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-25', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 8001, missingReason: null },
            { id: 'june-last', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-30', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2500, missingReason: null },
          ],
          reason: null,
        },
        allocations: [
          { transactionId: 'june-first', allocationId: 'june-first', categoryId: 'transport', type: 'expense', date: '2026-06-01', currency: 'MXN', nativeAmountCentavos: 3001, amountCentavos: 3001 },
          { transactionId: 'other', allocationId: 'other', categoryId: 'a-other', type: 'expense', date: '2026-06-04', currency: 'MXN', nativeAmountCentavos: 26000, amountCentavos: 26000 },
          { transactionId: 'archived-account', allocationId: 'archived-account', categoryId: 'food', type: 'expense', date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
          { transactionId: 'mxn-split', allocationId: 'mxn-a', categoryId: 'food', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 4001, amountCentavos: 4001 },
          { transactionId: 'mxn-split', allocationId: 'mxn-b', categoryId: 'transport', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
          { transactionId: 'usd-split', allocationId: 'sp-a', categoryId: 'food', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 611 },
          { transactionId: 'usd-split', allocationId: 'sp-b', categoryId: 'transport', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 610 },
          { transactionId: 'usd-split', allocationId: 'sp-c', categoryId: 'z-coffee', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 34, amountCentavos: 629 },
          { transactionId: 'deleted-category', allocationId: 'deleted-category', categoryId: null, type: 'expense', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 350, amountCentavos: 350 },
          { transactionId: 'refund', allocationId: 'refund', categoryId: 'food', type: 'income', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 1500, amountCentavos: 1500 },
          { transactionId: 'Coffee', allocationId: 'Coffee', categoryId: 'z-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'coffee', allocationId: 'coffee', categoryId: 'a-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'food-today', allocationId: 'food-today', categoryId: 'food', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001 },
          { transactionId: 'other-expenses', allocationId: 'other-expenses', categoryId: 'b-other', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 30000, amountCentavos: 30000 },
          { transactionId: 'uncategorized', allocationId: 'uncategorized', categoryId: null, type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 450, amountCentavos: 450 },
          { transactionId: 'future-food', allocationId: 'future-food', categoryId: 'food', type: 'expense', date: '2026-06-25', currency: 'MXN', nativeAmountCentavos: 8001, amountCentavos: 8001 },
          { transactionId: 'june-last', allocationId: 'june-last', categoryId: 'a-other', type: 'expense', date: '2026-06-30', currency: 'MXN', nativeAmountCentavos: 2500, amountCentavos: 2500 },
        ],
        months: [ { month: '2026-06', complete: true, incomeCentavos: 1500, expenseCentavos: 110156, netCentavos: -108656, knownIncomeCentavos: 1500, knownExpenseCentavos: 110156 } ],
        categories: [
          { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 5611, netCentavos: -5611, knownIncomeCentavos: 0, knownExpenseCentavos: 5611 },
          { categoryId: 'a-other', complete: true, incomeCentavos: 0, expenseCentavos: 28500, netCentavos: -28500, knownIncomeCentavos: 0, knownExpenseCentavos: 28500 },
          { categoryId: 'food', complete: true, incomeCentavos: 1500, expenseCentavos: 20614, netCentavos: -19114, knownIncomeCentavos: 1500, knownExpenseCentavos: 20614 },
          { categoryId: 'z-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12630, netCentavos: -12630, knownIncomeCentavos: 0, knownExpenseCentavos: 12630 },
          { categoryId: null, complete: true, incomeCentavos: 0, expenseCentavos: 800, netCentavos: -800, knownIncomeCentavos: 0, knownExpenseCentavos: 800 },
          { categoryId: 'a-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12001, netCentavos: -12001, knownIncomeCentavos: 0, knownExpenseCentavos: 12001 },
          { categoryId: 'b-other', complete: true, incomeCentavos: 0, expenseCentavos: 30000, netCentavos: -30000, knownIncomeCentavos: 0, knownExpenseCentavos: 30000 },
        ],
      },
      previous: expectedMayConvertedCashFlow, expenseChange: null, incomeChange: null, savingsRate: -7244,
    },
    budgetComparisons: [
      {
        name: 'Fixture plan', id: 'plan', currency: 'MXN', budgetCentavos: 50000,
        spending: { success: true, currency: 'MXN', total: 20614, report: expectedJuneFoodConvertedCashFlow },
        isOverBudget: false,
        mainComparison: { complete: true, toCurrency: 'MXN', policy: 'current_plan_today_vs_transaction_date_spending', plan: expectedFoodPlanConversion, spending: expectedJuneFoodConvertedCashFlow, remainingCentavos: 29386 },
      },
    ],
    complete: true,
    recap: {
      id: '<generated id 2>', basis: 'gross_cashflow', currencyScope: 'all', currencies: [ 'MXN', 'USD' ], type: 'monthly',
      period_start: '2026-06-01', period_end: '2026-06-30', title: 'Monthly Recap: June 2026',
      summary: 'Gross cash flow (gross_cashflow); not net consumption. This month spans 2 currencies, so amounts are shown separately with no FX conversion. MXN: earned MX$15.00 and spent MX$1,083.06, deficit -MX$1,068.06 (-7120% savings rate). MXN top categories: Other Expenses (MX$300.00); Other (MX$285.00); Food (MX$200.03); coffee (MX$120.01); Coffee (MX$120.01). MXN biggest expense: other-expenses at MX$300.00. USD: earned $0.00 and spent $1.00, deficit -$1.00 (0% savings rate). USD top categories: Coffee ($0.34); Food ($0.33); Transport ($0.33). USD biggest expense: usd-split at $1.00.',
      highlights: [
        { label: 'MXN Income', value: 'MX$15.00', change: '+100%' },
        { label: 'MXN Expenses', value: 'MX$1,083.06', change: '+3510%' }, { label: 'MXN Savings Rate', value: '-7120%' },
        { label: 'USD Income', value: '$0.00', change: '0%' }, { label: 'USD Expenses', value: '$1.00', change: '-1%' },
        { label: 'USD Savings Rate', value: '0%' },
      ],
      generated_at: '<ISO timestamp>',
    },
    totalsByCurrency: [
      {
        currency: 'MXN', totalExpenses: 1083.06, totalIncome: 15, previousExpenses: 30, previousIncome: 0,
        expenseChange: '+3510%', incomeChange: '+100%', savings: -1068.06, savingsRate: -7120,
        topCategories: [ { category: 'Other Expenses', total: 300, count: 1 }, { category: 'Other', total: 285, count: 2 }, { category: 'Food', total: 200.03, count: 4 }, { category: 'coffee', total: 120.01, count: 1 }, { category: 'Coffee', total: 120.01, count: 1 } ],
        biggestExpense: { description: 'other-expenses', amount: 300, category: 'Other Expenses' },
      },
      {
        currency: 'USD', totalExpenses: 1, totalIncome: 0, previousExpenses: 1.01, previousIncome: 0, expenseChange: '-1%',
        incomeChange: '0%', savings: -1, savingsRate: 0,
        topCategories: [ { category: 'Coffee', total: 0.34, count: 1 }, { category: 'Food', total: 0.33, count: 1 }, { category: 'Transport', total: 0.33, count: 1 } ],
        biggestExpense: { description: 'usd-split', amount: 1, category: 'Other Expenses' },
      },
    ],
    message: 'Generated monthly recap with per-currency totals. See totalsByCurrency for exact figures; no FX conversion was applied.',
  },
  'recap-may': {
    success: true, basis: 'gross_cashflow',
    mainConversion: {
      toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false, policy: 'transaction_date_parent_then_allocation',
      current: expectedMayConvertedCashFlow,
      previous: {
        success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
        period: { start: '2026-04-01', end: '2026-04-30' }, toCurrency: 'MXN', reason: null, complete: true, incomeCentavos: 0,
        expenseCentavos: 0, netCentavos: 0, knownIncomeCentavos: 0, knownExpenseCentavos: 0,
        conversion: { complete: true, toCurrency: 'MXN', totalCentavos: 0, knownTotalCentavos: 0, nativeTotals: [], unresolvedIds: [], converted: [], reason: null },
        allocations: [], months: [], categories: [],
      },
      expenseChange: null, incomeChange: null, savingsRate: null,
    },
    budgetComparisons: [
      {
        name: 'Fixture plan', id: 'plan', currency: 'MXN', budgetCentavos: 50000,
        spending: {
          success: false, complete: false, basis: 'gross_cashflow', reason: 'budget_currency_conversion_required',
          currency: 'MXN', report: expectedMayFoodConvertedCashFlow,
          message: 'Budget spending is incomplete: direct dated rates into the original plan currency are required.',
        },
        isOverBudget: null,
        mainComparison: { complete: false, toCurrency: 'MXN', policy: 'current_plan_today_vs_transaction_date_spending', plan: expectedFoodPlanConversion, spending: expectedMayFoodConvertedCashFlow, remainingCentavos: null },
      },
    ],
    complete: true,
    recap: {
      id: '<generated id 1>', basis: 'gross_cashflow', currencyScope: 'all', currencies: [ 'MXN', 'USD' ], type: 'monthly',
      period_start: '2026-05-01', period_end: '2026-05-31', title: 'Monthly Recap: May 2026',
      summary: 'Gross cash flow (gross_cashflow); not net consumption. This month spans 2 currencies, so amounts are shown separately with no FX conversion. MXN: earned MX$0.00 and spent MX$30.00, deficit -MX$30.00 (0% savings rate). MXN top categories: Food (MX$20.00); Transport (MX$10.00). MXN biggest expense: may-food at MX$20.00. USD: earned $0.00 and spent $1.01, deficit -$1.01 (0% savings rate). USD top categories: Food ($1.01). USD biggest expense: may-no-fx at $1.01.',
      highlights: [
        { label: 'MXN Income', value: 'MX$0.00', change: '0%' }, { label: 'MXN Expenses', value: 'MX$30.00', change: '+100%' },
        { label: 'MXN Savings Rate', value: '0%' }, { label: 'USD Income', value: '$0.00', change: '0%' },
        { label: 'USD Expenses', value: '$1.01', change: '+100%' }, { label: 'USD Savings Rate', value: '0%' },
      ],
      generated_at: '<ISO timestamp>',
    },
    totalsByCurrency: [
      {
        currency: 'MXN', totalExpenses: 30, totalIncome: 0, previousExpenses: 0, previousIncome: 0, expenseChange: '+100%',
        incomeChange: '0%', savings: -30, savingsRate: 0,
        topCategories: [ { category: 'Food', total: 20, count: 1 }, { category: 'Transport', total: 10, count: 1 } ],
        biggestExpense: { description: 'may-food', amount: 20, category: 'Food' },
      },
      {
        currency: 'USD', totalExpenses: 1.01, totalIncome: 0, previousExpenses: 0, previousIncome: 0, expenseChange: '+100%',
        incomeChange: '0%', savings: -1.01, savingsRate: 0, topCategories: [ { category: 'Food', total: 1.01, count: 1 } ],
        biggestExpense: { description: 'may-no-fx', amount: 1.01, category: 'Food' },
      },
    ],
    message: 'Generated monthly recap with per-currency totals. See totalsByCurrency for exact figures; no FX conversion was applied.',
  },
  'recap-week': {
    success: true, basis: 'gross_cashflow',
    mainConversion: {
      toCurrency: 'MXN', reason: null, complete: true, policy: 'transaction_date_parent_then_allocation',
      current: {
        success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
        period: { start: '2026-06-12', end: '2026-06-18' }, toCurrency: 'MXN', reason: null, complete: true,
        incomeCentavos: 1500, expenseCentavos: 69654, netCentavos: -68154, knownIncomeCentavos: 1500,
        knownExpenseCentavos: 69654,
        conversion: {
          complete: true, toCurrency: 'MXN', totalCentavos: 71154, knownTotalCentavos: 71154,
          nativeTotals: [ { currency: 'MXN', amountCentavos: 69304 }, { currency: 'USD', amountCentavos: 100 } ],
          unresolvedIds: [],
          converted: [
            { id: 'mxn-split', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null },
            { id: 'usd-split', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null },
            { id: 'deleted-category', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null },
            { id: 'refund', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1500, missingReason: null },
            { id: 'Coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'food-today', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null },
            { id: 'other-expenses', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null },
            { id: 'uncategorized', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null },
          ],
          reason: null,
        },
        allocations: [
          { transactionId: 'mxn-split', allocationId: 'mxn-a', categoryId: 'food', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 4001, amountCentavos: 4001 },
          { transactionId: 'mxn-split', allocationId: 'mxn-b', categoryId: 'transport', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
          { transactionId: 'usd-split', allocationId: 'sp-a', categoryId: 'food', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 611 },
          { transactionId: 'usd-split', allocationId: 'sp-b', categoryId: 'transport', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 610 },
          { transactionId: 'usd-split', allocationId: 'sp-c', categoryId: 'z-coffee', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 34, amountCentavos: 629 },
          { transactionId: 'deleted-category', allocationId: 'deleted-category', categoryId: null, type: 'expense', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 350, amountCentavos: 350 },
          { transactionId: 'refund', allocationId: 'refund', categoryId: 'food', type: 'income', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 1500, amountCentavos: 1500 },
          { transactionId: 'Coffee', allocationId: 'Coffee', categoryId: 'z-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'coffee', allocationId: 'coffee', categoryId: 'a-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'food-today', allocationId: 'food-today', categoryId: 'food', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001 },
          { transactionId: 'other-expenses', allocationId: 'other-expenses', categoryId: 'b-other', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 30000, amountCentavos: 30000 },
          { transactionId: 'uncategorized', allocationId: 'uncategorized', categoryId: null, type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 450, amountCentavos: 450 },
        ],
        months: [ { month: '2026-06', complete: true, incomeCentavos: 1500, expenseCentavos: 69654, netCentavos: -68154, knownIncomeCentavos: 1500, knownExpenseCentavos: 69654 } ],
        categories: [
          { categoryId: 'food', complete: true, incomeCentavos: 1500, expenseCentavos: 11613, netCentavos: -10113, knownIncomeCentavos: 1500, knownExpenseCentavos: 11613 },
          { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 2610, netCentavos: -2610, knownIncomeCentavos: 0, knownExpenseCentavos: 2610 },
          { categoryId: 'z-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12630, netCentavos: -12630, knownIncomeCentavos: 0, knownExpenseCentavos: 12630 },
          { categoryId: null, complete: true, incomeCentavos: 0, expenseCentavos: 800, netCentavos: -800, knownIncomeCentavos: 0, knownExpenseCentavos: 800 },
          { categoryId: 'a-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12001, netCentavos: -12001, knownIncomeCentavos: 0, knownExpenseCentavos: 12001 },
          { categoryId: 'b-other', complete: true, incomeCentavos: 0, expenseCentavos: 30000, netCentavos: -30000, knownIncomeCentavos: 0, knownExpenseCentavos: 30000 },
        ],
      },
      previous: {
        success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
        period: { start: '2026-06-05', end: '2026-06-11' }, toCurrency: 'MXN', reason: null, complete: true, incomeCentavos: 0,
        expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000,
        conversion: {
          complete: true, toCurrency: 'MXN', totalCentavos: 1000, knownTotalCentavos: 1000,
          nativeTotals: [ { currency: 'MXN', amountCentavos: 1000 } ], unresolvedIds: [],
          converted: [ { id: 'archived-account', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null } ],
          reason: null,
        },
        allocations: [ { transactionId: 'archived-account', allocationId: 'archived-account', categoryId: 'food', type: 'expense', date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 } ],
        months: [ { month: '2026-06', complete: true, incomeCentavos: 0, expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000 } ],
        categories: [ { categoryId: 'food', complete: true, incomeCentavos: 0, expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000 } ],
      },
      expenseChange: '+6865%', incomeChange: '+100%', savingsRate: -4544,
    },
    budgetComparisons: [], complete: true,
    recap: {
      id: '<generated id 2>', basis: 'gross_cashflow', currencyScope: 'all', currencies: [ 'MXN', 'USD' ], type: 'weekly',
      period_start: '2026-06-12', period_end: '2026-06-18', title: 'Weekly Recap: Jun 12 - Jun 18',
      summary: 'Gross cash flow (gross_cashflow); not net consumption. This period spans 2 currencies, so amounts are shown separately with no FX conversion. MXN: spent MX$678.04 and earned MX$15.00. MXN top categories: Other Expenses (MX$300.00), coffee (MX$120.01), Coffee (MX$120.01). MXN biggest expense: other-expenses at MX$300.00. USD: spent $1.00 and earned $0.00. USD top categories: Coffee ($0.34), Food ($0.33), Transport ($0.33). USD biggest expense: usd-split at $1.00.',
      highlights: [ { label: 'MXN Spent', value: 'MX$678.04', change: '+6680%' }, { label: 'MXN Earned', value: 'MX$15.00', change: '+100%' }, { label: 'USD Spent', value: '$1.00', change: '+100%' }, { label: 'USD Earned', value: '$0.00', change: '0%' } ],
      generated_at: '<ISO timestamp>',
    },
    totalsByCurrency: [
      {
        currency: 'MXN', totalExpenses: 678.04, totalIncome: 15, previousExpenses: 10, previousIncome: 0,
        expenseChange: '+6680%', incomeChange: '+100%', savings: undefined, savingsRate: undefined,
        topCategories: [ { category: 'Other Expenses', total: 300, count: 1 }, { category: 'coffee', total: 120.01, count: 1 }, { category: 'Coffee', total: 120.01, count: 1 } ],
        biggestExpense: { description: 'other-expenses', amount: 300, category: 'Other Expenses' },
      },
      {
        currency: 'USD', totalExpenses: 1, totalIncome: 0, previousExpenses: 0, previousIncome: 0, expenseChange: '+100%',
        incomeChange: '0%', savings: undefined, savingsRate: undefined,
        topCategories: [ { category: 'Coffee', total: 0.34, count: 1 }, { category: 'Food', total: 0.33, count: 1 }, { category: 'Transport', total: 0.33, count: 1 } ],
        biggestExpense: { description: 'usd-split', amount: 1, category: 'Other Expenses' },
      },
    ],
    message: 'Generated weekly recap with per-currency totals. See totalsByCurrency for exact figures; no FX conversion was applied.',
  },
  anomalies: {
    success: true,
    mainConversion: {
      complete: false, toCurrency: 'MXN', reason: 'missing_direct_rate', basis: 'gross_cashflow',
      policy: 'transaction_date_parent_then_allocation', largeTransactionThresholdCurrencyMode: 'per_transaction_currency',
      realized: {
        success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
        period: { start: '2026-03-01', end: '2026-06-18' }, toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false,
        incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 103655,
        conversion: {
          complete: false, toCurrency: 'MXN', totalCentavos: null, knownTotalCentavos: 103655,
          nativeTotals: [ { currency: 'MXN', amountCentavos: 101805 }, { currency: 'USD', amountCentavos: 201 } ],
          unresolvedIds: [ 'may-no-fx' ],
          converted: [
            { id: 'march-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-03-10', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
            { id: 'may-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2000, missingReason: null },
            { id: 'may-no-fx', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-05-10', rateId: null, effectiveFrom: null, rateDecimal: null, direction: 'USD->MXN', complete: false, amountCentavos: null, missingReason: 'missing_direct_rate' },
            { id: 'may-transport', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-31', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
            { id: 'june-first', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 3001, missingReason: null },
            { id: 'other', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-04', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 26000, missingReason: null },
            { id: 'archived-account', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
            { id: 'mxn-split', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null },
            { id: 'usd-split', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null },
            { id: 'deleted-category', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null },
            { id: 'Coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'food-today', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null },
            { id: 'other-expenses', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null },
            { id: 'uncategorized', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null },
          ],
          reason: 'missing_direct_rate',
        },
        allocations: [
          { transactionId: 'march-food', allocationId: 'march-food', categoryId: 'food', type: 'expense', date: '2026-03-10', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
          { transactionId: 'may-food', allocationId: 'may-food', categoryId: 'food', type: 'expense', date: '2026-05-01', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
          { transactionId: 'may-no-fx', allocationId: 'may-no-fx', categoryId: 'food', type: 'expense', date: '2026-05-10', currency: 'USD', nativeAmountCentavos: 101, amountCentavos: null },
          { transactionId: 'may-transport', allocationId: 'may-transport', categoryId: 'transport', type: 'expense', date: '2026-05-31', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
          { transactionId: 'june-first', allocationId: 'june-first', categoryId: 'transport', type: 'expense', date: '2026-06-01', currency: 'MXN', nativeAmountCentavos: 3001, amountCentavos: 3001 },
          { transactionId: 'other', allocationId: 'other', categoryId: 'a-other', type: 'expense', date: '2026-06-04', currency: 'MXN', nativeAmountCentavos: 26000, amountCentavos: 26000 },
          { transactionId: 'archived-account', allocationId: 'archived-account', categoryId: 'food', type: 'expense', date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
          { transactionId: 'mxn-split', allocationId: 'mxn-a', categoryId: 'food', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 4001, amountCentavos: 4001 },
          { transactionId: 'mxn-split', allocationId: 'mxn-b', categoryId: 'transport', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
          { transactionId: 'usd-split', allocationId: 'sp-a', categoryId: 'food', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 611 },
          { transactionId: 'usd-split', allocationId: 'sp-b', categoryId: 'transport', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 610 },
          { transactionId: 'usd-split', allocationId: 'sp-c', categoryId: 'z-coffee', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 34, amountCentavos: 629 },
          { transactionId: 'deleted-category', allocationId: 'deleted-category', categoryId: null, type: 'expense', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 350, amountCentavos: 350 },
          { transactionId: 'Coffee', allocationId: 'Coffee', categoryId: 'z-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'coffee', allocationId: 'coffee', categoryId: 'a-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'food-today', allocationId: 'food-today', categoryId: 'food', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001 },
          { transactionId: 'other-expenses', allocationId: 'other-expenses', categoryId: 'b-other', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 30000, amountCentavos: 30000 },
          { transactionId: 'uncategorized', allocationId: 'uncategorized', categoryId: null, type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 450, amountCentavos: 450 },
        ],
        months: [
          { month: '2026-03', complete: true, incomeCentavos: 0, expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000 },
          { month: '2026-05', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 3000 },
          { month: '2026-06', complete: true, incomeCentavos: 0, expenseCentavos: 99655, netCentavos: -99655, knownIncomeCentavos: 0, knownExpenseCentavos: 99655 },
        ],
        categories: [
          { categoryId: 'food', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 15613 },
          { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 6611, netCentavos: -6611, knownIncomeCentavos: 0, knownExpenseCentavos: 6611 },
          { categoryId: 'a-other', complete: true, incomeCentavos: 0, expenseCentavos: 26000, netCentavos: -26000, knownIncomeCentavos: 0, knownExpenseCentavos: 26000 },
          { categoryId: 'z-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12630, netCentavos: -12630, knownIncomeCentavos: 0, knownExpenseCentavos: 12630 },
          { categoryId: null, complete: true, incomeCentavos: 0, expenseCentavos: 800, netCentavos: -800, knownIncomeCentavos: 0, knownExpenseCentavos: 800 },
          { categoryId: 'a-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12001, netCentavos: -12001, knownIncomeCentavos: 0, knownExpenseCentavos: 12001 },
          { categoryId: 'b-other', complete: true, incomeCentavos: 0, expenseCentavos: 30000, netCentavos: -30000, knownIncomeCentavos: 0, knownExpenseCentavos: 30000 },
        ],
      },
      current: {
        success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
        period: { start: '2026-06-01', end: '2026-06-18' }, toCurrency: 'MXN', reason: null, complete: true, incomeCentavos: 0,
        expenseCentavos: 99655, netCentavos: -99655, knownIncomeCentavos: 0, knownExpenseCentavos: 99655,
        conversion: {
          complete: true, toCurrency: 'MXN', totalCentavos: 99655, knownTotalCentavos: 99655,
          nativeTotals: [ { currency: 'MXN', amountCentavos: 97805 }, { currency: 'USD', amountCentavos: 100 } ],
          unresolvedIds: [],
          converted: [
            { id: 'june-first', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 3001, missingReason: null },
            { id: 'other', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-04', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 26000, missingReason: null },
            { id: 'archived-account', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-09', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
            { id: 'mxn-split', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-15', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 6001, missingReason: null },
            { id: 'usd-split', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-06-16', rateId: '<generated id 1>', effectiveFrom: '2026-05-15', rateDecimal: '18.5', direction: 'USD->MXN', complete: true, amountCentavos: 1850, missingReason: null },
            { id: 'deleted-category', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-17', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 350, missingReason: null },
            { id: 'Coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
            { id: 'food-today', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 7001, missingReason: null },
            { id: 'other-expenses', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 30000, missingReason: null },
            { id: 'uncategorized', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 450, missingReason: null },
          ],
          reason: null,
        },
        allocations: [
          { transactionId: 'june-first', allocationId: 'june-first', categoryId: 'transport', type: 'expense', date: '2026-06-01', currency: 'MXN', nativeAmountCentavos: 3001, amountCentavos: 3001 },
          { transactionId: 'other', allocationId: 'other', categoryId: 'a-other', type: 'expense', date: '2026-06-04', currency: 'MXN', nativeAmountCentavos: 26000, amountCentavos: 26000 },
          { transactionId: 'archived-account', allocationId: 'archived-account', categoryId: 'food', type: 'expense', date: '2026-06-09', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
          { transactionId: 'mxn-split', allocationId: 'mxn-a', categoryId: 'food', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 4001, amountCentavos: 4001 },
          { transactionId: 'mxn-split', allocationId: 'mxn-b', categoryId: 'transport', type: 'expense', date: '2026-06-15', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
          { transactionId: 'usd-split', allocationId: 'sp-a', categoryId: 'food', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 611 },
          { transactionId: 'usd-split', allocationId: 'sp-b', categoryId: 'transport', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 33, amountCentavos: 610 },
          { transactionId: 'usd-split', allocationId: 'sp-c', categoryId: 'z-coffee', type: 'expense', date: '2026-06-16', currency: 'USD', nativeAmountCentavos: 34, amountCentavos: 629 },
          { transactionId: 'deleted-category', allocationId: 'deleted-category', categoryId: null, type: 'expense', date: '2026-06-17', currency: 'MXN', nativeAmountCentavos: 350, amountCentavos: 350 },
          { transactionId: 'Coffee', allocationId: 'Coffee', categoryId: 'z-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'coffee', allocationId: 'coffee', categoryId: 'a-coffee', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 12001, amountCentavos: 12001 },
          { transactionId: 'food-today', allocationId: 'food-today', categoryId: 'food', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 7001, amountCentavos: 7001 },
          { transactionId: 'other-expenses', allocationId: 'other-expenses', categoryId: 'b-other', type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 30000, amountCentavos: 30000 },
          { transactionId: 'uncategorized', allocationId: 'uncategorized', categoryId: null, type: 'expense', date: '2026-06-18', currency: 'MXN', nativeAmountCentavos: 450, amountCentavos: 450 },
        ],
        months: [ { month: '2026-06', complete: true, incomeCentavos: 0, expenseCentavos: 99655, netCentavos: -99655, knownIncomeCentavos: 0, knownExpenseCentavos: 99655 } ],
        categories: [
          { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 5611, netCentavos: -5611, knownIncomeCentavos: 0, knownExpenseCentavos: 5611 },
          { categoryId: 'a-other', complete: true, incomeCentavos: 0, expenseCentavos: 26000, netCentavos: -26000, knownIncomeCentavos: 0, knownExpenseCentavos: 26000 },
          { categoryId: 'food', complete: true, incomeCentavos: 0, expenseCentavos: 12613, netCentavos: -12613, knownIncomeCentavos: 0, knownExpenseCentavos: 12613 },
          { categoryId: 'z-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12630, netCentavos: -12630, knownIncomeCentavos: 0, knownExpenseCentavos: 12630 },
          { categoryId: null, complete: true, incomeCentavos: 0, expenseCentavos: 800, netCentavos: -800, knownIncomeCentavos: 0, knownExpenseCentavos: 800 },
          { categoryId: 'a-coffee', complete: true, incomeCentavos: 0, expenseCentavos: 12001, netCentavos: -12001, knownIncomeCentavos: 0, knownExpenseCentavos: 12001 },
          { categoryId: 'b-other', complete: true, incomeCentavos: 0, expenseCentavos: 30000, netCentavos: -30000, knownIncomeCentavos: 0, knownExpenseCentavos: 30000 },
        ],
      },
      historical: {
        success: true, basis: 'gross_cashflow', policy: 'transaction_date_parent_then_allocation',
        period: { start: '2026-03-01', end: '2026-05-31' }, toCurrency: 'MXN', reason: 'missing_direct_rate', complete: false,
        incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 4000,
        conversion: {
          complete: false, toCurrency: 'MXN', totalCentavos: null, knownTotalCentavos: 4000,
          nativeTotals: [ { currency: 'MXN', amountCentavos: 4000 }, { currency: 'USD', amountCentavos: 101 } ],
          unresolvedIds: [ 'may-no-fx' ],
          converted: [
            { id: 'march-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-03-10', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
            { id: 'may-food', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-01', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 2000, missingReason: null },
            { id: 'may-no-fx', fromCurrency: 'USD', toCurrency: 'MXN', asOfDate: '2026-05-10', rateId: null, effectiveFrom: null, rateDecimal: null, direction: 'USD->MXN', complete: false, amountCentavos: null, missingReason: 'missing_direct_rate' },
            { id: 'may-transport', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-05-31', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 1000, missingReason: null },
          ],
          reason: 'missing_direct_rate',
        },
        allocations: [
          { transactionId: 'march-food', allocationId: 'march-food', categoryId: 'food', type: 'expense', date: '2026-03-10', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
          { transactionId: 'may-food', allocationId: 'may-food', categoryId: 'food', type: 'expense', date: '2026-05-01', currency: 'MXN', nativeAmountCentavos: 2000, amountCentavos: 2000 },
          { transactionId: 'may-no-fx', allocationId: 'may-no-fx', categoryId: 'food', type: 'expense', date: '2026-05-10', currency: 'USD', nativeAmountCentavos: 101, amountCentavos: null },
          { transactionId: 'may-transport', allocationId: 'may-transport', categoryId: 'transport', type: 'expense', date: '2026-05-31', currency: 'MXN', nativeAmountCentavos: 1000, amountCentavos: 1000 },
        ],
        months: [
          { month: '2026-03', complete: true, incomeCentavos: 0, expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000 },
          { month: '2026-05', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 3000 },
        ],
        categories: [
          { categoryId: 'food', complete: false, incomeCentavos: null, expenseCentavos: null, netCentavos: null, knownIncomeCentavos: 0, knownExpenseCentavos: 3000 },
          { categoryId: 'transport', complete: true, incomeCentavos: 0, expenseCentavos: 1000, netCentavos: -1000, knownIncomeCentavos: 0, knownExpenseCentavos: 1000 },
        ],
      },
      anomalies: null,
      knownAnomalies: [
        { type: 'spending_spike', severity: 'high', categoryId: 'transport', amountCentavos: 5611, description: 'Dated main-currency spending pace projects MX$93.52, 2706% above the recent average.' },
        { type: 'duplicate_charge', severity: 'medium', transactionId: 'Coffee', amountCentavos: 12001, description: 'Native-currency detection; amount presented at its transaction-date rate.' },
      ],
      nativeDetections: [
        {
          id: '<generated id 2>', transactionId: 'Coffee',
          conversion: { id: 'Coffee', fromCurrency: 'MXN', toCurrency: 'MXN', asOfDate: '2026-06-18', rateId: null, effectiveFrom: null, rateDecimal: '1', direction: 'MXN->MXN', complete: true, amountCentavos: 12001, missingReason: null },
        },
        { id: '<generated id 3>', transactionId: null, conversion: null },
        { id: '<generated id 4>', transactionId: null, conversion: null },
        { id: '<generated id 5>', transactionId: null, conversion: null },
        { id: '<generated id 6>', transactionId: 'july-first', conversion: null },
      ],
    },
    totalAnomalies: 5, largeTransactionThresholdCurrencyMode: 'per_transaction_currency',
    bySeverity: { high: 2, medium: 3, low: 0 },
    anomalies: [
      { id: '<generated id 3>', type: 'spending_spike', severity: 'high', title: 'Food spending spike', description: 'Current pace projects MX$200.03 this month, about 1900% above the recent average.', amount: 120.02, detectedAt: '<ISO timestamp>' },
      { id: '<generated id 4>', type: 'spending_spike', severity: 'high', title: 'Transport spending spike', description: 'Current pace projects MX$83.35 this month, about 2401% above the recent average.', amount: 50.01, detectedAt: '<ISO timestamp>' },
      { id: '<generated id 2>', type: 'duplicate_charge', severity: 'medium', title: 'Possible duplicate: Coffee', description: 'Two charges of MX$120.01 at Coffee landed within 0 hours.', transactionId: 'Coffee', amount: 120.01, detectedAt: '<ISO timestamp>' },
      { id: '<generated id 5>', type: 'spending_spike', severity: 'medium', title: 'Food spending spike', description: 'Current pace projects $0.55 this month, about 63% above the recent average.', amount: 0.33, detectedAt: '<ISO timestamp>' },
      { id: '<generated id 6>', type: 'large_transaction', severity: 'medium', title: 'Large transaction: july-first', description: 'MX$900.00 expense on Jul 1.', transactionId: 'july-first', amount: 900, detectedAt: '<ISO timestamp>' },
    ],
    message: 'Detected 5 anomalyies. Large-transaction thresholds were evaluated independently within each currency.',
  },
  'sanity-today': {
    success: true, complete: true, asOf: '2026-06-18', daysAhead: 30, cutoffDate: '2026-07-18', redacted: false,
    status: 'critical', summary: { totalFindings: 14, critical: 2, warning: 10, info: 2 },
    findings: [
      expectedDuplicateCoffeeFinding,
      {
        severity: 'critical', type: 'balance_mismatch', accountId: 'mxn', accountName: 'Peso cash', storedBalance: 0,
        storedBalanceCentavos: 0, computedBalance: -2998.06, computedBalanceCentavos: -299806, currency: 'MXN',
        accountMode: 'transactional', message: 'Account mxn stored balance differs from transaction-derived balance.',
      },
      {
        severity: 'critical', type: 'balance_mismatch', accountId: 'usd', accountName: 'Dollar cash', storedBalance: 0,
        storedBalanceCentavos: 0, computedBalance: -2.01, computedBalanceCentavos: -201, currency: 'USD',
        accountMode: 'transactional', message: 'Account usd stored balance differs from transaction-derived balance.',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction uncategorized is missing a category.',
        transactionId: 'uncategorized', accountId: 'mxn', accountName: 'Peso cash', description: 'uncategorized',
        date: '2026-06-18', amount: 4.5, amountCentavos: 450, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction deleted-category is missing a category.',
        transactionId: 'deleted-category', accountId: 'mxn', accountName: 'Peso cash', description: 'deleted-category',
        date: '2026-06-17', amount: 3.5, amountCentavos: 350, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction mxn-split is missing a category.',
        transactionId: 'mxn-split', accountId: 'mxn', accountName: 'Peso cash', description: 'mxn-split', date: '2026-06-15',
        amount: 60.01, amountCentavos: 6001, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction excluded is missing a category.',
        transactionId: 'excluded', accountId: 'mxn', accountName: 'Peso cash', description: 'excluded', date: '2026-06-12',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction staged is missing a category.',
        transactionId: 'staged', accountId: 'mxn', accountName: 'Peso cash', description: 'staged', date: '2026-06-11',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'old_pending_transaction', message: 'Pending transaction pending is older than 7 days.',
        transactionId: 'pending', accountId: 'mxn', accountName: 'Peso cash', description: 'pending', date: '2026-06-10',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction pending is missing a category.',
        transactionId: 'pending', accountId: 'mxn', accountName: 'Peso cash', description: 'pending', date: '2026-06-10',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'high_other_expenses', basis: 'gross_cashflow', currency: 'MXN', categoryId: 'a-other',
        categoryName: 'Other', periodStart: '2026-06-01', periodEnd: '2026-06-18', amount: 260, amountCentavos: 26000,
        threshold: 250, thresholdCentavos: 25000,
        message: 'Other Expenses are above the configured threshold for the current month.',
      },
      {
        severity: 'warning', type: 'high_other_expenses', basis: 'gross_cashflow', currency: 'MXN', categoryId: 'b-other',
        categoryName: 'Other Expenses', periodStart: '2026-06-01', periodEnd: '2026-06-18', amount: 300, amountCentavos: 30000,
        threshold: 250, thresholdCentavos: 25000,
        message: 'Other Expenses are above the configured threshold for the current month.',
      },
      {
        severity: 'info', type: 'recent_provenance_write', auditId: '<generated id 1>', entity: 'settings',
        entityId: 'main_currency', action: 'UPDATE', source: 'cli', note: null, createdAt: '<ISO timestamp>',
        message: 'Recent provenance-tagged write <generated id 1> from cli.',
      },
      {
        severity: 'info', type: 'recent_provenance_write', auditId: '<generated id 2>', entity: 'manual_exchange_rates',
        entityId: '<generated id 3>', action: 'CREATE', source: 'cli', note: 'Synthetic fixture rate',
        createdAt: '<ISO timestamp>', message: 'Recent provenance-tagged write <generated id 2> from cli.',
      },
    ],
    message: 'Finance sanity check found 14 finding(s): 2 critical, 10 warning, 2 info.',
  },
  'sanity-end': {
    success: true, complete: true, asOf: '2026-06-30', daysAhead: 30, cutoffDate: '2026-07-30', redacted: false,
    status: 'critical', summary: { totalFindings: 12, critical: 2, warning: 10, info: 0 },
    findings: [
      expectedDuplicateCoffeeFinding,
      {
        severity: 'critical', type: 'balance_mismatch', accountId: 'mxn', accountName: 'Peso cash', storedBalance: 0,
        storedBalanceCentavos: 0, computedBalance: -2998.06, computedBalanceCentavos: -299806, currency: 'MXN',
        accountMode: 'transactional', message: 'Account mxn stored balance differs from transaction-derived balance.',
      },
      {
        severity: 'critical', type: 'balance_mismatch', accountId: 'usd', accountName: 'Dollar cash', storedBalance: 0,
        storedBalanceCentavos: 0, computedBalance: -2.01, computedBalanceCentavos: -201, currency: 'USD',
        accountMode: 'transactional', message: 'Account usd stored balance differs from transaction-derived balance.',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction uncategorized is missing a category.',
        transactionId: 'uncategorized', accountId: 'mxn', accountName: 'Peso cash', description: 'uncategorized',
        date: '2026-06-18', amount: 4.5, amountCentavos: 450, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction deleted-category is missing a category.',
        transactionId: 'deleted-category', accountId: 'mxn', accountName: 'Peso cash', description: 'deleted-category',
        date: '2026-06-17', amount: 3.5, amountCentavos: 350, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction mxn-split is missing a category.',
        transactionId: 'mxn-split', accountId: 'mxn', accountName: 'Peso cash', description: 'mxn-split', date: '2026-06-15',
        amount: 60.01, amountCentavos: 6001, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction excluded is missing a category.',
        transactionId: 'excluded', accountId: 'mxn', accountName: 'Peso cash', description: 'excluded', date: '2026-06-12',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction staged is missing a category.',
        transactionId: 'staged', accountId: 'mxn', accountName: 'Peso cash', description: 'staged', date: '2026-06-11',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'old_pending_transaction', message: 'Pending transaction pending is older than 7 days.',
        transactionId: 'pending', accountId: 'mxn', accountName: 'Peso cash', description: 'pending', date: '2026-06-10',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'missing_category', message: 'Expense transaction pending is missing a category.',
        transactionId: 'pending', accountId: 'mxn', accountName: 'Peso cash', description: 'pending', date: '2026-06-10',
        amount: 100, amountCentavos: 10000, currency: 'MXN',
      },
      {
        severity: 'warning', type: 'high_other_expenses', basis: 'gross_cashflow', currency: 'MXN', categoryId: 'a-other',
        categoryName: 'Other', periodStart: '2026-06-01', periodEnd: '2026-06-30', amount: 285, amountCentavos: 28500,
        threshold: 250, thresholdCentavos: 25000,
        message: 'Other Expenses are above the configured threshold for the current month.',
      },
      {
        severity: 'warning', type: 'high_other_expenses', basis: 'gross_cashflow', currency: 'MXN', categoryId: 'b-other',
        categoryName: 'Other Expenses', periodStart: '2026-06-01', periodEnd: '2026-06-30', amount: 300, amountCentavos: 30000,
        threshold: 250, thresholdCentavos: 25000,
        message: 'Other Expenses are above the configured threshold for the current month.',
      },
    ],
    message: 'Finance sanity check found 12 finding(s): 2 critical, 10 warning, 0 info.',
  },
  'summary-today': {
    success: true, reason: null, basis: 'gross_cashflow', currency: 'MXN',
    scope: { accountIds: [], excludeAccountIds: [], categoryIds: [], excludeCategoryIds: [], tags: [], excludeTags: [] },
    window: { period: 'month', start: '2026-06-01', end: '2026-06-18', periodStart: '2026-06-01', periodEnd: '2026-06-30', asOf: '2026-06-18', through: 'as_of', weekStartsOn: 0, timeZone: localTimeZone, requested: { start: null, end: null } },
    groupBy: 'category', definitionPolicy: 'current_definition_as_of',
    fxPolicy: 'recognition_transaction_date_parent_then_allocation', complete: true,
    totals: { expenseCentavos: 99655, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    known: { expenseCentavos: 99655, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    budgetUsage: { measure: 'expenseCentavos', complete: true, amountCentavos: 99655, knownAmountCentavos: 99655, issues: [] },
    nativeTotals: [
      { currency: 'MXN', known: { expenseCentavos: 97805, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
      { currency: 'USD', known: { expenseCentavos: 100, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
    ],
    issues: [], allocations: expectedJuneToDateAllocations,
    transactionIds: [ 'Coffee', 'archived-account', 'coffee', 'deleted-category', 'food-today', 'june-first', 'mxn-split', 'other', 'other-expenses', 'refund', 'uncategorized', 'usd-split' ],
    contributors: expectedJuneToDateContributors, groups: expectedJuneToDateGroups,
    conversions: expectedJuneToDateConversions, repayments: [], classificationComplete: null,
    unresolvedClassificationIds: [],
    coverage: { required: false, complete: false, selectedAccountIds: [ 'archive', 'mxn', 'usd' ], uncoveredAccountIds: [ 'archive', 'mxn', 'usd' ], evidence: [] },
    report: {
      basis: 'gross_cashflow', currency: 'MXN',
      scope: { accountIds: [], excludeAccountIds: [], categoryIds: [], excludeCategoryIds: [], tags: [], excludeTags: [] },
      window: { period: 'month', start: '2026-06-01', end: '2026-06-18', periodStart: '2026-06-01', periodEnd: '2026-06-30', asOf: '2026-06-18', through: 'as_of', weekStartsOn: 0, timeZone: localTimeZone, requested: { start: null, end: null } },
      groupBy: 'category', definitionPolicy: 'current_definition_as_of',
      fxPolicy: 'recognition_transaction_date_parent_then_allocation', complete: true,
      totals: { expenseCentavos: 99655, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
      known: { expenseCentavos: 99655, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
      budgetUsage: { measure: 'expenseCentavos', complete: true, amountCentavos: 99655, knownAmountCentavos: 99655, issues: [] },
      nativeTotals: [
        { currency: 'MXN', known: { expenseCentavos: 97805, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
        { currency: 'USD', known: { expenseCentavos: 100, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
      ],
      issues: [], allocations: expectedJuneToDateAllocations,
      transactionIds: [ 'Coffee', 'archived-account', 'coffee', 'deleted-category', 'food-today', 'june-first', 'mxn-split', 'other', 'other-expenses', 'refund', 'uncategorized', 'usd-split' ],
      contributors: expectedJuneToDateContributors, groups: expectedJuneToDateGroups,
      conversions: expectedJuneToDateConversions, repayments: [], classificationComplete: null,
      unresolvedClassificationIds: [],
      coverage: { required: false, complete: false, selectedAccountIds: [ 'archive', 'mxn', 'usd' ], uncoveredAccountIds: [ 'archive', 'mxn', 'usd' ], evidence: [] },
    },
    period: { start: '2026-06-01', end: '2026-06-18' }, totalExpenses: 996.55, totalIncome: 15, netSavings: -981.55,
    totalsByCurrency: [ { currency: 'MXN', totalExpenses: 978.05, totalIncome: 15, netSavings: -963.05 }, { currency: 'USD', totalExpenses: 1, totalIncome: 0, netSavings: -1 } ],
    nativeTotalsComplete: true, nativeTotalsReason: null, mixedCurrency: true,
    byCategory: [
      { currency: 'MXN', categoryId: 'a-coffee', category: 'coffee', categoryKey: 'a-coffee', amount: 120.01, transactionCount: 1, percentage: 12 },
      { currency: 'MXN', categoryId: 'a-other', category: 'Other', categoryKey: 'a-other', amount: 260, transactionCount: 1, percentage: 27 },
      { currency: 'MXN', categoryId: 'b-other', category: 'Other Expenses', categoryKey: 'b-other', amount: 300, transactionCount: 1, percentage: 31 },
      { currency: 'MXN', categoryId: 'food', category: 'Food', categoryKey: 'food', amount: 120.02, transactionCount: 3, percentage: 12 },
      { currency: 'MXN', categoryId: 'transport', category: 'Transport', categoryKey: 'transport', amount: 50.01, transactionCount: 2, percentage: 5 },
      { currency: 'MXN', categoryId: 'z-coffee', category: 'Coffee', categoryKey: 'z-coffee', amount: 120.01, transactionCount: 1, percentage: 12 },
      { currency: 'MXN', categoryId: null, category: 'Uncategorized', categoryKey: '__uncategorized__', amount: 8, transactionCount: 2, percentage: 1 },
      { currency: 'USD', categoryId: 'food', category: 'Food', categoryKey: 'food', amount: 0.33, transactionCount: 1, percentage: 33 },
      { currency: 'USD', categoryId: 'transport', category: 'Transport', categoryKey: 'transport', amount: 0.33, transactionCount: 1, percentage: 33 },
      { currency: 'USD', categoryId: 'z-coffee', category: 'Coffee', categoryKey: 'z-coffee', amount: 0.34, transactionCount: 1, percentage: 34 },
    ],
    contributorPreview: expectedJuneToDateContributors, contributorCount: 12,
    contributorQuery: {
      scope: { accountIds: [], excludeAccountIds: [], categoryIds: [], excludeCategoryIds: [], tags: [], excludeTags: [] },
      basis: 'gross_cashflow', currency: 'MXN', period: 'month', asOf: '2026-06-18', start: '2026-06-01', end: '2026-06-30',
      through: 'as_of', weekStartsOn: 0, timeZone: localTimeZone, limit: 20,
    },
    message: 'Scoped actual spending is complete.',
  },
  'summary-end': {
    success: true, reason: null, basis: 'gross_cashflow', currency: 'MXN',
    scope: { accountIds: [], excludeAccountIds: [], categoryIds: [], excludeCategoryIds: [], tags: [], excludeTags: [] },
    window: { period: 'month', start: '2026-06-01', end: '2026-06-30', periodStart: '2026-06-01', periodEnd: '2026-06-30', asOf: '2026-06-18', through: 'period_end', weekStartsOn: 0, timeZone: localTimeZone, requested: { start: null, end: null } },
    groupBy: 'category', definitionPolicy: 'current_definition_as_of',
    fxPolicy: 'recognition_transaction_date_parent_then_allocation', complete: true,
    totals: { expenseCentavos: 110156, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    known: { expenseCentavos: 110156, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
    budgetUsage: { measure: 'expenseCentavos', complete: true, amountCentavos: 110156, knownAmountCentavos: 110156, issues: [] },
    nativeTotals: [
      { currency: 'MXN', known: { expenseCentavos: 108306, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
      { currency: 'USD', known: { expenseCentavos: 100, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
    ],
    issues: [], allocations: expectedFullJuneAllocations,
    transactionIds: [ 'Coffee', 'archived-account', 'coffee', 'deleted-category', 'food-today', 'future-food', 'june-first', 'june-last', 'mxn-split', 'other', 'other-expenses', 'refund', 'uncategorized', 'usd-split' ],
    contributors: expectedFullJuneContributors, groups: expectedFullJuneGroups,
    conversions: expectedFullJuneConversions, repayments: [], classificationComplete: null,
    unresolvedClassificationIds: [],
    coverage: { required: false, complete: false, selectedAccountIds: [ 'archive', 'mxn', 'usd' ], uncoveredAccountIds: [ 'archive', 'mxn', 'usd' ], evidence: [] },
    report: {
      basis: 'gross_cashflow', currency: 'MXN',
      scope: { accountIds: [], excludeAccountIds: [], categoryIds: [], excludeCategoryIds: [], tags: [], excludeTags: [] },
      window: { period: 'month', start: '2026-06-01', end: '2026-06-30', periodStart: '2026-06-01', periodEnd: '2026-06-30', asOf: '2026-06-18', through: 'period_end', weekStartsOn: 0, timeZone: localTimeZone, requested: { start: null, end: null } },
      groupBy: 'category', definitionPolicy: 'current_definition_as_of',
      fxPolicy: 'recognition_transaction_date_parent_then_allocation', complete: true,
      totals: { expenseCentavos: 110156, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
      known: { expenseCentavos: 110156, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
      budgetUsage: { measure: 'expenseCentavos', complete: true, amountCentavos: 110156, knownAmountCentavos: 110156, issues: [] },
      nativeTotals: [
        { currency: 'MXN', known: { expenseCentavos: 108306, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
        { currency: 'USD', known: { expenseCentavos: 100, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
      ],
      issues: [], allocations: expectedFullJuneAllocations,
      transactionIds: [ 'Coffee', 'archived-account', 'coffee', 'deleted-category', 'food-today', 'future-food', 'june-first', 'june-last', 'mxn-split', 'other', 'other-expenses', 'refund', 'uncategorized', 'usd-split' ],
      contributors: expectedFullJuneContributors, groups: expectedFullJuneGroups,
      conversions: expectedFullJuneConversions, repayments: [], classificationComplete: null,
      unresolvedClassificationIds: [],
      coverage: { required: false, complete: false, selectedAccountIds: [ 'archive', 'mxn', 'usd' ], uncoveredAccountIds: [ 'archive', 'mxn', 'usd' ], evidence: [] },
    },
    period: { start: '2026-06-01', end: '2026-06-30' }, totalExpenses: 1101.56, totalIncome: 15, netSavings: -1086.56,
    totalsByCurrency: [ { currency: 'MXN', totalExpenses: 1083.06, totalIncome: 15, netSavings: -1068.06 }, { currency: 'USD', totalExpenses: 1, totalIncome: 0, netSavings: -1 } ],
    nativeTotalsComplete: true, nativeTotalsReason: null, mixedCurrency: true,
    byCategory: [
      { currency: 'MXN', categoryId: 'a-coffee', category: 'coffee', categoryKey: 'a-coffee', amount: 120.01, transactionCount: 1, percentage: 11 },
      { currency: 'MXN', categoryId: 'a-other', category: 'Other', categoryKey: 'a-other', amount: 285, transactionCount: 2, percentage: 26 },
      { currency: 'MXN', categoryId: 'b-other', category: 'Other Expenses', categoryKey: 'b-other', amount: 300, transactionCount: 1, percentage: 28 },
      { currency: 'MXN', categoryId: 'food', category: 'Food', categoryKey: 'food', amount: 200.03, transactionCount: 4, percentage: 18 },
      { currency: 'MXN', categoryId: 'transport', category: 'Transport', categoryKey: 'transport', amount: 50.01, transactionCount: 2, percentage: 5 },
      { currency: 'MXN', categoryId: 'z-coffee', category: 'Coffee', categoryKey: 'z-coffee', amount: 120.01, transactionCount: 1, percentage: 11 },
      { currency: 'MXN', categoryId: null, category: 'Uncategorized', categoryKey: '__uncategorized__', amount: 8, transactionCount: 2, percentage: 1 },
      { currency: 'USD', categoryId: 'food', category: 'Food', categoryKey: 'food', amount: 0.33, transactionCount: 1, percentage: 33 },
      { currency: 'USD', categoryId: 'transport', category: 'Transport', categoryKey: 'transport', amount: 0.33, transactionCount: 1, percentage: 33 },
      { currency: 'USD', categoryId: 'z-coffee', category: 'Coffee', categoryKey: 'z-coffee', amount: 0.34, transactionCount: 1, percentage: 34 },
    ],
    contributorPreview: expectedFullJuneContributors, contributorCount: 14,
    contributorQuery: {
      scope: { accountIds: [], excludeAccountIds: [], categoryIds: [], excludeCategoryIds: [], tags: [], excludeTags: [] },
      basis: 'gross_cashflow', currency: 'MXN', period: 'month', asOf: '2026-06-18', start: '2026-06-01', end: '2026-06-30',
      through: 'period_end', weekStartsOn: 0, timeZone: localTimeZone, limit: 20,
    },
    message: 'Scoped actual spending is complete.',
  },
  'budget-status': {
    success: true, reason: null, complete: true, basis: 'gross_cashflow', currency: 'MXN',
    budgets: [
      {
        id: 'plan', name: 'Fixture plan', amount: 500, amountCentavos: 50000, currency: 'MXN', period: 'monthly',
        categoryId: 'food', categoryName: 'Food',
        scope: { accountIds: [], excludeAccountIds: [], categoryIds: [ 'food' ], excludeCategoryIds: [], tags: [], excludeTags: [] },
        basis: 'gross_cashflow', isActive: true, complete: true, budgetAmount: 500, spentAmount: 126.13,
        knownSpentAmount: 126.13, remaining: 373.87, percentUsed: 25, isOverBudget: false, periodStart: '2026-06-01',
        periodEnd: '2026-06-18',
        window: { period: 'month', start: '2026-06-01', end: '2026-06-18', periodStart: '2026-06-01', periodEnd: '2026-06-30', asOf: '2026-06-18', through: 'as_of', weekStartsOn: 0, timeZone: localTimeZone, requested: { start: null, end: null } },
        comparison: { limitComparable: true, planPeriodStart: '2026-06-01', planPeriodEnd: '2026-06-30', definitionPolicy: 'current_definition_as_of', reason: null },
        definitionPolicy: 'current_definition_as_of',
        mainComparison: {
          complete: true, policy: 'current_plan_today_vs_transaction_date_spending', toCurrency: 'MXN',
          plan: expectedFoodPlanConversion,
          spending: {
            basis: 'gross_cashflow', currency: 'MXN',
            scope: { accountIds: [], excludeAccountIds: [], categoryIds: [ 'food' ], excludeCategoryIds: [], tags: [], excludeTags: [] },
            window: { period: 'month', start: '2026-06-01', end: '2026-06-18', periodStart: '2026-06-01', periodEnd: '2026-06-30', asOf: '2026-06-18', through: 'as_of', weekStartsOn: 0, timeZone: localTimeZone, requested: { start: null, end: null } },
            groupBy: 'none', definitionPolicy: 'current_definition_as_of',
            fxPolicy: 'recognition_transaction_date_parent_then_allocation', complete: true,
            totals: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
            known: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
            budgetUsage: { measure: 'expenseCentavos', complete: true, amountCentavos: 12613, knownAmountCentavos: 12613, issues: [] },
            nativeTotals: [
              { currency: 'MXN', known: { expenseCentavos: 12002, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
              { currency: 'USD', known: { expenseCentavos: 33, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
            ],
            issues: [], allocations: expectedFoodBudgetAllocations,
            transactionIds: [ 'archived-account', 'food-today', 'mxn-split', 'refund', 'usd-split' ],
            contributors: expectedFoodBudgetContributors,
            groups: [
              {
                key: null, complete: true,
                totals: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
                known: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
                transactionIds: [ 'archived-account', 'food-today', 'mxn-split', 'refund', 'usd-split' ],
              },
            ],
            conversions: expectedFoodBudgetConversions, repayments: [], classificationComplete: null,
            unresolvedClassificationIds: [],
            coverage: { required: false, complete: false, selectedAccountIds: [ 'archive', 'mxn', 'usd' ], uncoveredAccountIds: [ 'archive', 'mxn', 'usd' ], evidence: [] },
            expenseCentavos: 12613,
          },
          remainingCentavos: 37387,
        },
        spending: {
          basis: 'gross_cashflow', currency: 'MXN',
          scope: { accountIds: [], excludeAccountIds: [], categoryIds: [ 'food' ], excludeCategoryIds: [], tags: [], excludeTags: [] },
          window: { period: 'month', start: '2026-06-01', end: '2026-06-18', periodStart: '2026-06-01', periodEnd: '2026-06-30', asOf: '2026-06-18', through: 'as_of', weekStartsOn: 0, timeZone: localTimeZone, requested: { start: null, end: null } },
          groupBy: 'category', definitionPolicy: 'current_definition_as_of',
          fxPolicy: 'recognition_transaction_date_parent_then_allocation', complete: true,
          totals: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
          known: { expenseCentavos: 12613, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null },
          budgetUsage: { measure: 'expenseCentavos', complete: true, amountCentavos: 12613, knownAmountCentavos: 12613, issues: [] },
          nativeTotals: [
            { currency: 'MXN', known: { expenseCentavos: 12002, incomeCentavos: 1500, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
            { currency: 'USD', known: { expenseCentavos: 33, incomeCentavos: 0, consumptionCentavos: null, earnedIncomeCentavos: null, otherIncomeCentavos: null, principalRecoveryCentavos: null, assetAcquisitionCentavos: null } },
          ],
          issues: [], allocations: expectedFoodBudgetAllocations,
          transactionIds: [ 'archived-account', 'food-today', 'mxn-split', 'refund', 'usd-split' ],
          contributors: expectedFoodBudgetContributors, groups: [ expectedGroupsFood ],
          conversions: expectedFoodBudgetConversions, repayments: [], classificationComplete: null,
          unresolvedClassificationIds: [],
          coverage: { required: false, complete: false, selectedAccountIds: [ 'archive', 'mxn', 'usd' ], uncoveredAccountIds: [ 'archive', 'mxn', 'usd' ], evidence: [] },
        },
        contributorPreview: expectedFoodBudgetContributors, contributorCount: 5,
        contributorQuery: { budgetId: 'plan', asOf: '2026-06-18', start: '2026-06-01', end: '2026-06-30', through: 'as_of', weekStartsOn: 0, timeZone: localTimeZone, period: 'month', limit: 20 },
      },
    ],
    totalsByCurrency: [ { currency: 'MXN', complete: true, totalBudget: 500, totalSpent: 126.13, totalRemaining: 373.87, overallPercentUsed: 25, reason: null } ],
    summary: { totalBudget: 500, totalSpent: 126.13, totalRemaining: 373.87, overallPercentUsed: 25, reason: null },
    message: '1 budget(s); independent limits are not additive.',
  },
}

// Block C: intentional differences and existing bugs, not desired behavior.
const monthly = () => run('get-spending-recap', { type: 'monthly' })
const trends = () => run('analyze-spending-trends', { months: 3 })
const anomalies = () => run('get-spending-anomalies')
const sanity = (asOf = today) => run('finance-sanity-check', { asOf })
const summary = () => run('get-spending-summary')
const budgetStatus = () => run('get-budget-status')

function anomalySpikes(result: { anomalies: Array<{ type: string; title: string; amount: number; description: string }> }) {
  return result.anomalies.filter((row) => row.type === 'spending_spike')
    .map(({ title, amount, description }) => ({ title, amount, description }))
}

function otherFindings(result: { findings: Array<{ type: string; categoryId: string; amountCentavos: number }> }) {
  return result.findings.filter((row) => row.type === 'high_other_expenses')
    .map(({ categoryId, amountCentavos }) => [categoryId, amountCentavos])
}

describe('C: current behavior, not desired behavior (open questions and known bugs)', () => {
  it('F1: excludes a fully linked card payment from every all-accounts spending figure', async () => {
    budget('a-other')
    tx('may-other', 500, '2026-05-20', 'a-other')
    tx('other', 1000, today, 'a-other')
    tx('card-payment', 30000, today, 'a-other')
    state.db.exec(`
      INSERT INTO accounts (id, name, type, currency) VALUES ('card', 'Card', 'credit_card', 'MXN');
      INSERT INTO credit_card_statements (id, account_id, statement_end_date, due_date, statement_balance, currency)
        VALUES ('statement', 'card', '2026-06-10', '2026-06-25', 30000, 'MXN');
      INSERT INTO card_statement_payment_links
        (id, statement_id, transaction_id, original_statement_id, original_transaction_id, amount, mode)
        VALUES ('link', 'statement', 'card-payment', 'statement', 'card-payment', 30000, 'apply_to_unpaid');
    `)
    const recap = await monthly()
    const status = await budgetStatus()
    const scoped = await summary()
    expect({
      trends: (await trends()).months.at(-1).topCategories,
      recap: recap.totalsByCurrency[0].topCategories,
      recapBudget: recap.budgetComparisons[0].spending.total,
      spikes: anomalySpikes(await anomalies()),
      sanity: otherFindings(await sanity()),
      summary: scoped.byCategory,
      repayments: scoped.repayments,
      budget: status.budgets[0].spentAmount,
    }).toStrictEqual({
      trends: [ { category: 'Other', categoryKey: 'a-other', amount: 10 } ],
      recap: [ { category: 'Other', total: 10, count: 1 } ], recapBudget: 1000,
      spikes: [ { title: 'Other spending spike', amount: 10, description: 'Current pace projects MX$16.67 this month, about 900% above the recent average.' } ],
      sanity: [],
      summary: [ { currency: 'MXN', categoryId: 'a-other', category: 'Other', categoryKey: 'a-other', amount: 10, transactionCount: 1, percentage: 100 } ],
      repayments: [ { transactionId: 'card-payment', linkIds: [ 'link' ], status: 'excluded_full_parent' } ], budget: 10,
    })
  })

  it('F2: labels a dangling category as its own complete Deleted category line everywhere', async () => {
    budget(null)
    tx('may-missing', 100, '2026-05-20', null)
    tx('may-null', 200, '2026-05-20', null)
    tx('june-missing', 7500, today, null)
    tx('june-null', 5000, today, null)
    state.db.pragma('foreign_keys = OFF')
    try {
      state.db.exec("UPDATE transactions SET category_id = 'legacy-id' WHERE id IN ('may-missing', 'june-missing')")
    } finally {
      state.db.pragma('foreign_keys = ON')
    }
    const scoped = await summary()
    const status = (await budgetStatus()).budgets[0]
    const check = await sanity()
    expect({
      trends: (await trends()).months.at(-1).topCategories,
      recap: (await monthly()).totalsByCurrency[0].topCategories,
      spikes: anomalySpikes(await anomalies()),
      sanity: check.findings.filter((row: { type: string }) => row.type === 'missing_category').map((row: { transactionId: string }) => row.transactionId),
      sanityOther: otherFindings(check),
      summary: scoped.byCategory,
      summaryComplete: scoped.complete,
      issues: scoped.issues,
      groupOrder: scoped.groups.map((row: { key: string | null }) => row.key),
      budget: [status.spentAmount, status.knownSpentAmount, status.complete],
    }).toStrictEqual({
      trends: [ { category: 'Deleted category', categoryKey: 'legacy-id', amount: 75 }, { category: 'Uncategorized', categoryKey: '__uncategorized__', amount: 50 } ],
      recap: [ { category: 'Deleted category', total: 75, count: 1 }, { category: 'Uncategorized', total: 50, count: 1 } ],
      spikes: [
        { title: 'Uncategorized spending spike', amount: 50, description: 'Current pace projects MX$83.33 this month, about 12400% above the recent average.' },
        { title: 'Deleted category spending spike', amount: 75, description: 'Current pace projects MX$125.00 this month, about 37400% above the recent average.' },
      ],
      sanity: [ 'june-null', 'june-missing', 'may-null', 'may-missing' ], sanityOther: [],
      summary: [
        { currency: 'MXN', categoryId: 'legacy-id', category: 'Deleted category', categoryKey: 'legacy-id', amount: 75, transactionCount: 1, percentage: 60 },
        { currency: 'MXN', categoryId: null, category: 'Uncategorized', categoryKey: '__uncategorized__', amount: 50, transactionCount: 1, percentage: 40 },
      ],
      summaryComplete: true,
      issues: [],
      groupOrder: [ null, 'legacy-id' ], budget: [ 125, 125, true ],
    })
  })

  it('F3: shows zero amounts in native trends and recap but not summary byCategory', async () => {
    tx('zero', 0)
    expect({
      trends: (await trends()).months[0].topCategories,
      recap: (await monthly()).totalsByCurrency[0].topCategories,
      summary: (await summary()).byCategory,
    }).toStrictEqual({ trends: [ { category: 'Food', categoryKey: 'food', amount: 0 } ], recap: [ { category: 'Food', total: 0, count: 1 } ], summary: [] })
  })

  it('F4: refuses invalid split totals in native tools and reports scoped known subtotals', async () => {
    tx('bad', 100)
    split('bad-split', 'bad', 'food', 1)
    tx('known', 305, today, 'transport')
    const scoped = await summary()
    const check = await sanity()
    expect({
      trends: await trends(),
      recap: await monthly(),
      anomalies: await anomalies(),
      sanity: check.findings.filter((row: { type: string }) => row.type === 'incomplete_cashflow_reporting'),
      summary: { complete: scoped.complete, reason: scoped.reason, known: scoped.known.expenseCentavos, total: scoped.totalExpenses, categories: scoped.byCategory },
    }).toStrictEqual({
      trends: {
        success: false, complete: false, basis: 'gross_cashflow', reason: 'invalid_category_allocations',
        transactionIds: [ 'bad' ],
        message: 'Gross cash-flow report is incomplete: transaction bad has invalid currency, centavo totals or category allocations. No partial totals are reported.',
      },
      recap: {
        success: false, complete: false, basis: 'gross_cashflow', reason: 'invalid_category_allocations',
        transactionIds: [ 'bad' ],
        message: 'Gross cash-flow report is incomplete: transaction bad has invalid currency, centavo totals or category allocations. No partial totals are reported.',
      },
      anomalies: {
        success: false, complete: false, basis: 'gross_cashflow', reason: 'invalid_category_allocations',
        transactionIds: [ 'bad' ],
        message: 'Gross cash-flow report is incomplete: transaction bad has invalid currency, centavo totals or category allocations. No partial totals are reported.',
        totalAnomalies: 0, largeTransactionThresholdCurrencyMode: 'per_transaction_currency',
        bySeverity: { high: 0, medium: 0, low: 0 }, anomalies: [],
      },
      sanity: [
        {
          severity: 'warning', type: 'incomplete_cashflow_reporting', success: false, complete: false, basis: 'gross_cashflow',
          reason: 'invalid_category_allocations', transactionIds: [ 'bad' ],
          message: 'Gross cash-flow report is incomplete: transaction bad has invalid currency, centavo totals or category allocations. No partial totals are reported.',
        },
      ],
      summary: { complete: false, reason: 'invalid_allocation', known: 305, total: null, categories: [ { currency: 'MXN', categoryId: 'transport', category: 'Transport', categoryKey: 'transport', amount: 3.05, transactionCount: 1, percentage: 100 } ] },
    })
  })

  it('F5: withholds only the missing-FX category in the converted reader but all core groups', () => {
    rate()
    tx('missing-fx', 100, '2026-05-10', 'food', 'usd')
    tx('known-mxn', 800, '2026-05-10', 'transport')
    tx('covered-usd', 200, '2026-05-31', 'transport', 'usd')
    const converted = readConvertedCashFlow('2026-05-01', '2026-05-31')
    if (!converted.success) throw new Error(converted.message)
    const scoped = core('2026-05-01', '2026-05-31')
    expect({
      converted: converted.categories.map((row) => [row.categoryId, row.complete, row.expenseCentavos, row.knownExpenseCentavos]),
      core: scoped.groups.map((row) => [row.key, row.complete, row.totals.expenseCentavos, row.known.expenseCentavos]),
    }).toStrictEqual({ converted: [ [ 'transport', true, 4500, 4500 ], [ 'food', false, null, 0 ] ], core: [ [ 'food', false, null, 0 ], [ 'transport', false, null, 4500 ] ] })
  })

  it('F6: includes future rows in monthly native trends/recap, but not category spikes or default scoped actuals', async () => {
    tx('may-other', 100, '2026-05-20', 'a-other')
    tx('other-now', 26000, today, 'a-other')
    tx('future-other', 60000, '2026-06-25', 'a-other')
    const detected = await anomalies()
    expect({
      trends: (await trends()).months.at(-1).topCategories,
      recap: (await monthly()).totalsByCurrency[0].topCategories,
      spikes: anomalySpikes(detected),
      large: detected.anomalies.filter((row: { type: string }) => row.type === 'large_transaction').map((row: { amount: number }) => row.amount),
      sanity: otherFindings(await sanity()),
      summary: (await summary()).totalExpenses,
      summaryEnd: (await run('get-spending-summary', { period: 'month', through: 'period_end' })).totalExpenses,
    }).toStrictEqual({
      trends: [ { category: 'Other', categoryKey: 'a-other', amount: 860 } ],
      recap: [ { category: 'Other', total: 860, count: 2 } ],
      spikes: [ { title: 'Other spending spike', amount: 260, description: 'Current pace projects MX$433.33 this month, about 129900% above the recent average.' } ],
      large: [ 600 ], sanity: [ [ 'a-other', 26000 ] ], summary: 260, summaryEnd: 860,
    })
  })

  it('F7: pins case-sensitive tie order and distinct-parent split count', async () => {
    tx('Coffee', 1100, today, 'z-coffee')
    tx('coffee', 1100, today, null)
    split('coffee-a', 'coffee', 'a-coffee', 600)
    split('coffee-b', 'coffee', 'a-coffee', 500)
    tx('null', 1100, today, null)
    expect({
      trends: (await trends()).months[0].topCategories,
      recap: (await monthly()).totalsByCurrency[0].topCategories,
    }).toStrictEqual({
      trends: [ { category: 'Uncategorized', categoryKey: '__uncategorized__', amount: 11 }, { category: 'coffee', categoryKey: 'a-coffee', amount: 11 }, { category: 'Coffee', categoryKey: 'z-coffee', amount: 11 } ],
      recap: [ { category: 'Uncategorized', total: 11, count: 1 }, { category: 'coffee', total: 11, count: 1 }, { category: 'Coffee', total: 11, count: 1 } ],
    })
  })

  it('bug 1: accepts a malformed March 10 allocation in native spike history', async () => {
    tx('historical-gap', 1000, '2026-03-10')
    split('gap-split', 'historical-gap', 'food', 300)
    tx('current', 1200)
    const result = await anomalies()
    expect({
      success: result.success,
      spikes: anomalySpikes(result),
      mainComplete: result.mainConversion.complete,
      mainReason: result.mainConversion.reason,
    }).toStrictEqual({ success: true, spikes: [ { title: 'Food spending spike', amount: 12, description: 'Current pace projects MX$20.00 this month, about 1900% above the recent average.' } ], mainComplete: false, mainReason: 'invalid_category_allocations' })
  })

  it('bugs 2 and 3: uses the largest parent category and flags split, pending, staged and excluded rows', async () => {
    tx('split-parent', 6001, today, null)
    split('food-allocation', 'split-parent', 'food', 4001)
    split('transport-allocation', 'split-parent', 'transport', 2000)
    tx('pending', 100, today, null)
    tx('staged', 200, today, null)
    tx('excluded', 300, today, null)
    state.db.exec(`
      UPDATE transactions SET status = 'pending' WHERE id = 'pending';
      UPDATE transactions SET ledger_treatment = 'staged_no_balance_impact' WHERE id = 'staged';
      UPDATE transactions SET reporting_treatment = 'exclude_from_cashflow' WHERE id = 'excluded';
    `)
    rate()
    tx('small-usd', 100, today, 'food', 'usd')
    const recap = await monthly()
    expect({
      biggestExpense: recap.totalsByCurrency[0].biggestExpense,
      top: recap.totalsByCurrency[0].topCategories,
      missing: (await sanity()).findings.filter((row: { type: string }) => row.type === 'missing_category').map((row: { transactionId: string }) => row.transactionId),
    }).toStrictEqual({ biggestExpense: { description: 'split-parent', amount: 60.01, category: 'Uncategorized' }, top: [ { category: 'Food', total: 40.01, count: 1 }, { category: 'Transport', total: 20, count: 1 } ], missing: [ 'staged', 'split-parent', 'pending', 'excluded' ] })
  })

  it('bug 4: ignores budget account scope in recap and health but not budget status', async () => {
    budget('food', '{"categoryIds":["food"],"accountIds":["mxn"]}')
    tx('included', 1000)
    tx('excluded-by-budget', 2000, today, 'food', 'archive')
    const health = await run('get-financial-health-score')
    expect({
      recap: (await monthly()).budgetComparisons[0].spending.total,
      health: health.mainConversion.budgetComparisons[0].spending.total,
      budget: (await budgetStatus()).budgets[0].spentAmount,
    }).toStrictEqual({ recap: 3000, health: 3000, budget: 10 })
  })

  it('bug 5: a literal uncategorized id overwrites the null-category spike baseline', async () => {
    state.db.exec("INSERT INTO categories (id, name, type) VALUES ('uncategorized', 'Literal id', 'expense')")
    tx('may-null', 300, '2026-05-20', null)
    tx('may-literal', 6000, '2026-05-20', 'uncategorized')
    tx('june-null', 2100, today, null)
    tx('june-literal', 3000, today, 'uncategorized')
    expect(anomalySpikes(await anomalies())).toStrictEqual([
      { title: 'Literal id spending spike', amount: 30, description: 'Current pace projects MX$50.00 this month, about 150% above the recent average.' },
      { title: 'Uncategorized spending spike', amount: 21, description: 'Current pace projects MX$35.00 this month, about 75% above the recent average.' },
    ])
  })

  it('pins the sanity Other name filter and inclusive threshold', async () => {
    state.db.exec(`
      INSERT INTO categories (id, name, type) VALUES
        ('c-uppercase', 'OTHER', 'expense'), ('d-padded', ' other ', 'expense');
    `)
    tx('just-below', 24999, today, 'a-other')
    tx('other-expenses', 25001, today, 'b-other')
    tx('upper-at-threshold-first', 12500, today, 'c-uppercase')
    tx('upper-at-threshold-second', 12500, today, 'c-uppercase')
    tx('padded-above', 25001, today, 'd-padded')
    tx('food-above', 25001, today, 'food')

    const result = await sanity()
    expect(result.success).toBe(true)
    expect(result.findings
      .filter((row: { type: string }) => row.type === 'high_other_expenses')
      .map((row: { categoryId: string; categoryName: string; amountCentavos: number }) =>
        [row.categoryId, row.categoryName, row.amountCentavos]
      )).toStrictEqual([
        ['b-other', 'Other Expenses', 25001],
        ['c-uppercase', 'OTHER', 25000],
      ])
  })
})

// Block B: independent core/converted allocation parity and native tool presentation.
type NativeAllocation = {
  currency: string
  categoryId: string | null
  transactionId: string
  centavos: number
}

function allocationTotals(allocations: NativeAllocation[]) {
  const grouped = new Map<string, { total: number; parents: Set<string> }>()
  for (const { currency, categoryId, transactionId, centavos } of allocations) {
    const key = JSON.stringify([currency, categoryId])
    const group = grouped.get(key) ?? { total: 0, parents: new Set<string>() }
    group.total += centavos
    group.parents.add(transactionId)
    grouped.set(key, group)
  }
  return Object.fromEntries(
    [...grouped].map(([key, { total, parents }]) => [key, [total, parents.size]])
  )
}

describe('B: category spending read parity', () => {
  beforeEach(seedCategoryLedger)

  it.each([
    ['2025-07-01', juneEnd],
    ['2026-03-01', '2026-05-31'],
    ['2026-05-01', '2026-05-31'],
    [juneStart, juneEnd],
    [juneStart, today],
    ['2026-06-12', today],
  ])('agrees with independent allocations from %s through %s', (start, end) => {
    const native = readNativeCategorySpend(start, end)
    const scoped = core(start, end)
    const converted = readConvertedCashFlow(start, end)
    if (!converted.success) throw new Error(converted.message)
    const totals = Object.fromEntries(
      native.map(({ currency, category_id, total, count }) => [
        JSON.stringify([currency, category_id]),
        [total, count],
      ])
    )
    expect(totals).toStrictEqual(allocationTotals(scoped.allocations.flatMap((row) => {
      const centavos = row.nativeAmounts.expenseCentavos
      return centavos ? [{
        currency: row.currency,
        categoryId: row.categoryId,
        transactionId: row.transactionId,
        centavos,
      }] : []
    })))
    expect(totals).toStrictEqual(allocationTotals(converted.allocations
      .filter((row) => row.type === 'expense')
      .map((row) => ({ ...row, centavos: row.nativeAmountCentavos }))))
    expect(new Map(converted.categories.map((row) => [row.categoryId, row.knownExpenseCentavos])))
      .toStrictEqual(new Map(scoped.groups.map((row) => [row.key, row.known.expenseCentavos])))
  })

  it('preserves parent-first FX rounding and the stable-ID remainder cent', () => {
    const converted = readConvertedCashFlow(juneStart, today)
    if (!converted.success) throw new Error(converted.message)
    const apportioned = [['sp-a', 611], ['sp-b', 610], ['sp-c', 629]]
    expect(converted.allocations
      .filter((row) => row.transactionId === 'usd-split')
      .map((row) => [row.allocationId, row.amountCentavos])).toStrictEqual(apportioned)
    expect(core(juneStart, today).allocations
      .filter((row) => row.transactionId === 'usd-split')
      .map((row) => [row.allocationId, row.amounts.expenseCentavos])).toStrictEqual(apportioned)
  })

  it.each([
    [3, '2026-04-01'],
    [12, '2025-07-01'],
  ] as const)('matches the top three trends categories for %s months', async (months, start) => {
    const native = readNativeCategorySpend(start, juneEnd, 'month')
    const result = await run('analyze-spending-trends', { months })
    for (const { month, currency, topCategories } of result.months) {
      expect(topCategories).toStrictEqual(native
        .filter((row) => row.month === month && row.currency === currency)
        .slice(0, 3)
        .map((row) => ({
          category: row.category_name,
          categoryKey: row.category_id ?? '__uncategorized__',
          amount: row.total / 100,
        })))
    }
  })

  it.each([
    [{ type: 'monthly' }, juneStart, juneEnd, 5],
    [{ type: 'monthly', period: '2026-05-20' }, '2026-05-01', '2026-05-31', 5],
    [{ type: 'weekly' }, '2026-06-12', today, 3],
  ] as const)('matches recap categories and parent counts for %o', async (input, start, end, limit) => {
    const native = readNativeCategorySpend(start, end)
    const recap = await run('get-spending-recap', input)
    for (const { currency, topCategories } of recap.totalsByCurrency) {
      expect(topCategories).toStrictEqual(native.filter((row) => row.currency === currency)
        .slice(0, limit)
        .map((row) => ({ category: row.category_name, total: row.total / 100, count: row.count })))
    }
  })

  it('matches native spike amounts through today without combining currencies', async () => {
    const native = readNativeCategorySpend(juneStart, today)
    const spikes = anomalySpikes(await anomalies())
    // The full output pins severity, currency formatting and baseline-derived percentages.
    const spikingGroups = [['MXN', 'food'], ['MXN', 'transport'], ['USD', 'food']]
    expect(spikes.map(({ title, amount }) => [title, amount])).toStrictEqual(
      spikingGroups.map(([currency, categoryId]) => {
        const row = native.find((spend) => spend.currency === currency && spend.category_id === categoryId)!
        return [`${row.category_name} spending spike`, row.total / 100]
      })
    )
  })

  it.each([today, juneEnd])('matches sanity and scoped native categories through %s', async (asOf) => {
    const native = readNativeCategorySpend(juneStart, asOf)
    const sanityCheck = await sanity(asOf)
    expect(Object.fromEntries(sanityCheck.findings
      .filter((row: { type: string }) => row.type === 'high_other_expenses')
      .map((row: { currency: string; categoryId: string; amountCentavos: number }) => [
        JSON.stringify([row.currency, row.categoryId]), row.amountCentavos,
      ]))).toStrictEqual(Object.fromEntries(native
      .filter((row) => ['Other', 'Other Expenses'].includes(row.category_name) && row.total >= 25000)
      .map((row) => [JSON.stringify([row.currency, row.category_id]), row.total])))
    const scoped = await run('get-spending-summary', { asOf })
    expect(Object.fromEntries(scoped.byCategory.map((row: {
      currency: string; categoryId: string | null; amount: number; transactionCount: number
    }) => [JSON.stringify([row.currency, row.categoryId]), [row.amount, row.transactionCount]])))
      .toStrictEqual(Object.fromEntries(native.map((row) => [
        JSON.stringify([row.currency, row.category_id]), [row.total / 100, row.count],
      ])))
  })

  it('matches the Food budget native contributions and its converted recap spending', async () => {
    const status = (await budgetStatus()).budgets[0]
    const food = readNativeCategorySpend(juneStart, today).filter((row) => row.category_id === 'food')
    expect(status.spending.nativeTotals.map((row: { currency: string; known: { expenseCentavos: number } }) =>
      [row.currency, row.known.expenseCentavos])).toStrictEqual(food.map((row) => [row.currency, row.total]))
    const recap = await monthly()
    expect(recap.budgetComparisons[0].spending.total).toBe(
      core().groups.find((row) => row.key === 'food')!.known.expenseCentavos
    )
  })
})

// Block D: a payment linked to a card statement is neither spending nor income in any
// all-accounts figure, and a dangling category is its own complete "Deleted category" line.
function cards() {
  state.db.exec(`
    INSERT INTO accounts (id, name, type, currency) VALUES
      ('card', 'Card', 'credit_card', 'MXN'), ('usd-card', 'Dollar card', 'credit_card', 'USD');
    INSERT INTO credit_card_statements (id, account_id, statement_end_date, due_date, statement_balance, currency) VALUES
      ('statement', 'card', '2026-06-10', '2026-06-25', 30000, 'MXN'),
      ('usd-statement', 'usd-card', '2026-06-10', '2026-06-25', 30000, 'USD');
  `)
}

function link(id: string, statement: string, transaction: string, amount: number, voided = false) {
  state.db.prepare(`
    INSERT INTO card_statement_payment_links
      (id, statement_id, transaction_id, original_statement_id, original_transaction_id, amount, mode, voided_at)
    VALUES (?, ?, ?, ?, ?, ?, 'apply_to_unpaid', ?)
  `).run(id, statement, transaction, statement, transaction, amount, voided ? '2026-06-17T00:00:00.000Z' : null)
}

// The F1 ledger without its link: MX$5 of Other in May, MX$10 plus a MX$300 card payment in June.
function cardPaymentLedger() {
  budget('a-other')
  tx('may-other', 500, '2026-05-20', 'a-other')
  tx('other', 1000, today, 'a-other')
  tx('card-payment', 30000, today, 'a-other')
  cards()
}

async function spendingFigures() {
  const recap = await monthly()
  const status = (await budgetStatus()).budgets[0]
  const scoped = await summary()
  return {
    trends: (await trends()).months.at(-1).topCategories,
    recap: recap.totalsByCurrency[0].topCategories,
    recapBudget: recap.budgetComparisons[0].spending.total,
    spikes: anomalySpikes(await anomalies()),
    sanity: otherFindings(await sanity()),
    summary: scoped.byCategory,
    summaryComplete: scoped.complete,
    issues: scoped.issues.map((issue: { code: string; id: string }) => [issue.code, issue.id]),
    repayments: scoped.repayments,
    budget: [status.spentAmount, status.knownSpentAmount, status.complete],
  }
}

const excludedPaymentFigures = {
  trends: [ { category: 'Other', categoryKey: 'a-other', amount: 10 } ],
  recap: [ { category: 'Other', total: 10, count: 1 } ], recapBudget: 1000,
  spikes: [ { title: 'Other spending spike', amount: 10, description: 'Current pace projects MX$16.67 this month, about 900% above the recent average.' } ],
  sanity: [],
  summary: [ { currency: 'MXN', categoryId: 'a-other', category: 'Other', categoryKey: 'a-other', amount: 10, transactionCount: 1, percentage: 100 } ],
}

// Every row of the linked-payment truth table, on top of the shared category ledger.
function seedLinkShapes() {
  seedCategoryLedger()
  cards()
  state.db.exec(`
    INSERT INTO credit_card_statements (id, account_id, statement_end_date, due_date, statement_balance, currency)
      VALUES ('big-statement', 'card', '2026-05-10', '2026-05-25', 1000000, 'MXN');
  `)
  tx('card-credit', 5000, '2026-06-05', null, 'card', 'income')
  link('full', 'big-statement', 'other', 26000)
  link('sum-a', 'big-statement', 'Coffee', 6000)
  link('sum-b', 'big-statement', 'Coffee', 6001)
  link('partial', 'big-statement', 'june-first', 1000)
  link('over', 'big-statement', 'other-expenses', 40000)
  link('voided', 'big-statement', 'food-today', 7001, true)
  link('usd-card', 'usd-statement', 'june-last', 2500)
  link('card-income', 'big-statement', 'card-credit', 5000)
  for (const id of ['pending', 'staged', 'excluded', 'archived', 'transfer']) link(`inactive-${id}`, 'big-statement', id, 1000)
  state.db.pragma('foreign_keys = OFF')
  try {
    link('ghost', 'missing-statement', 'coffee', 12001)
  } finally {
    state.db.pragma('foreign_keys = ON')
  }
}

describe('D: linked card payments and deleted categories', () => {
  it('F8: excludes a partly linked payment natively but leaves the summary and budget incomplete', async () => {
    cardPaymentLedger()
    link('link', 'statement', 'card-payment', 10000)
    expect(await spendingFigures()).toStrictEqual({
      ...excludedPaymentFigures,
      summaryComplete: false,
      issues: [ [ 'ambiguous_repayment', 'card-payment' ] ],
      repayments: [ { transactionId: 'card-payment', linkIds: [ 'link' ], status: 'ambiguous' } ],
      budget: [ null, 10, false ],
    })
  })

  it('counts a payment whose only link is voided everywhere', async () => {
    cardPaymentLedger()
    link('link', 'statement', 'card-payment', 30000, true)
    expect(await spendingFigures()).toStrictEqual({
      trends: [ { category: 'Other', categoryKey: 'a-other', amount: 310 } ],
      recap: [ { category: 'Other', total: 310, count: 2 } ], recapBudget: 31000,
      spikes: [ { title: 'Other spending spike', amount: 310, description: 'Current pace projects MX$516.67 this month, about 30900% above the recent average.' } ],
      sanity: [ [ 'a-other', 31000 ] ],
      summary: [ { currency: 'MXN', categoryId: 'a-other', category: 'Other', categoryKey: 'a-other', amount: 310, transactionCount: 2, percentage: 100 } ],
      summaryComplete: true, issues: [], repayments: [], budget: [ 310, 310, true ],
    })
  })

  it('excludes a payment whose two links add up to its full amount', async () => {
    cardPaymentLedger()
    link('link-a', 'statement', 'card-payment', 20000)
    link('link-b', 'statement', 'card-payment', 10000)
    expect(await spendingFigures()).toStrictEqual({
      ...excludedPaymentFigures,
      summaryComplete: true, issues: [],
      repayments: [ { transactionId: 'card-payment', linkIds: [ 'link-a', 'link-b' ], status: 'excluded_full_parent' } ],
      budget: [ 10, 10, true ],
    })
  })

  it('excludes a split payment whose purchase part lowers the linkable amount and flags it ambiguous', async () => {
    cardPaymentLedger()
    split('repayment-part', 'card-payment', 'a-other', 20000)
    split('purchase-part', 'card-payment', 'food', 10000)
    state.db.exec(`
      INSERT INTO transaction_consumption_classifications (id, transaction_id, split_id, role)
        VALUES ('purchase-role', 'card-payment', 'purchase-part', 'purchase');
    `)
    link('link', 'statement', 'card-payment', 20000)
    expect(await spendingFigures()).toStrictEqual({
      ...excludedPaymentFigures,
      summaryComplete: false,
      issues: [ [ 'ambiguous_repayment', 'card-payment' ] ],
      repayments: [ { transactionId: 'card-payment', linkIds: [ 'link' ], status: 'ambiguous' } ],
      budget: [ null, 10, false ],
    })
  })

  it('excludes a payment linked to another-currency card statement and flags it ambiguous', async () => {
    cardPaymentLedger()
    link('link', 'usd-statement', 'card-payment', 30000)
    expect(await spendingFigures()).toStrictEqual({
      ...excludedPaymentFigures,
      summaryComplete: false,
      issues: [ [ 'ambiguous_repayment', 'card-payment' ] ],
      repayments: [ { transactionId: 'card-payment', linkIds: [ 'link' ], status: 'ambiguous' } ],
      budget: [ null, 10, false ],
    })
  })

  it('leaves linked income on the card out of trends and summary income', async () => {
    cards()
    tx('salary', 5000, today, null, 'mxn', 'income')
    tx('card-credit', 20000, today, null, 'card', 'income')
    link('link', 'statement', 'card-credit', 20000)
    const june = (await trends()).months.at(-1)
    const scoped = await summary()
    expect({
      trends: [june.totalIncome, june.net],
      summary: scoped.totalIncome,
      repayments: scoped.repayments,
    }).toStrictEqual({
      trends: [ 50, 50 ],
      summary: 50,
      repayments: [ { transactionId: 'card-credit', linkIds: [ 'link' ], status: 'excluded_full_parent' } ],
    })
  })

  it('pins every changed all-accounts figure and leaves account balances untouched', async () => {
    cardPaymentLedger()
    link('link', 'statement', 'card-payment', 30000)
    state.db.exec(`
      DELETE FROM accounts WHERE id IN ('usd', 'archive', 'usd-card');
      UPDATE accounts SET balance = 100000 WHERE id = 'mxn';
      UPDATE accounts SET balance = -30000 WHERE id = 'card';
    `)
    const june = (await trends()).months.at(-1)
    const recap = await monthly()
    const balance = await run('get-balance-overview')
    const health = await run('get-financial-health-score')
    const forecast = await run('get-forecasted-cash-flow')
    expect({
      trends: [june.totalExpenses, june.totalIncome, june.net],
      recapTotals: recap.totalsByCurrency.map(({ totalExpenses, totalIncome, savings }: Record<string, number>) => [totalExpenses, totalIncome, savings]),
      recapSummary: recap.recap.summary,
      recapMain: recap.mainConversion.current.expenseCentavos,
      balanceTotals: balance.totalsByCurrency,
      balanceMonthly: balance.monthlyChangeByCurrency,
      balanceMain: [balance.mainConversion.currentMonth.expenseCentavos, balance.mainConversion.previousMonth.expenseCentavos],
      healthMain: [health.mainConversion.current.expenseCentavos, health.mainConversion.history.expenseCentavos],
      forecastBalance: forecast.forecast.currentBalance,
      forecastBurn: forecast.forecast.dailyBurnRate,
      forecastRealized: forecast.mainConversion.realized.expenseCentavos,
    }).toStrictEqual({
      trends: [ 10, 0, -10 ],
      recapTotals: [ [ 10, 0, -10 ] ],
      recapSummary: 'Gross cash flow (gross_cashflow); not net consumption. In June 2026, you earned MX$0.00 and spent MX$10.00, deficit -MX$10.00 (0% savings rate). Top spending categories: Other (MX$10.00). Largest single expense was other at MX$10.00.',
      recapMain: 1000,
      balanceTotals: [ { currency: 'MXN', totalBalance: 700 } ],
      balanceMonthly: [ { currency: 'MXN', current: -10, previous: -5, trend: 'down' } ],
      balanceMain: [ 1000, 500 ],
      healthMain: [ 1000, 1500 ],
      forecastBalance: 1000,
      forecastBurn: 0.17,
      forecastRealized: 1500,
    })
  })

  it.each([
    [juneStart, juneEnd],
    ['2025-07-01', '2026-07-31'],
  ])('applies the same linked-payment rule in SQL and in the core from %s through %s', (start, end) => {
    seedLinkShapes()
    const ids = (sql: string) => (state.db.prepare(
      `SELECT t.id FROM transactions t WHERE ${sql} AND t.date >= ? AND t.date <= ? ORDER BY t.id`
    ).all(start, end) as { id: string }[]).map((row) => row.id)
    const scoped = core(start, end)
    expect(ids(REPORTED_CASH_FLOW_SQL)).toStrictEqual(
      [...new Set(scoped.allocations.map((row) => row.transactionId))].sort()
    )
    expect(ids(`${CASH_FLOW_SQL} AND ${LINKED_REPAYMENT_SQL}`)).toStrictEqual(
      scoped.repayments.map((row) => row.transactionId).sort()
    )
    expect(Object.fromEntries(scoped.repayments.map((row) => [row.transactionId, row.status]))).toStrictEqual({
      Coffee: 'excluded_full_parent',
      'card-credit': 'excluded_full_parent',
      coffee: 'ambiguous',
      'june-first': 'ambiguous',
      'june-last': 'ambiguous',
      other: 'excluded_full_parent',
      'other-expenses': 'ambiguous',
    })
  })

  it.each([
    ['2025-07-01', juneEnd],
    ['2026-03-01', '2026-05-31'],
    ['2026-05-01', '2026-05-31'],
    [juneStart, juneEnd],
    [juneStart, today],
    ['2026-06-12', today],
  ])('keeps native, core and converted allocations in parity with every link shape from %s through %s', (start, end) => {
    seedLinkShapes()
    const native = readNativeCategorySpend(start, end)
    const scoped = core(start, end)
    const converted = readConvertedCashFlow(start, end)
    if (!converted.success) throw new Error(converted.message)
    const totals = Object.fromEntries(
      native.map(({ currency, category_id, total, count }) => [JSON.stringify([currency, category_id]), [total, count]])
    )
    expect(totals).toStrictEqual(allocationTotals(scoped.allocations.flatMap((row) => {
      const centavos = row.nativeAmounts.expenseCentavos
      return centavos ? [{ currency: row.currency, categoryId: row.categoryId, transactionId: row.transactionId, centavos }] : []
    })))
    expect(totals).toStrictEqual(allocationTotals(converted.allocations
      .filter((row) => row.type === 'expense')
      .map((row) => ({ ...row, centavos: row.nativeAmountCentavos }))))
    expect(new Map(converted.categories.map((row) => [row.categoryId, row.knownExpenseCentavos])))
      .toStrictEqual(new Map(scoped.groups.map((row) => [row.key, row.known.expenseCentavos])))
  })

  it('keeps a real category named Deleted category apart from each deleted id', async () => {
    state.db.exec("INSERT INTO categories (id, name, type) VALUES ('named-deleted', 'Deleted category', 'expense')")
    tx('real', 4000, today, 'named-deleted')
    tx('dangling', 6000, today, null)
    tx('dangling-2', 2000, today, null)
    state.db.pragma('foreign_keys = OFF')
    try {
      state.db.exec(`
        UPDATE transactions SET category_id = 'legacy-id' WHERE id = 'dangling';
        UPDATE transactions SET category_id = 'legacy-2' WHERE id = 'dangling-2';
      `)
    } finally {
      state.db.pragma('foreign_keys = ON')
    }
    const scoped = await summary()
    const check = await sanity()
    const queried = await run('query-transactions')
    expect({
      trends: (await trends()).months.at(-1).topCategories,
      recap: (await monthly()).totalsByCurrency[0].topCategories,
      summary: scoped.byCategory.map((row: { categoryId: string; category: string; amount: number }) => [row.categoryId, row.category, row.amount]),
      complete: scoped.complete,
      missing: check.findings
        .filter((row: { type: string }) => row.type === 'missing_category')
        .map((row: { transactionId: string; message: string }) => [row.transactionId, row.message]),
      queried: queried.transactions.map((row: { id: string; category: string }) => [row.id, row.category]).sort(),
    }).toStrictEqual({
      trends: [
        { category: 'Deleted category', categoryKey: 'legacy-id', amount: 60 },
        { category: 'Deleted category', categoryKey: 'named-deleted', amount: 40 },
        { category: 'Deleted category', categoryKey: 'legacy-2', amount: 20 },
      ],
      recap: [
        { category: 'Deleted category', total: 60, count: 1 },
        { category: 'Deleted category', total: 40, count: 1 },
        { category: 'Deleted category', total: 20, count: 1 },
      ],
      summary: [ [ 'legacy-2', 'Deleted category', 20 ], [ 'legacy-id', 'Deleted category', 60 ], [ 'named-deleted', 'Deleted category', 40 ] ],
      complete: true,
      missing: [
        [ 'dangling-2', 'Expense transaction dangling-2 points to a deleted category.' ],
        [ 'dangling', 'Expense transaction dangling points to a deleted category.' ],
      ],
      queried: [ [ 'dangling', 'Deleted category' ], [ 'dangling-2', 'Deleted category' ], [ 'real', 'Deleted category' ] ],
    })
  })
})
