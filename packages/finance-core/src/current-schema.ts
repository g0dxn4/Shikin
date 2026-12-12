import { BACKEND_FOUNDATION_MIGRATION } from './021_backend_remediation_foundation.js'
import { DATED_FX_MIGRATION } from './022_dated_fx.js'
import { CLASSIFICATION_TYPES_MIGRATION } from './023_classification_types.js'
import { SCOPED_BUDGETS_MIGRATION } from './024_scoped_budgets.js'
import {
  BUDGET_HISTORY_MIGRATION,
  BUDGET_HISTORY_SCHEMA,
  BUDGET_HISTORY_VERSION,
} from './025_budget_history.js'

/** Current readiness metadata; historical generators retain their own vocabularies. */
export const CURRENT_SCHEMA_VERSION = BUDGET_HISTORY_VERSION

export const CURRENT_SHIKIN_MIGRATIONS = [
  '001_core_tables',
  '003_credit_cards',
  '004_category_rules',
  '005_recurring_rules',
  '006_goals',
  '007_recaps',
  '010_transaction_splits',
  '011_net_worth_snapshots',
  '012_account_balance_history',
  '013_recurring_rules_currency',
  '014_recurring_rules_currency_backfill',
  '015_primary_account',
  '016_cli_qol_foundation',
  '017_investment_type_cetes',
  '018_placeholder_transactions',
  '019_financial_semantics',
  '020_quote_recurrence_import_identity',
  BACKEND_FOUNDATION_MIGRATION,
  DATED_FX_MIGRATION,
  CLASSIFICATION_TYPES_MIGRATION,
  SCOPED_BUDGETS_MIGRATION,
  BUDGET_HISTORY_MIGRATION,
] as const

export const CURRENT_SHIKIN_SCHEMA = {
  _migrations: ['id', 'name', 'applied_at'],
  accounts: [
    'id',
    'name',
    'type',
    'currency',
    'balance',
    'is_archived',
    'is_primary',
    'credit_limit',
    'statement_closing_day',
    'payment_due_day',
    'account_mode',
  ],
  categories: ['id', 'name', 'type', 'sort_order'],
  subcategories: ['id', 'category_id', 'name'],
  transactions: [
    'id',
    'account_id',
    'type',
    'amount',
    'date',
    'status',
    'source',
    'note',
    'recurring_rule_id',
    'is_placeholder',
    'placeholder_status',
    'resolved_at',
    'resolved_by_transaction_id',
    'placeholder_reason',
    'placeholder_parent_transaction_id',
    'ledger_treatment',
    'reporting_treatment',
    'transaction_kind',
    'staging_batch_id',
    'reconciliation_id',
    'matched_transaction_id',
    'is_archived',
    'import_source',
    'import_external_id',
    'import_fingerprint',
  ],
  subscriptions: ['id', 'name', 'amount', 'billing_cycle', 'next_billing_date'],
  budgets: ['id', 'name', 'amount', 'period', 'currency', 'scope_json', 'basis'],
  ...BUDGET_HISTORY_SCHEMA,
  budget_periods: ['id', 'budget_id', 'start_date', 'end_date', 'spent'],
  investments: ['id', 'symbol', 'name', 'type', 'shares'],
  stock_prices: ['id', 'symbol', 'price', 'currency', 'quote_currency', 'date'],
  exchange_rates: ['id', 'from_currency', 'to_currency', 'rate', 'date'],
  settings: ['key', 'value', 'updated_at'],
  extension_data: ['id', 'extension_id', 'key', 'value'],
  category_rules: ['id', 'pattern', 'category_id'],
  recurring_rules: [
    'id',
    'description',
    'amount',
    'currency',
    'account_id',
    'next_date',
    'anchor_kind',
    'anchor_day',
  ],
  goals: ['id', 'name', 'target_amount', 'current_amount'],
  recaps: ['id', 'type', 'period_start', 'period_end', 'summary'],
  transaction_splits: ['id', 'transaction_id', 'amount'],
  net_worth_snapshots: ['id', 'date', 'net_worth', 'currency'],
  account_balance_history: ['id', 'account_id', 'date', 'balance'],
  audit_log: [
    'id',
    'entity',
    'entity_id',
    'action',
    'before_json',
    'after_json',
    'source',
    'note',
    'created_at',
  ],
  cashflow_buckets: [
    'id',
    'name',
    'description',
    'target_amount',
    'balance',
    'currency',
    'sort_order',
    'is_active',
    'created_at',
    'updated_at',
  ],
  cashflow_bucket_allocations: [
    'id',
    'bucket_id',
    'transaction_id',
    'amount',
    'currency',
    'allocation_date',
    'source',
    'note',
    'created_at',
  ],
  category_suggestions: [
    'id',
    'transaction_id',
    'description',
    'suggested_category_id',
    'suggested_subcategory_id',
    'confidence',
    'status',
    'source',
    'note',
    'created_at',
    'reviewed_at',
  ],
  credit_card_statements: [
    'id',
    'account_id',
    'statement_start_date',
    'statement_end_date',
    'due_date',
    'statement_balance',
    'minimum_payment',
    'paid_amount',
    'currency',
    'status',
    'source',
    'note',
    'created_at',
    'updated_at',
  ],
  account_reconciliations: [
    'id',
    'account_id',
    'reconciliation_date',
    'actual_balance',
    'stored_balance_before',
    'ledger_balance_before',
    'ledger_balance_after',
    'adjustment_amount',
    'adjustment_transaction_id',
    'staging_batch_id',
    'statement_start_date',
    'statement_end_date',
    'source',
    'note',
    'created_at',
  ],
  receivables: [
    'id',
    'payer',
    'amount',
    'received_amount',
    'currency',
    'due_date',
    'project_reference',
    'invoice_reference',
    'status',
    'account_id',
    'matched_transaction_id',
    'notes',
    'source',
    'note',
    'created_at',
    'updated_at',
  ],
} as const

