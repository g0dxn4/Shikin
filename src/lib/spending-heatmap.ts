import { isCashFlowEligible, type LedgerTreatment } from '@shikin/finance-core'
import {
  projectGrossRows,
  readGrossLedgerRows,
  readReportingRepayments,
  sumReportingAmounts,
  type ReportingContext,
  type GrossProjection,
} from '@/lib/dated-reporting-read'
import type { ReportingTreatment, TransactionKind, TransactionStatus } from '@/types/database'

const HEATMAP_UNCATEGORIZED_KEY = 'uncategorized'

export interface HeatmapLedgerRow {
  id: string
  date: string
  amount: number
  currency: string
  type: string
  status?: TransactionStatus | string | null
  ledger_treatment?: LedgerTreatment | null
  reporting_treatment?: ReportingTreatment | string | null
  transaction_kind?: TransactionKind | string | null
  is_archived?: number | boolean | null
  category_id?: string | null
  category_name?: string | null
  category_color?: string | null
  account_id?: string | null
  description?: string | null
  splits_json?: string
}

/** A category that exists, none at all, or an ID whose category was deleted since. */
export type HeatmapCategoryKind = 'named' | 'uncategorized' | 'deleted'

export function heatmapCategoryKind(
  categoryId: string | null | undefined,
  categoryName: string | null | undefined
): HeatmapCategoryKind {
  if (categoryName) return 'named'
  return categoryId ? 'deleted' : 'uncategorized'
}

export interface HeatmapCategoryTotal {
  categoryId: string | null
  /** Only a category that exists has a name; the others are labelled where they are shown. */
  name: string | null
  kind: HeatmapCategoryKind
  color: string
  total: number
}

export interface HeatmapConvertedTransaction extends HeatmapLedgerRow {
  convertedAmount: number
}

export interface HeatmapAggregation {
  complete: boolean
  currency: string
  missingCurrencies: string[]
  reason: GrossProjection['reason']
  evidence: GrossProjection
  dailyTotals: Map<string, number>
  categoryTotals: HeatmapCategoryTotal[]
  eligibleTransactions: HeatmapConvertedTransaction[]
  totalSpent: number | null
}

export function isHeatmapEligibleExpense(row: HeatmapLedgerRow): boolean {
  if (row.type !== 'expense') return false
  return isCashFlowEligible({
    type: row.type,
    status: row.status ?? 'posted',
    ledgerTreatment: row.ledger_treatment,
    reportingTreatment: (row.reporting_treatment ?? 'normal') as ReportingTreatment,
    transactionKind: (row.transaction_kind ?? 'standard') as TransactionKind,
    isArchived: row.is_archived ?? 0,
  })
}

export function aggregateHeatmapSpending(
  rows: readonly HeatmapLedgerRow[],
  context: ReportingContext,
  options: { ambiguousIds?: ReadonlySet<string> } = {}
): HeatmapAggregation {
  const evidence = projectGrossRows(rows.filter(isHeatmapEligibleExpense), context, options)
  const dailyTotals = new Map<string, number>()
  const categoryMap = new Map<string, HeatmapCategoryTotal>()
  if (evidence.complete) {
    for (const tx of evidence.parents) {
      dailyTotals.set(
        tx.date,
        sumReportingAmounts([dailyTotals.get(tx.date) ?? 0, tx.convertedAmount!])
      )
      for (const allocation of tx.allocations) {
        const categoryId = allocation.category_id ?? null
        const key = categoryId === null ? HEATMAP_UNCATEGORIZED_KEY : `id:${categoryId}`
        const existing = categoryMap.get(key)
        const name = allocation.category_name || existing?.name || null
        categoryMap.set(key, {
          categoryId,
          name,
          kind: heatmapCategoryKind(categoryId, name),
          color: allocation.category_color || existing?.color || '#6b7280',
          total: sumReportingAmounts([existing?.total ?? 0, allocation.convertedAmount!]),
        })
      }
    }
  }
  return {
    complete: evidence.complete,
    currency: context.mainCurrency ?? '',
    missingCurrencies: evidence.missingCurrencies,
    reason: evidence.reason,
    evidence,
    dailyTotals,
    categoryTotals: [...categoryMap.values()].sort((a, b) => b.total - a.total),
    eligibleTransactions: evidence.complete
      ? evidence.parents.map((p) => ({ ...p, convertedAmount: p.convertedAmount! }))
      : [],
    totalSpent: evidence.totalCentavos,
  }
}

export interface HeatmapLedgerRead {
  /** Expense candidates for the range, fully linked card payments already left out. */
  rows: HeatmapLedgerRow[]
  /** Card payments only partly linked to a statement: kept in `rows` so no total claims them. */
  ambiguousIds: ReadonlySet<string>
}

export async function fetchHeatmapLedgerRows(
  startDate: string,
  endDate: string
): Promise<HeatmapLedgerRead> {
  const { ambiguousIds } = await readReportingRepayments(startDate, endDate)
  const rows = await readGrossLedgerRows(startDate, endDate, { keepRepaymentIds: ambiguousIds })
  return { rows, ambiguousIds }
}
