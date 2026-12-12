import {
  CASH_FLOW_SQL,
  projectScopedReport,
  resolveBudgetPlanWindow,
  resolveReportWindow,
  type BudgetLimitSource,
  type BudgetRevision,
  type ReportWindow,
  type DatedBudgetDefinition,
  type ScopedReportDataset,
} from '@shikin/finance-core'
import { consumptionCoverage } from '@shikin/finance-core/corrections'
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
  end: string
  currency: string
  period: Budget['period']
  basis: Budget['basis']
  limitSource: BudgetLimitSource
  /** Only a monthly plan in the chart's currency has a monthly limit. */
  limitCentavos: number | null
  reason: 'different_currency' | 'mixed_definitions' | 'incomplete' | null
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
  start: string,
  end: string
): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null
  return date >= start && date <= end ? date.slice(0, 7) : null
}

/** Project once per distinct spending definition. A limit-only change does not change actuals. */
function measureMonths(
  dataset: ScopedReportDataset,
  definition: DatedBudgetDefinition,
  months: BudgetMonthSpend[],
  timeZone?: string
) {
  const start = months[0].month
  const end = months[months.length - 1].end
  const result = projectScopedReport({
    dataset,
    scope: storedBudgetScope(definition),
    window: resolveReportWindow({ start, end, asOf: end, timeZone }),
    currency: definition.currency,
    basis: definition.basis,
    groupBy: 'month',
  })
  const { measure, issues } = result.budgetUsage
  const usageIssues = new Set(issues)
  const datedIssues = new Set(result.contributors.flatMap((contributor) => contributor.issues))
  // An issue is dated only by a real calendar date inside a requested month; anything else
  // (missing, malformed, outside the window) leaves every month unresolved.
  const unresolvedMonths = new Set(
    result.contributors
      .filter((contributor) => contributor.issues.some((issue) => usageIssues.has(issue)))
      .map((contributor) => requestedMonthOf(contributor.date, start, end))
  )
  const undated =
    unresolvedMonths.has(null) ||
    issues.some((issue) => issue.code !== 'coverage' && !datedIssues.has(issue))
  const known = new Map(result.groups.map((group) => [group.key, group.known[measure]]))
  for (const entry of months) {
    const key = entry.month.slice(0, 7)
    const covered =
      !result.coverage.required ||
      result.coverage.complete ||
      consumptionCoverage(
        result.coverage.selectedAccountIds,
        result.coverage.evidence,
        entry.month,
        entry.end,
        dataset.transactions
      ).coverageComplete
    if (!undated && covered && !unresolvedMonths.has(key)) {
      entry.spentCentavos = known.has(key) ? (known.get(key) ?? null) : 0
    }
    if (entry.spentCentavos === null) entry.reason = 'incomplete'
  }
}

interface WeeklyRun {
  start: string
  end: string
  definition: DatedBudgetDefinition
  limitSource: BudgetLimitSource
}

