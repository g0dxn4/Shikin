// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { builtInTools } from './tools/index.js'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => {
    const result = state.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params)
    return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
  },
  transaction: <T>(fn: () => T) => state.db.transaction(fn).immediate(),
  close: vi.fn(),
  backupDatabase: vi.fn(),
  restoreDatabase: vi.fn(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

const now = '2026-05-15T12:00:00.000Z'
const postedOn = '2026-05-14'

beforeEach(() => {
  // These tools resolve civil dates in the host zone when no date or zone is supplied.
  vi.stubEnv('TZ', 'America/Mexico_City')
  vi.useFakeTimers()
  vi.setSystemTime(new Date(now))
  state.db = new Database(':memory:')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    DELETE FROM subcategories;
    DELETE FROM categories;
    UPDATE _migrations SET applied_at = '${now}';
    INSERT INTO settings (key,value,updated_at) VALUES ('main_currency','USD','${now}');
    INSERT INTO accounts (id,name,type,currency,balance,created_at,updated_at)
      VALUES ('bank','Fixture','checking','USD',-1250,'${now}','${now}');
    INSERT INTO categories (id,name,type,created_at) VALUES ('food','Food','expense','${now}');
    INSERT INTO transactions
      (id,account_id,category_id,type,amount,currency,description,date,status,tags,created_at,updated_at)
      VALUES ('a','bank','food','expense',1250,'USD','=1+1','${postedOn}','posted','["Work"]','${now}','${now}'),
             ('b','bank',NULL,'expense',250,'EUR','a|b\nc','${postedOn}','posted','[]','${now}','${now}'),
             ('c','bank','food','income',-1250,'USD','-12','${postedOn}','posted','[]','${now}','${now}');
    INSERT INTO audit_log (id,entity,entity_id,action,before_json,after_json,source,note,created_at)
      VALUES ('audit','transaction','a','update','{"description":"private"}','{"amount":1250}','fixture','note','${now}');
    UPDATE app_data_state SET database_id='partition-parent',data_revision=37,last_financial_write_at='${now}' WHERE id=1;
  `)
})

afterEach(() => {
  state.db.close()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function readTool(name: string, input: Record<string, unknown> = {}) {
  const tool = builtInTools.find((candidate) => candidate.name === name)!
  const totalChanges = state.db.prepare('SELECT total_changes()').pluck()
  const before = totalChanges.get()
  const schemaVersion = state.db.pragma('schema_version', { simple: true })
  try {
    return await tool.execute(tool.schema.parse(input))
  } finally {
    // Catch even same-count updates (or writes later rolled back), independently of returned data.
    expect(totalChanges.get(), `${name} must not change any ledger rows`).toBe(before)
    expect(
      state.db.pragma('schema_version', { simple: true }),
      `${name} must not change the schema`
    ).toBe(schemaVersion)
  }
}

describe('unscoped transaction cursor', () => {
  it('walks tied dates and creation times in descending ID order without losing or duplicating a row', async () => {
    const first = await readTool('query-transactions', { limit: 1 })
    expect(first).toMatchObject({
      success: true,
      count: 1,
      totalMatched: 3,
      dataRevision: 37,
      hasMore: true,
      message: 'Found 3 transactions; returned 1.',
      transactions: [
        {
          id: 'c',
          date: postedOn,
          createdAt: now,
          type: 'income',
          amount: -12.5,
          currency: 'USD',
          category: 'Food',
          account: 'Fixture',
          description: '-12',
          status: 'posted',
          splits: [],
        },
      ],
    })
    const second = await readTool('query-transactions', { limit: 1, cursor: first.nextCursor })
    expect(second).toMatchObject({
      success: true,
      count: 1,
      totalMatched: 3,
      dataRevision: 37,
      hasMore: true,
      transactions: [
        {
          id: 'b',
          date: postedOn,
          createdAt: now,
          type: 'expense',
          amount: 2.5,
          currency: 'EUR',
          category: 'Uncategorized',
          description: 'a|b\nc',
          status: 'posted',
          splits: [],
        },
      ],
    })
    expect(
      await readTool('query-transactions', { limit: 1, cursor: second.nextCursor })
    ).toMatchObject({
      success: true,
      count: 1,
      totalMatched: 3,
      dataRevision: 37,
      hasMore: false,
      nextCursor: null,
      transactions: [
        {
          id: 'a',
          amount: 12.5,
          currency: 'USD',
          description: '=1+1',
          tags: ['Work'],
          tagDetails: [{ key: 'work', label: 'Work' }],
        },
      ],
    })
  })

  it('rejects noncanonical tokens, foreign databases, different filters and stale revisions', async () => {
    const { nextCursor } = await readTool('query-transactions', { limit: 1 })
    const page = { limit: 1, cursor: nextCursor }
    const differentFilters = { ...page, type: 'income' }
    const filterMismatch = {
      success: false,
      reason: 'cursor_filter_mismatch',
      message: 'Cursor filters do not match this query.',
    }
    expect(await readTool('query-transactions', { ...page, cursor: `${nextCursor}=` })).toEqual({
      success: false,
      reason: 'invalid_cursor',
      message: 'Malformed or tampered transaction cursor.',
    })
    expect(await readTool('query-transactions', differentFilters)).toEqual(filterMismatch)

    state.db.exec('UPDATE app_data_state SET data_revision=38 WHERE id=1')
    // The filter failure is actionable even if the revision is also stale.
    expect(await readTool('query-transactions', differentFilters)).toEqual(filterMismatch)
    expect(await readTool('query-transactions', page)).toEqual({
      success: false,
      reason: 'cursor_stale',
      message: 'Transaction data changed after the previous page. Restart traversal.',
    })

    state.db.exec("UPDATE app_data_state SET database_id='other',data_revision=37 WHERE id=1")
    expect(await readTool('query-transactions', page)).toEqual({
      success: false,
      reason: 'cursor_database_mismatch',
      message: 'This cursor belongs to a different database.',
    })
  })
})

it('reports Work tag usage from stored transactions', async () => {
  expect(await readTool('list-tags')).toEqual({
    count: 1,
    message: 'Found 1 tag.',
    tags: [{ key: 'work', label: 'Work', count: 1, lastUsedDate: postedOn }],
  })
})

it('does not treat ordinary transactions as placeholders', async () => {
  expect(await readTool('list-placeholder-transactions')).toEqual({
    count: 0,
    placeholders: [],
    message: 'No placeholder transactions found.',
  })
})

const spendingInput = { start: '2026-05-01', end: '2026-05-31', currency: 'USD', detail: 'full' }
const spendingWindow = {
  start: '2026-05-01',
  end: '2026-05-15',
  period: 'custom',
  periodEnd: '2026-05-31',
  asOf: '2026-05-15',
  through: 'as_of',
  timeZone: 'America/Mexico_City',
}

it('reports gross native spending but cannot convert missing FX or count an invalid allocation', async () => {
  const result = await readTool('get-spending-summary', spendingInput)
  const missingFx = { code: 'fx', id: 'b', message: 'missing_direct_rate' }
  expect(result).toMatchObject({
    success: false,
    basis: 'gross_cashflow',
    complete: false,
    reason: 'fx',
    nativeTotalsComplete: false,
    mixedCurrency: true,
    currency: 'USD',
    classificationComplete: null,
    totalIncome: null,
    totalExpenses: null,
    netSavings: null,
    totals: { expenseCentavos: null, incomeCentavos: null },
    known: { expenseCentavos: 1250, incomeCentavos: 0 },
    totalsByCurrency: [
      { currency: 'EUR', totalExpenses: 2.5, totalIncome: 0, netSavings: -2.5 },
      { currency: 'USD', totalExpenses: 12.5, totalIncome: 0, netSavings: -12.5 },
    ],
    byCategoryCount: 2,
    byCategoryTruncated: false,
    byCategory: [
      {
        category: 'Uncategorized',
        categoryId: null,
        categoryKey: '__uncategorized__',
        currency: 'EUR',
        amount: 2.5,
        transactionCount: 1,
        percentage: 100,
      },
      {
        category: 'Food',
        categoryId: 'food',
        categoryKey: 'food',
        currency: 'USD',
        amount: 12.5,
        transactionCount: 1,
        percentage: 100,
      },
    ],
    issueCount: 2,
    issues: [missingFx, { code: 'invalid_allocation', id: 'c' }],
    contributorCount: 3,
    contributorPreview: [
      { transactionId: 'a', allocationIds: ['a'], nativeParentAmountCentavos: 1250, issues: [] },
      {
        transactionId: 'b',
        allocationIds: ['b'],
        nativeParentAmountCentavos: 250,
        issues: [missingFx],
      },
      {
        transactionId: 'c',
        allocationIds: [],
        nativeParentAmountCentavos: -1250,
        issues: [{ code: 'invalid_allocation', id: 'c' }],
      },
    ],
    contributorQuery: {
      basis: 'gross_cashflow',
      currency: 'USD',
      start: '2026-05-01',
      end: '2026-05-31',
      asOf: '2026-05-15',
      timeZone: 'America/Mexico_City',
      through: 'as_of',
    },
    window: spendingWindow,
    report: {
      transactionIds: ['a', 'b', 'c'],
      coverage: { required: false, complete: false, uncoveredAccountIds: ['bank'] },
      allocations: [
        {
          transactionId: 'a',
          categoryId: 'food',
          amountCentavos: 1250,
          nativeAmountCentavos: 1250,
        },
        { transactionId: 'b', categoryId: null, amountCentavos: null, nativeAmountCentavos: 250 },
      ],
      conversions: [
        {
          id: 'a',
          conversion: {
            complete: true,
            direction: 'USD->USD',
            amountCentavos: 1250,
            asOfDate: postedOn,
          },
        },
        {
          id: 'b',
          conversion: {
            complete: false,
            direction: 'EUR->USD',
            amountCentavos: null,
            asOfDate: postedOn,
            missingReason: 'missing_direct_rate',
          },
        },
      ],
      budgetUsage: {
        measure: 'expenseCentavos',
        complete: false,
        amountCentavos: null,
        knownAmountCentavos: 1250,
        issues: [missingFx],
      },
    },
  })
})

it('does not infer net consumption when independent account coverage and classifications are missing', async () => {
  const result = await readTool('get-spending-summary', {
    ...spendingInput,
    basis: 'net_consumption',
  })
  expect(result).toMatchObject({
    success: true,
    complete: false,
    basis: 'net_consumption',
    reason: 'coverage',
    classificationComplete: false,
    coverageComplete: false,
    nativeTotalsComplete: false,
    totalIncome: null,
    totalExpenses: null,
    netSavings: null,
    totals: [],
    totalsByCurrency: [],
    byCategory: [],
    uncoveredAccountIds: ['bank'],
    unresolvedClassificationIds: ['a', 'b', 'c'],
    unresolvedIds: ['a', 'b', 'c'],
    issueCount: 4,
    issues: [
      { code: 'coverage', id: 'bank' },
      { code: 'classification', id: 'a' },
      { code: 'classification', id: 'b' },
      { code: 'classification', id: 'c' },
    ],
    known: {
      consumptionCentavos: 0,
      earnedIncomeCentavos: 0,
      expenseCentavos: null,
      incomeCentavos: null,
    },
    contributorCount: 3,
    contributorPreview: [
      { transactionId: 'a', allocationIds: [], issues: [{ code: 'classification', id: 'a' }] },
      { transactionId: 'b', allocationIds: [], issues: [{ code: 'classification', id: 'b' }] },
      { transactionId: 'c', allocationIds: [], issues: [{ code: 'classification', id: 'c' }] },
    ],
    window: spendingWindow,
    mainConversion: {
      complete: false,
      reason: 'coverage',
      consumptionCentavos: null,
      knownConsumptionCentavos: 0,
    },
    report: {
      transactionIds: ['a', 'b', 'c'],
      allocations: [],
      conversions: [],
      nativeTotals: [],
      coverage: { required: true, complete: false, uncoveredAccountIds: ['bank'] },
      totals: { consumptionCentavos: null, earnedIncomeCentavos: null },
      budgetUsage: {
        measure: 'consumptionCentavos',
        complete: false,
        amountCentavos: null,
        knownAmountCentavos: 0,
      },
    },
  })
})

it('diagnoses drift, missing expense category and invalid reporting evidence without repairing the ledger', async () => {
  expect(await readTool('finance-sanity-check')).toMatchObject({
    success: false,
    complete: false,
    status: 'critical',
    redacted: false,
    asOf: '2026-05-15',
    daysAhead: 30,
    cutoffDate: '2026-06-14',
    summary: { critical: 1, warning: 3, info: 1, totalFindings: 5 },
    findings: [
      {
        type: 'low_balance',
        severity: 'warning',
        accountId: 'bank',
        currency: 'USD',
        balance: -12.5,
        balanceCentavos: -1250,
      },
      {
        type: 'balance_mismatch',
        severity: 'critical',
        accountId: 'bank',
        accountMode: 'transactional',
        currency: 'USD',
        storedBalance: -12.5,
        storedBalanceCentavos: -1250,
        computedBalance: -27.5,
        computedBalanceCentavos: -2750,
      },
      {
        type: 'missing_category',
        severity: 'warning',
        transactionId: 'b',
        accountId: 'bank',
        date: postedOn,
        description: 'a|b\nc',
        currency: 'EUR',
        amount: 2.5,
        amountCentavos: 250,
        message: 'Expense transaction b is missing a category.',
      },
      {
        type: 'incomplete_cashflow_reporting',
        severity: 'warning',
        basis: 'gross_cashflow',
        success: false,
        complete: false,
        reason: 'invalid_category_allocations',
        transactionIds: ['c'],
      },
      {
        type: 'recent_provenance_write',
        severity: 'info',
        auditId: 'audit',
        entity: 'transaction',
        entityId: 'a',
        action: 'update',
        createdAt: now,
        source: 'fixture',
        note: 'note',
      },
    ],
  })
  expect(state.db.prepare("SELECT balance FROM accounts WHERE id='bank'").pluck().get()).toBe(-1250)
})

function auditEntry(redacted: boolean) {
  return {
    action: 'update',
    after: { amount: 1250 },
    before: { description: redacted ? '[REDACTED]' : 'private' },
    createdAt: now,
    entity: 'transaction',
    entityId: 'a',
    id: 'audit',
    note: redacted ? '[REDACTED]' : 'note',
    source: redacted ? '[REDACTED]' : 'fixture',
  }
}

it('masks audit text for sharing and returns the original evidence on an unredacted read', async () => {
  expect(await readTool('audit-list', { redacted: true })).toEqual({
    success: true,
    redacted: true,
    count: 1,
    message: 'Found 1 audit entry(s).',
    filters: { action: null, entity: null, entityId: null, limit: 25, since: null },
    rows: [auditEntry(true)],
  })
  expect(await readTool('audit-show', { id: 'audit', redacted: false })).toEqual({
    success: true,
    redacted: false,
    entry: auditEntry(false),
    message: 'Found audit entry audit.',
  })
})

it('returns available but empty planning sections and ordered setup warnings in shareable context', async () => {
  const result = await readTool('automation-context', { redacted: true, detail: 'full' })
  expect(result).toMatchObject({
    success: true,
    detail: 'full',
    redacted: true,
    generatedAt: now,
    setup: {
      setupComplete: true,
      message: 'Required CLI setup is complete.',
      checks: [
        { key: 'accounts', required: true, ok: true, count: 1 },
        { key: 'categories', required: true, ok: true, count: 1 },
        { key: 'main_currency', required: true, ok: true, count: 1 },
        { key: 'account_aliases', required: false, ok: false },
        { key: 'finance_profile', required: false, ok: false },
        { key: 'transactions', required: false, ok: true, count: 3 },
        { key: 'budgets', ok: false, details: { available: true } },
        { key: 'recurring_rules', ok: false, details: { available: true } },
        { key: 'subscriptions', ok: false, details: { available: true } },
        { key: 'goals', ok: true, details: { available: true } },
        { key: 'debt_support', ok: true, details: { available: true } },
        { key: 'investment_support', ok: true, details: { available: true } },
        { key: 'credit_card_billing_dates', ok: true },
        { key: 'balance_snapshots', ok: false },
        { key: 'recent_backup', ok: false },
        { key: 'automation_context_readiness', ok: false },
      ],
    },
    gaps: [],
    message: 'Automation context generated with 8 warning(s).',
    accounts: {
      count: 1,
      aliasesRedacted: true,
      rows: [
        {
          id: 'bank',
          name: '[REDACTED]',
          type: 'checking',
          currency: 'USD',
          balance: -12.5,
          balanceCentavos: -1250,
        },
      ],
    },
    financeProfile: { present: false, keys: [], profile: {} },
    budgets: { available: true, count: 0, active: [] },
    subscriptions: { available: true, count: 0, active: [] },
    creditCards: {
      available: true,
      cards: [],
      statements: [],
      dues: [],
      summary: { dueComplete: true },
    },
    recurring: {
      available: true,
      success: true,
      expected: [],
      scheduleBasis: 'current_next_date',
      period: { startDate: '2026-05-15', asOfDate: '2026-05-15', endDate: '2026-06-14' },
    },
    support: {
      goals: { available: true, count: 0, goals: [] },
      debt: { available: true, count: 0, debts: [] },
      investments: { available: true, count: 0, holdings: [], stockPricesAvailable: true },
    },
    supportSummary: {
      availableTools: [
        'create-goal',
        'update-goal',
        'get-goal-status',
        'get-debt-payoff-plan',
        'list-investments',
        'manage-investment',
        'generate-portfolio-review',
      ],
    },
    recentAuditEntries: { count: 1, redacted: true, rows: [auditEntry(true)] },
  })
  expect(result.warnings).toMatchObject([
    { key: 'account_aliases', severity: 'warning', section: 'setup' },
    { key: 'finance_profile', severity: 'warning', section: 'setup' },
    { key: 'budgets', severity: 'warning', section: 'setup' },
    { key: 'recurring_rules', severity: 'warning', section: 'setup' },
    { key: 'subscriptions', severity: 'warning', section: 'setup' },
    { key: 'balance_snapshots', severity: 'warning', section: 'setup' },
    { key: 'recent_backup', severity: 'warning', section: 'setup' },
    { key: 'automation_context_readiness', severity: 'warning', section: 'setup' },
  ])
  expect(result.setup.warnings).toEqual(result.warnings)
  expect(JSON.stringify(result)).not.toMatch(/Fixture|"private"|"fixture"/)
})

// Public export column and section order. Keep the literals independent of the tool's schema.
const exportHeaders = {
  _migrations: 'id,name,applied_at',
  accounts:
    'id,name,type,currency,balance,icon,color,is_archived,is_primary,credit_limit,statement_closing_day,payment_due_day,account_mode,valuation_mode,created_at,updated_at',
  categories: 'id,name,icon,color,type,sort_order,created_at',
  subcategories: 'id,category_id,name,icon,sort_order,created_at',
  transactions:
    'id,account_id,category_id,subcategory_id,type,amount,currency,description,notes,date,tags,is_recurring,transfer_to_account_id,status,source,note,recurring_rule_id,is_placeholder,placeholder_status,resolved_at,resolved_by_transaction_id,placeholder_reason,placeholder_parent_transaction_id,ledger_treatment,reporting_treatment,transaction_kind,staging_batch_id,finalization_id,import_source,import_external_id,import_fingerprint,import_content_fingerprint,reconciliation_id,matched_transaction_id,is_archived,created_at,updated_at',
  account_reconciliations:
    'id,account_id,reconciliation_date,actual_balance,stored_balance_before,ledger_balance_before,ledger_balance_after,adjustment_amount,adjustment_transaction_id,staging_batch_id,selection_mode,statement_start_date,statement_end_date,source,note,created_at',
  receivables:
    'id,payer,amount,received_amount,currency,due_date,project_reference,invoice_reference,status,account_id,matched_transaction_id,notes,source,note,created_at,updated_at',
  subscriptions:
    'id,account_id,category_id,name,amount,currency,billing_cycle,next_billing_date,icon,color,url,notes,is_active,created_at,updated_at',
  budgets:
    'id,currency,category_id,scope_json,basis,name,amount,period,is_active,created_at,updated_at',
  budget_revisions:
    'id,budget_id,superseded_on,amount,currency,period,basis,scope_json,category_id,origin,recorded_at,overridden_at,override_audit_id',
  budget_periods: 'id,budget_id,start_date,end_date,spent,created_at',
  investments:
    'id,account_id,symbol,name,type,shares,avg_cost_basis,quantity_decimal,avg_cost_basis_decimal,cost_basis_known,instrument_key,currency,notes,created_at,updated_at',
  stock_prices: 'id,symbol,price,currency,date,created_at,quote_currency',
  exchange_rates: 'id,from_currency,to_currency,rate,date,created_at',
  settings: 'key,value,updated_at',
  extension_data: 'id,extension_id,key,value,created_at,updated_at',
  category_rules:
    'id,pattern,category_id,subcategory_id,confidence,hit_count,created_at,updated_at',
  recurring_rules:
    'id,description,amount,type,frequency,next_date,end_date,account_id,to_account_id,category_id,subcategory_id,tags,notes,active,currency,created_at,updated_at,anchor_kind,anchor_day',
  goals:
    'id,currency,name,target_amount,current_amount,deadline,account_id,icon,color,notes,created_at,updated_at',
  recaps:
    'id,type,period_start,period_end,title,summary,highlights_json,basis,currency_scope,generated_at',
  transaction_splits: 'id,transaction_id,category_id,subcategory_id,amount,notes,created_at',
  net_worth_snapshots:
    'id,date,total_assets,total_liabilities,net_worth,total_investments,breakdown_json,created_at,currency',
  account_balance_history: 'id,account_id,date,balance,created_at',
  audit_log: 'id,entity,entity_id,action,before_json,after_json,source,note,created_at',
  cashflow_buckets:
    'id,name,description,target_amount,balance,currency,sort_order,is_active,created_at,updated_at',
  cashflow_bucket_allocations:
    'id,bucket_id,transaction_id,amount,currency,allocation_date,reverses_allocation_id,replaces_allocation_id,source,note,created_at',
  category_suggestions:
    'id,transaction_id,description,suggested_category_id,suggested_subcategory_id,confidence,status,source,note,created_at,reviewed_at',
  credit_card_statements:
    'id,account_id,statement_start_date,statement_end_date,due_date,statement_balance,minimum_payment,paid_amount,unattributed_paid_amount,currency,status,source,note,created_at,updated_at',
  instrument_prices:
    'id,instrument_key,asset_type,provider,instrument_id,exchange,quote_currency,unit_price_decimal,quote_date,created_at',
  classification_types: 'id,current_revision_id,archived,created_at,updated_at',
  classification_type_revisions: 'id,type_id,version,name,financial_treatment,created_at',
  transaction_consumption_classifications:
    'id,transaction_id,split_id,role,referenced_purchase_id,type_revision_id,created_at,updated_at',
  source_coverage:
    'id,account_id,source_namespace,period_start,period_end,status,zero_rows,document_ref,source,note,created_at,updated_at',
  reconciliation_corrections:
    'id,original_reconciliation_id,original_bridge_id,successor_reconciliation_id,successor_bridge_id,replacement_transaction_ids_json,source,note,created_at',
  transfer_match_provenance:
    'id,source_transaction_id,mirror_transaction_id,source_before_json,mirror_before_json,matched_at,unmatched_at',
  duplicate_review_decisions:
    'id,account_id,existing_transaction_id,candidate_identity_key,candidate_content_fingerprint,existing_evidence_fingerprint,decision,source,note,created_at',
  card_statement_payment_links:
    'id,original_statement_id,original_transaction_id,statement_id,transaction_id,amount,mode,source,note,created_at,voided_at',
  manual_exchange_rates:
    'id,from_currency,to_currency,rate_decimal,effective_from,supersedes_rate_id,source_note,created_at',
  transaction_fx_evidence:
    'id,transaction_id,original_transaction_id,original_account_id,transaction_type,status,ledger_treatment,input_amount_centavos,input_currency,account_amount_centavos,account_currency,account_balance_delta_centavos,transaction_date,rate_id,rate_decimal,created_at',
  app_data_state: 'id,database_id,data_revision,last_financial_write_at',
}

const exportTables = Object.entries(exportHeaders)
const migrationRows = () =>
  state.db
    .prepare<
      [],
      { id: number; name: string; applied_at: string }
    >('SELECT id,name,applied_at FROM _migrations ORDER BY id')
    .all()

const populatedCounts: Record<string, number> = {
  accounts: 1,
  categories: 1,
  transactions: 3,
  settings: 1,
  audit_log: 1,
  app_data_state: 1,
}

function expectedManifest(skippedTable?: string) {
  const migrations = migrationRows().length
  return exportTables.map(([name, header]) => ({
    name,
    columns: header.split(','),
    rowCount: name === '_migrations' ? migrations : (populatedCounts[name] ?? 0),
    skipped: name === skippedTable,
  }))
}

const storedAudit = {
  id: 'audit',
  entity: 'transaction',
  entity_id: 'a',
  action: 'update',
  created_at: now,
  before_json: '{"description":"private"}',
  after_json: '{"amount":1250}',
  source: 'fixture',
  note: 'note',
}

function exportedTransactionCells(format: 'csv' | 'markdown', redacted: boolean) {
  // These are already encoded cells, not raw values sent through a second exporter.
  const descriptions = redacted
    ? ['[REDACTED]', '[REDACTED]', '[REDACTED]']
    : format === 'csv'
      ? ['\t=1+1', '"a|b\nc"', '\t-12']
      : ['=1+1', 'a\\|b<br>c', '-12']
  const tags = redacted
    ? ['[REDACTED]', '[REDACTED]', '[REDACTED]']
    : [format === 'csv' ? '"[""Work""]"' : '["Work"]', '[]', '[]']
  return [
    ['a', 'bank', 'food', '', 'expense', 1250, 'USD', descriptions[0], '', postedOn, tags[0]],
    ['b', 'bank', '', '', 'expense', 250, 'EUR', descriptions[1], '', postedOn, tags[1]],
    ['c', 'bank', 'food', '', 'income', -1250, 'USD', descriptions[2], '', postedOn, tags[2]],
  ].map((prefix) => [
    ...prefix,
    0,
    '',
    'posted',
    '',
    '',
    '',
    0,
    '',
    '',
    '',
    '',
    '',
    'normal',
    'normal',
    'standard',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    0,
    now,
    now,
  ])
}

function exportedCells(
  format: 'csv' | 'markdown',
  redacted: boolean
): Record<string, Array<Array<string | number>>> {
  const audit = redacted
    ? ['[REDACTED]', '[REDACTED]', '[REDACTED]', '[REDACTED]']
    : [
        ...(format === 'csv'
          ? ['"{""description"":""private""}"', '"{""amount"":1250}"']
          : [storedAudit.before_json, storedAudit.after_json]),
        'fixture',
        'note',
      ]
  return {
    _migrations: migrationRows().map(({ id, name, applied_at }) => [id, name, applied_at]),
    accounts: [
      [
        'bank',
        'Fixture',
        'checking',
        'USD',
        -1250,
        '',
        '',
        0,
        0,
        '',
        '',
        '',
        'transactional',
        'unresolved',
        now,
        now,
      ],
    ],
    categories: [['food', 'Food', '', '', 'expense', 0, now]],
    transactions: exportedTransactionCells(format, redacted),
    settings: [['main_currency', redacted ? '[REDACTED]' : 'USD', now]],
    audit_log: [['audit', 'transaction', 'a', 'update', ...audit, now]],
    app_data_state: [[1, 'partition-parent', 37, now]],
  }
}

describe('ledger export', () => {
  it.each([false, true])(
    'preserves ordered centavo evidence and JSON redaction (redacted=%s)',
    async (redacted) => {
      const result = await readTool('export-data', { format: 'json', redacted })
      expect(result).toMatchObject({
        success: true,
        format: 'json',
        redacted,
        skippedTables: [],
        message: 'Exported 40 table(s) as JSON.',
      })
      const manifest = expectedManifest()
      expect(result.tables).toEqual(manifest)
      expect(Object.keys(result.data)).toEqual(exportTables.map(([name]) => name))
      for (const { name, rowCount, columns } of manifest) {
        expect(result.data[name], name).toHaveLength(rowCount)
        for (const row of result.data[name]) {
          expect(Object.keys(row).sort(), name).toEqual([...columns].sort())
        }
      }
      expect(result.data._migrations).toEqual(migrationRows())
      expect(result.data._migrations).toContainEqual({
        id: 25,
        name: '025_budget_history',
        applied_at: now,
      })
      expect(result.data.accounts).toMatchObject([
        { id: 'bank', name: 'Fixture', type: 'checking', currency: 'USD', balance: -1250 },
      ])
      expect(result.data.categories).toEqual([
        {
          id: 'food',
          name: 'Food',
          type: 'expense',
          sort_order: 0,
          icon: null,
          color: null,
          created_at: now,
        },
      ])
      expect(result.data.app_data_state).toEqual([
        { id: 1, database_id: 'partition-parent', data_revision: 37, last_financial_write_at: now },
      ])
      expect(result.data.settings).toEqual([
        { key: 'main_currency', value: redacted ? '[REDACTED]' : 'USD', updated_at: now },
      ])
      expect(result.data.audit_log).toEqual([
        redacted
          ? {
              ...storedAudit,
              before_json: '[REDACTED]',
              after_json: '[REDACTED]',
              source: '[REDACTED]',
              note: '[REDACTED]',
            }
          : storedAudit,
      ])
      expect(result.data.transactions).toMatchObject([
        {
          id: 'a',
          account_id: 'bank',
          category_id: 'food',
          type: 'expense',
          amount: 1250,
          currency: 'USD',
          date: postedOn,
          description: redacted ? '[REDACTED]' : '=1+1',
          tags: redacted ? '[REDACTED]' : '["Work"]',
          notes: null,
        },
        {
          id: 'b',
          account_id: 'bank',
          category_id: null,
          type: 'expense',
          amount: 250,
          currency: 'EUR',
          date: postedOn,
          description: redacted ? '[REDACTED]' : 'a|b\nc',
          tags: redacted ? '[REDACTED]' : '[]',
          notes: null,
        },
        {
          id: 'c',
          account_id: 'bank',
          category_id: 'food',
          type: 'income',
          amount: -1250,
          currency: 'USD',
          date: postedOn,
          description: redacted ? '[REDACTED]' : '-12',
          tags: redacted ? '[REDACTED]' : '[]',
          notes: null,
        },
      ])
    }
  )

  it.each([false, true])(
    'writes exact CSV bytes, including formula-safe strings and signed numbers (redacted=%s)',
    async (redacted) => {
      const result = await readTool('export-data', { format: 'csv', redacted })
      expect(result).toMatchObject({
        success: true,
        format: 'csv',
        redacted,
        skippedTables: [],
        message: 'Exported 40 table(s) as CSV strings.',
      })
      expect(result.tables).toEqual(expectedManifest())
      expect(Object.keys(result.files)).toEqual(exportTables.map(([name]) => name))
      const rows = exportedCells('csv', redacted)
      for (const [name, header] of exportTables) {
        expect(result.files[name], `${name}.csv`).toBe(
          [header, ...(rows[name] ?? []).map((row) => row.join(','))].join('\n')
        )
      }
    }
  )

  it.each([false, true])(
    'writes exact Markdown sections with escaped pipes and line breaks (redacted=%s)',
    async (redacted) => {
      const result = await readTool('export-data', { format: 'markdown', redacted })
      expect(result).toMatchObject({
        success: true,
        format: 'markdown',
        redacted,
        skippedTables: [],
        message: 'Exported 40 table(s) as Markdown.',
      })
      expect(result.tables).toEqual(expectedManifest())
      const [title, ...sections] = (result.content as string).split('\n\n## ')
      expect(title).toBe('# Shikin Data Export\n\n')
      expect(sections).toHaveLength(exportTables.length)
      const rows = exportedCells('markdown', redacted)
      const line = (cells: Array<string | number>) => `| ${cells.join(' | ')} |`
      exportTables.forEach(([name, header], i) => {
        const columns = header.split(',')
        expect(sections[i], name).toBe(
          [
            name,
            '',
            line(columns),
            line(columns.map(() => '---')),
            ...(rows[name] ?? []).map(line),
          ].join('\n')
        )
      })
    }
  )

  it('keeps exporting when the subscriptions table is missing, but marks that table skipped', async () => {
    state.db.exec('DROP TABLE subscriptions')
    const result = await readTool('export-data')
    expect(result).toMatchObject({
      success: true,
      format: 'json',
      redacted: false,
      message: 'Exported 40 table(s) as JSON; skipped 1 optional table(s).',
      skippedTables: [
        {
          name: 'subscriptions',
          reason: 'missing_optional_table_or_column',
          message: 'no such table: subscriptions',
        },
      ],
      data: {
        subscriptions: [],
        accounts: [{ id: 'bank', balance: -1250 }],
        transactions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      },
    })
    expect(result.tables).toEqual(expectedManifest('subscriptions'))
  })

  it('fails export for a missing required accounts column instead of returning partial data', async () => {
    state.db.exec(
      'DROP TABLE subscriptions; ALTER TABLE accounts RENAME COLUMN balance TO missing_balance'
    )
    await expect(readTool('export-data')).rejects.toThrow(/^no such column: balance$/)
  })
})
