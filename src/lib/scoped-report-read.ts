import {
  centavoPercent,
  FX_CURRENCIES,
  FX_RATE_SELECT,
  resolveBudgetScope,
  resolveReportWindow,
  projectScopedReport,
  projectScopedRecurringEstimate,
  resolveBudgetPlanWindow,
  type BudgetRevision,
  type DatedBudgetDefinition,
  sumScopedCentavos,
  type ScopedReportDataset,
  type ScopedEstimateDataset,
  type ReportWindowInput,
  type ScopedActualBasis,
  type ScopedReportGroupBy,
  type ScopedReportIssue,
} from '@shikin/finance-core'
import { withTransaction, type TransactionClient } from '@/lib/database'
import type { Budget } from '@/types/database'

export interface ScopedReferences {
  accounts: Array<ScopedReportDataset['accounts'][number] & { name: string }>
  categories: Array<{ id: string; name: string; color: string | null }>
}
export interface ScopedSnapshot extends ScopedReferences {
  dataset: ScopedReportDataset
  estimates: ScopedEstimateDataset
  budgets: Budget[]
  budgetRevisions: Map<string, BudgetRevision[]>
  mainCurrency: string | null
}

export function loadActiveReportPaymentLinks(tx: TransactionClient) {
  return tx.query<ScopedReportDataset['activePaymentLinks'][number]>(
    `SELECT l.*, COALESCE(s.account_id, '') AS cardAccountId FROM card_statement_payment_links l
     LEFT JOIN credit_card_statements s ON s.id = l.statement_id WHERE l.voided_at IS NULL`
  )
}

/** One coherent snapshot. Never narrow reference, refund or repayment capacity evidence. */
async function loadScopedSnapshot(tx: TransactionClient): Promise<ScopedSnapshot> {
  const [
    accounts,
    categories,
    transactions,
    splits,
    classifications,
    typeRevisions,
    coverage,
    rates,
    activePaymentLinks,
    recurringRules,
    subscriptions,
    budgets,
    revisions,
    settings,
  ] = await Promise.all([
    tx.query<ScopedReferences['accounts'][number]>('SELECT * FROM accounts'),
    tx.query<ScopedReferences['categories'][number]>('SELECT id, name, color FROM categories'),
    tx.query<ScopedReportDataset['transactions'][number]>('SELECT * FROM transactions'),
    tx.query<ScopedReportDataset['splits'][number]>('SELECT * FROM transaction_splits'),
    tx.query<ScopedReportDataset['classifications'][number]>(
      'SELECT * FROM transaction_consumption_classifications'
    ),
    tx.query<NonNullable<ScopedReportDataset['typeRevisions']>[number]>(
      'SELECT * FROM classification_type_revisions'
    ),
    tx.query<ScopedReportDataset['coverage'][number]>('SELECT * FROM source_coverage'),
    tx.query<ScopedReportDataset['rates'][number]>(FX_RATE_SELECT),
    loadActiveReportPaymentLinks(tx),
    tx.query<ScopedEstimateDataset['recurringRules'][number]>(
      'SELECT *, active AS is_active FROM recurring_rules'
    ),
    tx.query<ScopedEstimateDataset['subscriptions'][number]>('SELECT * FROM subscriptions'),
    tx.query<Budget>('SELECT * FROM budgets ORDER BY created_at DESC, id'),
    tx.query<BudgetRevision>('SELECT * FROM budget_revisions'),
    tx.query<{ value: string }>("SELECT value FROM settings WHERE key = 'main_currency'"),
  ])
  const mainCurrency = settings[0]?.value.trim().toUpperCase() || null
  const budgetRevisions = new Map<string, BudgetRevision[]>()
  for (const revision of revisions) {
    const rows = budgetRevisions.get(revision.budget_id)
    if (rows) rows.push(revision)
    else budgetRevisions.set(revision.budget_id, [revision])
  }
  return {
    accounts,
    categories,
    budgets,
    budgetRevisions,
    mainCurrency,
    dataset: {
      accounts,
      categories,
      transactions,
      splits,
      classifications,
      typeRevisions,
      coverage,
      rates,
      activePaymentLinks,
    },
    estimates: { accounts, categories, rates, recurringRules, subscriptions },
  }
}
export function readScopedSnapshot() {
  return withTransaction(loadScopedSnapshot)
}

/** Keep the exact current row and all live definitions seen when the editor opened. */
export function inspectBudgetPlan(snapshot: ScopedSnapshot, id: string) {
  const current = snapshot.budgets.find((row) => row.id === id)
  if (!current) return
  const active = new Map<string, BudgetRevision>()
  for (const row of snapshot.budgetRevisions.get(id) ?? []) {
    if (row.overridden_at === null) active.set(row.id, row)
  }
  return { current, active }
}