/** Split on plan weeks, not edit dates. A December edit can govern the last days of November. */
function weeklyRuns(budget: Budget, revisions: BudgetRevision[], window: ReportWindow) {
  const runs: WeeklyRun[] = []
  let start = window.start
  while (start <= window.end) {
    const { comparison, definition, limitSource } = resolveBudgetPlanWindow({
      budget,
      revisions,
      window: {
        start,
        end: start,
        asOf: start,
        timeZone: window.timeZone,
        weekStartsOn: window.weekStartsOn,
      },
    })
    const previous = runs[runs.length - 1]
    if (
      !comparison.limitComparable ||
      definition.period !== 'weekly' ||
      (previous &&
        (definition.currency !== previous.definition.currency ||
          definition.basis !== previous.definition.basis))
    )
      return null

    const end = comparison.planPeriodEnd < window.end ? comparison.planPeriodEnd : window.end
    if (
      previous &&
      previous.definition.scope_json === definition.scope_json &&
      previous.definition.category_id === definition.category_id
    ) {
      previous.end = end
    } else {
      runs.push({ start, end, definition, limitSource })
    }
    if (end === window.end) break
    const next = new Date(`${end}T00:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    start = next.toISOString().slice(0, 10)
  }
  return runs
}

/** Only months with multiple effective weekly scopes need separate clipped projections. */
function measureWeeklyRuns(dataset: ScopedReportDataset, runs: WeeklyRun[], timeZone: string) {
  const amounts: number[] = []
  for (const { definition, start, end } of runs) {
    const { budgetUsage } = projectScopedReport({
      dataset,
      scope: storedBudgetScope(definition),
      window: resolveReportWindow({ start, end, asOf: end, timeZone }),
      currency: definition.currency,
      basis: definition.basis,
      groupBy: 'none',
    })
    if (budgetUsage.amountCentavos === null) return null
    amounts.push(budgetUsage.amountCentavos)
  }
  return safeSum(amounts)
}

/** The selected plan supplies the chart denomination, not the scope or limits for other months. */
export async function readBudgetMonthlySpending(
  budget: Budget,
  input: {
    through: string
    months: number
    timeZone?: string
    weekStartsOn?: number
    describe?: readonly string[]
  }
): Promise<BudgetMonthlySpendingRead> {
  if (!budget.currency) throw new Error(`Budget ${budget.id} has no durable currency`)
  if (!Number.isInteger(input.months) || input.months < 1)
    throw new RangeError('Monthly budget spending needs at least one month.')
  const snapshot = await readScopedSnapshot()
  const current = snapshot.budgets.find((row) => row.id === budget.id)
  if (!current) throw new Error('Budget not found.')
  const revisions =
    snapshot.budgetRevisions.get(budget.id)?.filter((row) => row.overridden_at === null) ?? []
  const groups = new Map<
    string,
    { definition: DatedBudgetDefinition; months: BudgetMonthSpend[] }
  >()
  const months: BudgetMonthSpend[] = []
  for (let back = input.months - 1; back >= 0; back--) {
    const plan = resolveBudgetPlanWindow({
      budget: current,
      revisions,
      window: {
        asOf: back ? monthStart(input.through, back) : input.through,
        period: 'month',
        through: back ? 'period_end' : 'as_of',
        timeZone: input.timeZone,
        weekStartsOn: input.weekStartsOn,
      },
    })
    const { window, comparison, limitCentavos } = plan
    const changedPeriod = comparison.reason === 'plan_period_changed_within_window'
    const runs =
      !changedPeriod && revisions.length && plan.definition.period === 'weekly'
        ? weeklyRuns(current, revisions, window)
        : undefined
    const definition = runs?.[0].definition ?? plan.definition
    const { currency, period, basis, scope_json, category_id } = definition
    const sameCurrency = currency === budget.currency
    const entry: BudgetMonthSpend = {
      month: window.start,
      end: window.end,
      currency,
      period,
      basis,
      limitSource: runs?.[0].limitSource ?? plan.limitSource,
      limitCentavos: sameCurrency && period === 'monthly' ? limitCentavos : null,
      spentCentavos: null,
      reason:
        changedPeriod || runs === null
          ? 'mixed_definitions'
          : !sameCurrency
            ? 'different_currency'
            : null,
    }
    months.push(entry)
    if (entry.reason) continue
    if (runs && runs.length > 1) {
      entry.spentCentavos = measureWeeklyRuns(snapshot.dataset, runs, window.timeZone)
      if (entry.spentCentavos === null) entry.reason = 'incomplete'
      continue
    }
    const key = JSON.stringify([basis, scope_json, category_id])
    const group = groups.get(key)
    if (group) group.months.push(entry)
    else groups.set(key, { definition, months: [entry] })
  }
  for (const group of groups.values()) {
    measureMonths(snapshot.dataset, group.definition, group.months, input.timeZone)
  }

  const wanted = new Set(input.describe ?? [])
  const descriptions: Record<string, string> = {}
  for (const transaction of snapshot.dataset.transactions) {
    const description = transaction.description?.trim()
    if (description && wanted.has(transaction.id)) descriptions[transaction.id] = description
  }
  return { currency: budget.currency, months, descriptions }
}