// 020 quote denominations come from recorded evidence, never a fallback currency.
export const QUOTE_CURRENCY_BACKFILL_SQL = `
  UPDATE stock_prices SET quote_currency = UPPER(TRIM(currency))
  WHERE (quote_currency IS NULL OR TRIM(quote_currency) = '') AND TRIM(currency) <> ''
`

const legacyImportIdentityIndex = 'idx_transactions_import_identity'
export const QUOTE_RECURRENCE_IMPORT_INDEXES = [
  {
    name: 'idx_stock_prices_quote',
    sql: 'CREATE INDEX idx_stock_prices_quote ON stock_prices(symbol, quote_currency, date)',
  },
  {
    name: 'idx_transactions_import_external',
    sql: 'CREATE UNIQUE INDEX idx_transactions_import_external ON transactions(account_id, import_source, import_external_id) WHERE import_external_id IS NOT NULL',
    conflict: {
      // SQLite's unique index treats NULL key parts as distinct.
      sql: `SELECT 1 FROM transactions
        WHERE account_id IS NOT NULL AND import_source IS NOT NULL AND import_external_id IS NOT NULL
        GROUP BY account_id, import_source, import_external_id HAVING COUNT(*) > 1 LIMIT 1`,
      message: 'Conflicting transaction import external IDs',
    },
  },
  {
    name: 'idx_transactions_import_fingerprint',
    sql: 'CREATE UNIQUE INDEX idx_transactions_import_fingerprint ON transactions(import_fingerprint) WHERE import_fingerprint IS NOT NULL',
    conflict: {
      sql: `SELECT 1 FROM transactions WHERE import_fingerprint IS NOT NULL
        GROUP BY import_fingerprint HAVING COUNT(*) > 1 LIMIT 1`,
      message: 'Conflicting transaction import fingerprints',
    },
  },
] as const

export const QUOTE_RECURRENCE_IMPORT_INDEX_QUERY = `
  SELECT name, sql FROM sqlite_master WHERE type = 'index' AND LOWER(name) IN (
    ${[...QUOTE_RECURRENCE_IMPORT_INDEXES.map(({ name }) => name), legacyImportIdentityIndex]
      .map((name) => `'${name}'`)
      .join(', ')}
  )
`

type IndexDefinition = { name: string; sql: string | null }

function normalizeIndexSql(sql: string | null | undefined): string | undefined {
  return sql
    ?.trim()
    .toLowerCase()
    .replace(/\s*([(),])\s*/g, '$1')
    .replace(/\s+/g, ' ')
}

/** Run all returned checks before the statements, under the migration writer lock. */
export function planQuoteRecurrenceImportIndexRepair(indexes: readonly IndexDefinition[]) {
  const checks: Array<{ sql: string; message: string }> = []
  const statements: string[] = []
  for (const index of QUOTE_RECURRENCE_IMPORT_INDEXES) {
    const existing = indexes.find(({ name }) => name.toLowerCase() === index.name)
    if (normalizeIndexSql(existing?.sql) === normalizeIndexSql(index.sql)) continue
    if ('conflict' in index) checks.push(index.conflict)
    if (existing) statements.push(`DROP INDEX ${index.name}`)
    statements.push(index.sql)
  }
  if (indexes.some(({ name }) => name.toLowerCase() === legacyImportIdentityIndex)) {
    statements.push(`DROP INDEX ${legacyImportIdentityIndex}`)
  }
  return { checks, statements }
}

/** The 019+ migration tail relies on every earlier repair having run exactly once.
 * Pre-019 ledgers still use the original, individually guarded legacy repairs.
 */
export function assertMigrationHistoryPrefix(rows: readonly { id: number; name: string }[]): void {
  assertSupportedSchemaVersion(rows)
  let latest = 0
  for (const { id, name } of rows) latest = Math.max(latest, id, Number.parseInt(name, 10) || 0)
  if (latest < 19) return

  const applied = new Map(rows.map(({ id, name }) => [id, name]))
  const missing = CURRENT_SHIKIN_MIGRATIONS.filter((name) => {
    const id = Number.parseInt(name, 10)
    return id <= latest && applied.get(id) !== name
  })
  if (missing.length > 0) {
    throw new Error(
      `Database has inconsistent Shikin migration history; missing or invalid markers: ${missing.join(', ')}.`
    )
  }
}

/** Only protects callers shipping this check; it cannot protect older binaries. */
export function assertSupportedSchemaVersion(rows: readonly { id?: number; name: string }[]): void {
  if (
    rows.some(
      (row) =>
        Number(row.id ?? 0) > CURRENT_SCHEMA_VERSION ||
        Number.parseInt(row.name, 10) > CURRENT_SCHEMA_VERSION
    )
  ) {
    throw new Error(
      'Database schema is newer than this application supports. Upgrade the app, CLI and MCP together.'
    )
  }
}