/** Malformed stored JSON stays malformed: it must never become unrestricted. */
export function storedBudgetScope(budget: DatedBudgetDefinition) {
  try {
    return resolveBudgetScope({
      storedScope: JSON.parse(budget.scope_json ?? '{}'),
      storedCategoryId: budget.category_id,
    }).scope
  } catch {
    return budget.scope_json ?? 'invalid stored scope'
  }
}
export function projectBudget(
  snapshot: ScopedSnapshot,
  budget: Budget,
  input: ReportWindowInput = {}
) {
  const { definition, window, limitSource, comparison, limitCentavos } = resolveBudgetPlanWindow({
    budget,
    revisions: snapshot.budgetRevisions.get(budget.id) ?? [],
    window: input,
  })
  if (!definition.currency) throw new Error(`Budget ${budget.id} has no durable currency`)
  if (!Number.isSafeInteger(definition.amount) || definition.amount <= 0)
    throw new Error(`Budget ${budget.id} has an invalid limit`)
  const result = projectScopedReport({
    dataset: snapshot.dataset,
    scope: storedBudgetScope(definition),
    window,
    currency: definition.currency,
    basis: definition.basis,
  })
  const spent = result.budgetUsage.amountCentavos
  // The legacy single `category_id` is empty for several categories and for uncategorized only,
  // so the plan's category comes from its normalized scope.
  const categoryIds = result.scope?.categoryIds ?? []
  const onlyCategoryId = categoryIds.length === 1 ? categoryIds[0] : null
  const onlyCategory = snapshot.categories.find((c) => c.id === onlyCategoryId)
  return {
    ...budget,
    ...definition,
    current: budget,
    limitSource,
    categoryName: onlyCategory?.name ?? onlyCategoryId ?? '',
    categoryColor: onlyCategory?.color ?? 'var(--muted-foreground)',
    result,
    comparison,
    limitCentavos,
    complete: result.budgetUsage.complete,
    spent,
    knownSpent: result.budgetUsage.knownAmountCentavos,
    remaining:
      limitCentavos !== null && spent !== null ? sumScopedCentavos([limitCentavos, -spent]) : null,
    percentUsed:
      limitCentavos !== null && spent !== null ? centavoPercent(spent, limitCentavos) : null,
  }
}
export interface ScopedReadInput {
  scope?: unknown
  currency?: string
  basis: ScopedActualBasis | 'recurring_estimate'
  groupBy?: ScopedReportGroupBy
  window?: ReportWindowInput
}
function projectRead(snapshot: ScopedSnapshot, input: ScopedReadInput, currency: string) {
  const window = resolveReportWindow(input.window)
  const result =
    input.basis === 'recurring_estimate'
      ? projectScopedRecurringEstimate({
          dataset: snapshot.estimates,
          scope: input.scope,
          currency,
          asOf: window.asOf,
          groupBy: input.groupBy,
        })
      : projectScopedReport({
          dataset: snapshot.dataset,
          scope: input.scope,
          currency,
          window,
          basis: input.basis,
          groupBy: input.groupBy,
        })
  return {
    result,
    window,
    accounts: snapshot.accounts,
    categories: snapshot.categories,
    mainCurrency: snapshot.mainCurrency,
  }
}
export async function readScopedReport(input: ScopedReadInput) {
  return withTransaction(async (tx) => {
    const snapshot = await loadScopedSnapshot(tx)
    const currency = input.currency || snapshot.mainCurrency
    if (!currency)
      throw new Error('Configure a database main currency or choose an explicit report currency.')
    return projectRead(snapshot, input, currency)
  })
}
export type ScopedRead = Awaited<ReturnType<typeof readScopedReport>>

/** One native amount of the gross expense actuals: its own currency, never converted. */
export interface NativeActualAllocation {
  transactionId: string
  categoryId: string | null
  currency: string
  expenseCentavos: number | null
}
/** Evidence read with no main currency: native per-currency amounts only, nothing converted. */
export interface NativeScopedEvidence {
  allocations: NativeActualAllocation[]
  /** Issues about the evidence itself; missing FX is not one, since nothing is converted. */
  issues: ScopedReportIssue[]
}
export type CategoryActualsInput = Pick<ScopedReadInput, 'scope' | 'window'>
export type CategoryActualsRead =
  | { kind: 'converted'; read: ScopedRead }
  /** `settings.main_currency` is unset: there is no target currency, so no converted figure. */
  | {
      kind: 'unconfigured'
      window: ScopedRead['window']
      accounts: ScopedSnapshot['accounts']
      categories: ScopedSnapshot['categories']
      evidence: NativeScopedEvidence
    }

/**
 * Gross expense actuals by category. With a main currency this is the canonical converted read.
 * Without one it projects nothing to a target: each native currency present is read against
 * itself, keeping only its own allocations, so no amount is converted or combined.
 */
export async function readCategoryActuals(
  input: CategoryActualsInput
): Promise<CategoryActualsRead> {
  return withTransaction(async (tx) => {
    const snapshot = await loadScopedSnapshot(tx)
    const request = { ...input, basis: 'gross_cashflow', groupBy: 'category' } as const
    if (snapshot.mainCurrency) {
      return { kind: 'converted', read: projectRead(snapshot, request, snapshot.mainCurrency) }
    }
    const window = resolveReportWindow(input.window)
    const present = new Set<string>()
    const issues = new Map<string, ScopedReportIssue>()
    for (const row of snapshot.dataset.transactions) {
      if (row.date && row.date >= window.start && row.date <= window.end)
        present.add(row.currency?.trim().toUpperCase() ?? '')
    }
    const allocations: NativeActualAllocation[] = []
    for (const currency of [...present].sort()) {
      if (!(FX_CURRENCIES as readonly string[]).includes(currency)) {
        issues.set(`unsupported:${currency}`, {
          code: 'invalid_transaction',
          id: null,
          message: `Native amounts in "${currency}" cannot be read.`,
        })
        continue
      }
      const { result } = projectRead(snapshot, { ...request, currency }, currency)
      if (result.basis === 'recurring_estimate') continue
      for (const allocation of result.allocations) {
        if (allocation.currency !== currency) continue
        allocations.push({
          transactionId: allocation.transactionId,
          categoryId: allocation.categoryId,
          currency,
          expenseCentavos: allocation.nativeAmounts.expenseCentavos,
        })
      }
      for (const issue of result.budgetUsage.issues) {
        if (issue.code !== 'fx') issues.set(`${issue.code}:${issue.id}`, issue)
      }
    }
    return {
      kind: 'unconfigured',
      window,
      accounts: snapshot.accounts,
      categories: snapshot.categories,
      evidence: { allocations, issues: [...issues.values()] },
    }
  })
}
