import {
  projectScopedReport,
  projectScopedRecurringEstimate,
  resolveBudgetScope,
  resolveReportWindow,
  type BudgetRevision,
  type ScopedReportDataset,
  type ScopedEstimateDataset,
  type ReportWindowInput,
  type ReportWindow,
  type ScopedActualBasis,
  type ScopedReportGroupBy,
  type ScopedReportResult,
} from '@shikin/finance-core'
import { query } from './database.js'
import { listExchangeRates } from './fx-service.js'
import { readConsumptionEvidence } from './transaction-corrections.js'

export function loadActiveReportPaymentLinks(): ScopedReportDataset['activePaymentLinks'] {
  return query<ScopedReportDataset['activePaymentLinks'][number]>(
    `SELECT l.*, COALESCE(s.account_id, '') AS cardAccountId FROM card_statement_payment_links l
     LEFT JOIN credit_card_statements s ON s.id = l.statement_id WHERE l.voided_at IS NULL`
  )
}

/** Load inside the same transaction as the budget row. */
export function loadBudgetRevisions(budgetId: string, activeOnly = false) {
  return query<BudgetRevision>(
    `SELECT * FROM budget_revisions WHERE budget_id = $1${activeOnly ? ' AND overridden_at IS NULL' : ''}
     ORDER BY superseded_on, id`,
    [budgetId]
  )
}

export function loadBudgetRevisionsByBudget(budgetIds: readonly string[]) {
  const byBudget = new Map<string, BudgetRevision[]>()
  for (const revision of query<BudgetRevision>(
    'SELECT * FROM budget_revisions WHERE budget_id IN (SELECT value FROM json_each($1))',
    [JSON.stringify(budgetIds)]
  )) {
    const revisions = byBudget.get(revision.budget_id)
    if (revisions) revisions.push(revision)
    else byBudget.set(revision.budget_id, [revision])
  }
  return byBudget
}

/** Call within the caller's synchronous snapshot transaction. Do not narrow evidence before validation. */
export function loadScopedDataset(): Omit<ScopedReportDataset, 'categories'> & {
  categories: { id: string; name: string }[]
} {
  const evidence = readConsumptionEvidence()
  return {
    ...evidence,
    accounts: query<ScopedReportDataset['accounts'][number]>('SELECT * FROM accounts'),
    categories: query<{ id: string; name: string }>('SELECT id, name FROM categories'),
    transactions: evidence.transactions as ScopedReportDataset['transactions'],
    coverage: query<ScopedReportDataset['coverage'][number]>('SELECT * FROM source_coverage'),
    rates: listExchangeRates(),
    activePaymentLinks: loadActiveReportPaymentLinks(),
  }
}

function loadScopedEstimates(dataset: ScopedReportDataset): ScopedEstimateDataset {
  return {
    accounts: dataset.accounts,
    categories: dataset.categories,
    rates: dataset.rates,
    recurringRules: query<ScopedEstimateDataset['recurringRules'][number]>(
      'SELECT *, active AS is_active FROM recurring_rules'
    ),
    subscriptions: query<ScopedEstimateDataset['subscriptions'][number]>(
      'SELECT * FROM subscriptions'
    ),
  }
}

export function storedBudgetScope(row: { scope_json: string | null; category_id: string | null }) {
  let storedScope: unknown
  try {
    storedScope = row.scope_json === null ? undefined : JSON.parse(row.scope_json)
  } catch {
    storedScope = row.scope_json // malformed input is never replaced with an unrestricted scope
  }
  return resolveBudgetScope({ storedScope, storedCategoryId: row.category_id }).scope
}

/** Let the report surface invalid stored scope as incomplete, never as unrestricted. */
export function budgetReportScope<ScopeJson extends string | null>(row: {
  scope_json: ScopeJson
  category_id: string | null
}) {
  try {
    return storedBudgetScope(row)
  } catch {
    return row.scope_json
  }
}

export function scopedActual(input: {
  dataset: ScopedReportDataset
  scope: unknown
  currency: string
  basis: ScopedActualBasis
  groupBy?: ScopedReportGroupBy
  window: ReportWindowInput | ReportWindow
}) {
  return projectScopedReport({
    dataset: input.dataset,
    scope: input.scope,
    currency: input.currency,
    basis: input.basis,
    groupBy: input.groupBy,
    window: 'requested' in input.window ? input.window : resolveReportWindow(input.window),
  })
}

// Legacy dated-read conversion entries are flat; null core evidence must remain incomplete.
export function flatDatedConversions(entries: ScopedReportResult['conversions']) {
  return entries.map(({ id, conversion }) =>
    conversion
      ? { id, ...conversion }
      : {
          id,
          complete: false as const,
          amountCentavos: null,
          missingReason: 'invalid_conversion_evidence' as const,
        }
  )
}

export function scopedEstimate(input: {
  dataset: ScopedReportDataset
  scope: unknown
  currency: string
  groupBy?: ScopedReportGroupBy
  asOf: string
}) {
  return projectScopedRecurringEstimate({
    dataset: loadScopedEstimates(input.dataset),
    scope: input.scope,
    currency: input.currency,
    groupBy: input.groupBy,
    asOf: input.asOf,
  })
}

/** Bounded preview; the descriptor is accepted verbatim by query-transactions. */
export function contributorInspection(result: ReturnType<typeof scopedActual>, descriptor: object) {
  return {
    contributorPreview: result.contributors.slice(0, 20),
    contributorCount: result.transactionIds.length,
    contributorQuery: { ...descriptor, limit: 20 },
  }
}
