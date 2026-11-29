import { CASH_FLOW_SQL, projectScopedReport, resolveReportWindow } from '@shikin/finance-core'
import {
  apportionConvertedAmount,
  convertDatedAmounts,
  type DatedExchangeRate,
} from '@shikin/finance-core/fx'
import { query } from '@/lib/database'
import { assertReportingReadComplete } from '@/lib/reporting-read'
import { readScopedSnapshot, storedBudgetScope } from '@/lib/scoped-report-read'
import type { Budget } from '@/types/database'

interface SpendingAllocationRow {
  transaction_id: string
  amount: number
  currency: string
  date: string
  category_id: string | null
  split_id: string | null
  split_amount: number | null
  split_category_id: string | null
}

export interface BudgetSpendingRead {
  complete: boolean
  currency: string
  totalCentavos: number | null
  knownTotalCentavos: number
  nativeTotals: Array<{ currency: string; amountCentavos: number }>
  unresolvedIds: string[]
  conversions: ReturnType<typeof convertDatedAmounts>['converted']
}

function safeSum(values: readonly number[]): number {
  let total = 0n
  for (const value of values) {
    if (!Number.isSafeInteger(value)) throw new RangeError('Budget spending must use safe centavos')
    total += BigInt(value)
  }
  const result = Number(total)
  if (!Number.isSafeInteger(result)) throw new RangeError('Budget spending total is unsafe')
  return result
}

/**
 * Read eligible expense parents, convert each parent once at its transaction date,
 * then apportion the converted result across stable split IDs before category filtering.
 */
export async function readBudgetSpending(input: {
  categoryId: string | null
  start: string | null
  end: string
  currency: string
  rates: readonly DatedExchangeRate[]
}): Promise<BudgetSpendingRead> {
  await assertReportingReadComplete(input.start ?? undefined, input.end)
  const rows = await query<SpendingAllocationRow>(
    `SELECT t.id AS transaction_id, t.amount, t.currency, t.date, t.category_id,
            s.id AS split_id, s.amount AS split_amount, s.category_id AS split_category_id
     FROM transactions t
     LEFT JOIN transaction_splits s ON s.transaction_id = t.id
     WHERE ${CASH_FLOW_SQL}
       AND t.type = 'expense'${input.start === null ? '' : ' AND t.date >= ?'} AND t.date <= ?
     ORDER BY t.date, t.id, s.id`,
    input.start === null ? [input.end] : [input.start, input.end]
  )

  const grouped = new Map<string, SpendingAllocationRow[]>()
  for (const row of rows) {
    const parentRows = grouped.get(row.transaction_id) ?? []
    parentRows.push(row)
    grouped.set(row.transaction_id, parentRows)
  }

  const contributing = [...grouped.values()].filter((parentRows) => {
    if (input.categoryId === null) return true
    return parentRows.some(
      (row) => (row.split_id ? row.split_category_id : row.category_id) === input.categoryId
    )
  })
  const conversion = convertDatedAmounts(
    contributing.map((parentRows) => ({
      id: parentRows[0].transaction_id,
      amountCentavos: parentRows[0].amount,
      currency: parentRows[0].currency.trim().toUpperCase(),
      date: parentRows[0].date,
    })),
    input.currency.trim().toUpperCase(),
    input.rates
  )
  const convertedById = new Map(conversion.converted.map((row) => [row.id, row]))
  const selectedKnown: number[] = []
  const selectedNative = new Map<string, number[]>()
  const selectedUnresolved: string[] = []

  for (const parentRows of contributing) {
    const parent = parentRows[0]
    const allocations = parentRows[0].split_id
      ? parentRows.map((row) => ({ id: row.split_id!, amountCentavos: row.split_amount! }))
      : [{ id: parent.transaction_id, amountCentavos: parent.amount }]
    const selectedIds = new Set(
      (parentRows[0].split_id ? parentRows : [parent])
        .filter((row) => {
          const categoryId = row.split_id ? row.split_category_id : row.category_id
          return input.categoryId === null || categoryId === input.categoryId
        })
        .map((row) => row.split_id ?? parent.transaction_id)
    )
    const nativeApportioned = apportionConvertedAmount(parent.amount, allocations, parent.amount)
    const nativeCurrency = parent.currency.trim().toUpperCase()
    const nativeValues = selectedNative.get(nativeCurrency) ?? []
    nativeValues.push(
      ...nativeApportioned.filter((row) => selectedIds.has(row.id)).map((row) => row.amountCentavos)
    )
    selectedNative.set(nativeCurrency, nativeValues)

    const converted = convertedById.get(parent.transaction_id)
    if (!converted?.complete) {
      selectedUnresolved.push(parent.transaction_id)
      continue
    }
    const apportioned = apportionConvertedAmount(
      converted.amountCentavos,
      allocations,
      parent.amount
    )
    selectedKnown.push(
      ...apportioned.filter((row) => selectedIds.has(row.id)).map((row) => row.amountCentavos)
    )
  }

  const knownTotalCentavos = safeSum(selectedKnown)
  return {
    complete: selectedUnresolved.length === 0,
    currency: input.currency.trim().toUpperCase(),
    totalCentavos: selectedUnresolved.length === 0 ? knownTotalCentavos : null,
    knownTotalCentavos,
    nativeTotals: [...selectedNative.entries()]
      .map(([currency, amounts]) => ({ currency, amountCentavos: safeSum(amounts) }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
    unresolvedIds: selectedUnresolved.sort(),
    conversions: conversion.converted,
  }
}

export interface BudgetMonthSpend {
  /** First day of the calendar month, `YYYY-MM-01`. */
  month: string
  /** The plan's usage measure in its own currency; null when any usage that month is unresolved. */
  spentCentavos: number | null
}

export interface BudgetMonthlySpendingRead {
  currency: string
  /** Oldest first, one entry per calendar month; the last month runs through `through`. */
  months: BudgetMonthSpend[]
  /** Descriptions of the requested transaction IDs that have one. */
  descriptions: Record<string, string>
}

function monthStart(date: string, monthsBack: number): string {
  const [year, month] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1 - monthsBack, 1)).toISOString().slice(0, 10)
}

/** The `YYYY-MM` of a valid calendar date in one of the requested months, else null. */
function requestedMonthOf(
  date: string | null | undefined,
  requested: ReadonlySet<string>
): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null
  const key = date.slice(0, 7)
  return requested.has(key) ? key : null
}

/**
 * The plan's own usage per calendar month: its stored scope, measure, currency and dated FX, the
 * same projection as its status, so the current month matches a monthly plan's usage. A month with
 * unresolved usage evidence is null, never a partial sum; evidence that cannot be dated (scope,
 * coverage) leaves every month null. Limits are not read here: they never become spending.
 */
export async function readBudgetMonthlySpending(
  budget: Budget,
  input: { through: string; months: number; timeZone?: string; describe?: readonly string[] }
): Promise<BudgetMonthlySpendingRead> {
  if (!budget.currency) throw new Error(`Budget ${budget.id} has no durable currency`)
  if (!Number.isInteger(input.months) || input.months < 1)
    throw new RangeError('Monthly budget spending needs at least one month.')
  const snapshot = await readScopedSnapshot()
  const result = projectScopedReport({
    dataset: snapshot.dataset,
    scope: storedBudgetScope(budget),
    window: resolveReportWindow({
      start: monthStart(input.through, input.months - 1),
      end: input.through,
      asOf: input.through,
      timeZone: input.timeZone,
    }),
    currency: budget.currency,
    basis: budget.basis ?? 'gross_cashflow',
    groupBy: 'month',
  })
  const { measure, issues } = result.budgetUsage
  const monthStarts = Array.from({ length: input.months }, (_, index) =>
    monthStart(input.through, input.months - 1 - index)
  )
  const requestedMonths = new Set(monthStarts.map((month) => month.slice(0, 7)))
  const usageIssues = new Set(issues)
  const datedIssues = new Set(result.contributors.flatMap((contributor) => contributor.issues))
  // An issue is dated only by a real calendar date inside a requested month; anything else
  // (missing, malformed, outside the window) leaves every month unresolved.
  const unresolvedMonths = new Set(
    result.contributors
      .filter((contributor) => contributor.issues.some((issue) => usageIssues.has(issue)))
      .map((contributor) => requestedMonthOf(contributor.date, requestedMonths))
  )
  const undated = unresolvedMonths.has(null) || issues.some((issue) => !datedIssues.has(issue))
  const known = new Map(result.groups.map((group) => [group.key, group.known[measure]]))
  const months = monthStarts.map((month) => {
    const key = month.slice(0, 7)
    // A month with no allocations is a settled zero; a recorded month keeps its own value.
    const value = known.has(key) ? (known.get(key) ?? null) : 0
    return { month, spentCentavos: undated || unresolvedMonths.has(key) ? null : value }
  })

  const wanted = new Set(input.describe ?? [])
  const descriptions: Record<string, string> = {}
  for (const transaction of snapshot.dataset.transactions) {
    const description = transaction.description?.trim()
    if (description && wanted.has(transaction.id)) descriptions[transaction.id] = description
  }
  return { currency: result.currency, months, descriptions }
}
