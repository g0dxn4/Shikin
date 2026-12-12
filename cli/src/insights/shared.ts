import {
  resolveBudgetPlanWindow,
  type BudgetPlanWindow,
  type DatedBudgetDefinition,
  type ReportWindow,
  type ReportWindowInput,
  type ScopedReportDataset,
  recurringEquivalentCentavos,
  subscriptionDailyRateCentavos,
  totalSubscriptionEquivalents,
  type SubscriptionEstimateCycle,
} from '@shikin/finance-core'
import { readBudgetSpending } from '../reporting-read.js'
import { readCurrentAmounts, readCurrentAmountsWithUnknown, sumCentavos } from '../dated-read.js'
import { transaction } from '../database.js'
import { getCurrencySettings } from '../fx-service.js'
import {
  budgetReportScope,
  loadBudgetRevisionsByBudget,
  loadScopedDataset,
  scopedActual,
} from '../scoped-report-read.js'
import dayjs from 'dayjs'
import weekOfYear from 'dayjs/plugin/weekOfYear.js'
import { query } from '../database.js'
import { generateId } from '../ulid.js'
import { fromCentavos, formatMoney } from '../money.js'
import { noteExists, writeNote } from '../notebook.js'
export {
  ACTION_TO_TIP,
  EDUCATION_TIPS,
  getDailyEducationTip,
  type EducationTip,
  type EducationTopic,
} from './education-content.js'

dayjs.extend(weekOfYear)

export { dayjs, query, generateId, formatMoney, noteExists, writeNote }

export type RecapType = 'weekly' | 'monthly'
export type HealthTrend = 'improving' | 'declining' | 'stable'
type HealthGrade = 'A' | 'B' | 'C' | 'D' | 'F'
export type AnomalySeverity = 'low' | 'medium' | 'high'
export type AnomalyType =
  | 'unusual_amount'
  | 'duplicate_charge'
  | 'spending_spike'
  | 'subscription_price_change'
  | 'large_transaction'

export type SubscriptionRow = {
  id: string
  name: string
  amount: number
  currency: string
  billing_cycle: SubscriptionEstimateCycle
  next_billing_date: string
  is_active: number
  category_name: string | null
  account_name: string | null
}

export type AnomalyTransactionRow = {
  id: string
  description: string
  amount: number
  currency: string
  date: string
  category_id: string | null
  category_name: string | null
  type: string
}

export type RecapHighlight = {
  label: string
  value: string
  change?: string
}

export type RecapRecord = {
  id: string
  type: RecapType
  period_start: string
  period_end: string
  title: string
  summary: string
  highlights: RecapHighlight[]
  generated_at: string
  basis: 'gross_cashflow'
  currencies: string[]
  currencyScope: 'all'
}

type BudgetScoreRow = DatedBudgetDefinition & {
  name: string
  id: string
}

export type HealthSubscore = {
  name: string
  score: number
  weight: number
  description: string
  tip: string
}

export function toDisplayAmount(centavos: number): number {
  return Math.round(fromCentavos(centavos) * 100) / 100
}

function scoreToGrade(score: number): HealthGrade {
  if (score >= 90) return 'A'
  if (score >= 80) return 'B'
  if (score >= 65) return 'C'
  if (score >= 50) return 'D'
  return 'F'
}

export function percentageChange(current: number, previous: number): string {
  if (previous === 0) return current > 0 ? '+100%' : '0%'
  const pct = Math.round(((current - previous) / previous) * 100)
  return pct >= 0 ? `+${pct}%` : `${pct}%`
}

export function calculateStdDev(values: number[]): { mean: number; stdDev: number } {
  if (values.length < 3) {
    return { mean: 0, stdDev: 0 }
  }

  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  return { mean, stdDev: Math.sqrt(variance) }
}

type SubscriptionCostRow = Pick<SubscriptionRow, 'amount' | 'billing_cycle'>

/** A subscription the finance-core rule rejects (for example a negative stored amount). */
export const INVALID_SUBSCRIPTION_ESTIMATE = 'invalid_subscription_estimate' as const

/** finance-core's per-row rule at the display boundary: whole centavos as decimals.
 * A row the rule rejects is unknown (null), never 0. */
export function subscriptionEquivalentAmounts(row: SubscriptionCostRow) {
  try {
    const equivalent = recurringEquivalentCentavos(row.amount, row.billing_cycle, 'subscription')
    return {
      monthlyAmount: fromCentavos(equivalent.monthlyCentavos),
      yearlyAmount: fromCentavos(equivalent.yearlyCentavos),
    }
  } catch {
    return { monthlyAmount: null, yearlyAmount: null }
  }
}

/** finance-core's totals policy for rows in one currency; null if any row is rejected. */
function subscriptionTotalCentavos(rows: readonly SubscriptionCostRow[]) {
  try {
    return totalSubscriptionEquivalents(
      rows.map((row) => ({ amountCentavos: row.amount, cycle: row.billing_cycle }))
    )
  } catch {
    return null
  }
}

/** finance-core's totals policy for rows in one currency, as decimals; unknown if any row is rejected. */
export function subscriptionTotalAmounts(rows: readonly SubscriptionCostRow[]) {
  const totals = subscriptionTotalCentavos(rows)
  return {
    monthlyTotal: totals && fromCentavos(totals.monthlyCentavos),
    yearlyTotal: totals && fromCentavos(totals.yearlyCentavos),
  }
}

/** Native totals per currency (centavos, and decimals for display); callers pass only active
 * subscriptions. A currency with a rejected row has unknown totals, never 0. */
export function summarizeCurrencyTotals(
  rows: ReadonlyArray<SubscriptionCostRow & { currency: string }>
) {
  const centavosByCurrency = [...new Set(rows.map((row) => row.currency))]
    .sort((a, b) => a.localeCompare(b))
    .map((currency) => ({
      currency,
      totals: subscriptionTotalCentavos(rows.filter((row) => row.currency === currency)),
    }))
  const totalsByCurrency = centavosByCurrency.map(({ currency, totals }) =>
    totals === null
      ? {
          currency,
          monthlyTotal: null,
          yearlyTotal: null,
          reason: INVALID_SUBSCRIPTION_ESTIMATE,
        }
      : {
          currency,
          monthlyTotal: fromCentavos(totals.monthlyCentavos),
          yearlyTotal: fromCentavos(totals.yearlyCentavos),
        }
  )

  const isSingleCurrency = totalsByCurrency.length === 1

  return {
    centavosByCurrency,
    totalsByCurrency,
    complete: totalsByCurrency.every((totals) => totals.monthlyTotal !== null),
    isSingleCurrency,
    singleCurrency: isSingleCurrency ? (totalsByCurrency[0]?.currency ?? null) : null,
    monthlyTotal: isSingleCurrency ? (totalsByCurrency[0]?.monthlyTotal ?? null) : null,
    yearlyTotal: isSingleCurrency ? (totalsByCurrency[0]?.yearlyTotal ?? null) : null,
  }
}

export function uniqueCurrencies(...groups: Array<Array<{ currency: string }>>): string[] {
  return [
    ...new Set(groups.flatMap((group) => group.map((row) => row.currency).filter(Boolean))),
  ].sort((a, b) => a.localeCompare(b))
}

export function buildCashFlowForecast(
  currentBalance: number,
  avgDailyIncome: number,
  avgDailyExpense: number,
  dailySubscriptionCost: number,
  boundedDays: number
) {
  const effectiveDailyExpense = Math.max(avgDailyExpense, dailySubscriptionCost)
  const projectedNet = avgDailyIncome - effectiveDailyExpense
  const optimisticNet = avgDailyIncome - effectiveDailyExpense * 0.8
  const pessimisticNet = avgDailyIncome - effectiveDailyExpense * 1.2

  const points: Array<{
    date: string
    projected: number
    optimistic: number
    pessimistic: number
  }> = []
  let projectedBalance = currentBalance
  let optimisticBalance = currentBalance
  let pessimisticBalance = currentBalance
  let minBalance = { date: dayjs().format('YYYY-MM-DD'), amount: currentBalance }
  const dangerDates: string[] = []

  for (let offset = 0; offset <= boundedDays; offset += 1) {
    const date = dayjs().add(offset, 'day').format('YYYY-MM-DD')
    if (offset > 0) {
      projectedBalance += projectedNet
      optimisticBalance += optimisticNet
      pessimisticBalance += pessimisticNet
    }

    points.push({
      date,
      projected: toDisplayAmount(Math.round(projectedBalance)),
      optimistic: toDisplayAmount(Math.round(optimisticBalance)),
      pessimistic: toDisplayAmount(Math.round(pessimisticBalance)),
    })

    if (projectedBalance < minBalance.amount) {
      minBalance = { date, amount: Math.round(projectedBalance) }
    }
    if (projectedBalance < 0) {
      dangerDates.push(date)
    }
  }

  return {
    currentBalance: toDisplayAmount(currentBalance),
    dailyBurnRate: toDisplayAmount(Math.round(effectiveDailyExpense)),
    dailyIncome: toDisplayAmount(Math.round(avgDailyIncome)),
    minBalance: {
      date: minBalance.date,
      amount: toDisplayAmount(minBalance.amount),
    },
    dangerDates,
    points,
  }
}

export function createSavingsRateSubscore(
  monthlyIncome: number,
  monthlyExpenses: number
): HealthSubscore {
  let score = 0
  let tip = 'Start tracking your income to unlock savings insights'
  if (monthlyIncome > 0) {
    const rate = (monthlyIncome - monthlyExpenses) / monthlyIncome
    if (rate >= 0.2) {
      score = 100
      tip = 'Your savings rate is excellent.'
    } else if (rate >= 0.1) {
      score = 70
      tip = 'A small spending cut could move your savings rate above 20%.'
    } else if (rate >= 0) {
      score = 40
      tip = 'Look for one recurring expense to reduce.'
    } else {
      score = 0
      tip = 'Spending exceeds income this month. Review recent expenses first.'
    }
  }

  return {
    name: 'Savings Rate',
    score,
    weight: 0.25,
    description:
      monthlyIncome > 0
        ? `Current savings rate: ${Math.round(((monthlyIncome - monthlyExpenses) / monthlyIncome) * 100)}%`
        : 'Current savings rate: N/A',
    tip,
  }
}

/** Compare in the dated plan currency; the optional main view never decides adherence. */
function readInsightBudgetComparison(
  id: string,
  planWindow: BudgetPlanWindow,
  dataset: ScopedReportDataset,
  mainCurrency: string | null,
  isMonthlyRecap: boolean
) {
  const { definition: budget, comparison, window, limitCentavos, limitSource } = planWindow
  const incompatibleReason =
    isMonthlyRecap && budget.period !== 'monthly' ? 'plan_period_mismatch' : comparison.reason
  const scope = budgetReportScope(budget)
  const native = incompatibleReason
    ? null
    : scopedActual({
        dataset,
        scope,
        currency: budget.currency,
        basis: budget.basis,
        window,
        groupBy: 'none',
      })
  const issue = native?.budgetUsage.issues[0]
  const reason =
    incompatibleReason ??
    (issue?.code === 'fx' ? 'budget_currency_conversion_required' : issue?.code)
  const total = native?.budgetUsage.amountCentavos ?? null
  const plan = readCurrentAmounts(
    [{ id, amountCentavos: budget.amount, currency: budget.currency }],
    mainCurrency
  )

  // Gross category-only plans already expose converted cash-flow provenance. Keep that
  // presentation when it agrees with canonical scoped usage, not as a second decision rule.
  const normalized = native?.scope
  const legacyShape =
    budget.basis === 'gross_cashflow' &&
    normalized &&
    normalized.categoryIds.length === (budget.category_id ? 1 : 0) &&
    (!budget.category_id || normalized.categoryIds[0] === budget.category_id) &&
    !normalized.excludeCategoryIds.length &&
    !normalized.accountIds.length &&
    !normalized.excludeAccountIds.length &&
    !normalized.tags.length &&
    !normalized.excludeTags.length
  const evidence = (result: NonNullable<typeof native>) => {
    if (legacyShape) {
      const legacy = readBudgetSpending(
        budget.category_id,
        window.start,
        window.end,
        result.currency
      )
      if (
        'report' in legacy &&
        (legacy.success
          ? legacy.total === result.budgetUsage.amountCentavos
          : result.budgetUsage.issues.length > 0 &&
            result.budgetUsage.issues.every((item) => item.code === 'fx'))
      )
        return legacy.report
    }
    return result
  }
  const report = native ? evidence(native) : null
  const main =
    !native || !mainCurrency
      ? null
      : mainCurrency === budget.currency
        ? native
        : scopedActual({
            dataset,
            scope,
            currency: mainCurrency,
            basis: budget.basis,
            window,
            groupBy: 'none',
          })
  const mainSpending = !main ? null : main === native ? report : evidence(main)
  const mainTotal = main?.budgetUsage.amountCentavos ?? null
  const complete = plan.totalCentavos !== null && mainTotal !== null
  return {
    id,
    currency: budget.currency,
    budgetCentavos: budget.amount,
    limitSource,
    spending:
      total !== null
        ? { success: true as const, currency: budget.currency, total, report }
        : {
            success: false as const,
            complete: false as const,
            basis: budget.basis,
            reason,
            currency: budget.currency,
            report,
            message: incompatibleReason
              ? 'This recap window is not comparable with the plan period.'
              : reason === 'budget_currency_conversion_required'
                ? 'Budget spending is incomplete: direct dated rates into the original plan currency are required.'
                : `Budget spending is incomplete: ${issue?.message}`,
          },
    isOverBudget: total === null || limitCentavos === null ? null : total > limitCentavos,
    mainComparison: {
      complete,
      toCurrency: plan.toCurrency,
      policy: 'in_force_plan_today_rate_vs_transaction_date_spending' as const,
      plan,
      spending: mainSpending,
      remainingCentavos: complete ? sumCentavos([plan.totalCentavos!, -mainTotal!]) : null,
    },
  }
}

export function readInsightBudgetComparisons(asOf: string, recapWindow?: ReportWindow) {
  return transaction(() => {
    const budgets = query<BudgetScoreRow>(
      'SELECT id, name, amount, currency, category_id, period, basis, scope_json FROM budgets WHERE is_active = 1'
    )
    if (!budgets.length) return []
    const dataset = loadScopedDataset()
    const { mainCurrency } = getCurrencySettings()
    const revisions = loadBudgetRevisionsByBudget(budgets.map(({ id }) => id))
    const now = new Date()
    const window: ReportWindowInput = recapWindow
      ? {
          now,
          asOf: recapWindow.asOf,
          period: recapWindow.period,
          start: recapWindow.requested.start ?? undefined,
          end: recapWindow.requested.end ?? undefined,
          through: recapWindow.through,
          timeZone: recapWindow.timeZone,
          weekStartsOn: recapWindow.weekStartsOn,
        }
      : { asOf, now }
    return budgets.map((budget) => {
      const plan = resolveBudgetPlanWindow({
        budget,
        revisions: revisions.get(budget.id) ?? [],
        window,
      })
      return {
        ...(recapWindow ? { name: budget.name } : {}),
        ...readInsightBudgetComparison(
          budget.id,
          plan,
          dataset,
          mainCurrency,
          recapWindow !== undefined
        ),
      }
    })
  })
}

/** Current subscription estimates convert each bill once, before cycle normalization. */
export function readSubscriptionEstimate(
  rows: Pick<SubscriptionRow, 'id' | 'amount' | 'currency' | 'billing_cycle'>[]
) {
  const conversion = readCurrentAmountsWithUnknown(
    rows.map((row) => ({ id: row.id, amountCentavos: row.amount, currency: row.currency }))
  )
  const convertedById = new Map(conversion.converted.map((item) => [item.id, item]))
  const known: SubscriptionCostRow[] = []
  const invalidSubscriptionIds: string[] = []
  const estimates = rows.map((row) => {
    const converted = convertedById.get(row.id)
    const amount = converted?.amountCentavos ?? null
    const equivalent =
      amount === null
        ? { monthlyAmount: null, yearlyAmount: null }
        : subscriptionEquivalentAmounts({ amount, billing_cycle: row.billing_cycle })
    let dailyCostCentavos: number | null = null
    if (amount !== null && equivalent.monthlyAmount === null) invalidSubscriptionIds.push(row.id)
    else if (amount !== null) {
      known.push({ amount, billing_cycle: row.billing_cycle })
      dailyCostCentavos = subscriptionDailyRateCentavos(amount, row.billing_cycle)
    }
    return {
      id: row.id,
      billingCycle: row.billing_cycle,
      amountCentavos: amount,
      ...equivalent,
      dailyCostCentavos,
    }
  })
  const knownTotals =
    conversion.toCurrency === null
      ? null
      : totalSubscriptionEquivalents(
          known.map((row) => ({ amountCentavos: row.amount, cycle: row.billing_cycle }))
        )
  const invalid = invalidSubscriptionIds.length > 0
  const complete = conversion.complete && !invalid
  return {
    ...conversion,
    complete,
    reason: conversion.reason ?? (invalid ? INVALID_SUBSCRIPTION_ESTIMATE : null),
    ...(invalid ? { invalidSubscriptionIds } : {}),
    policy: 'planning_estimate_today' as const,
    estimates,
    monthlyTotal: complete && knownTotals ? fromCentavos(knownTotals.monthlyCentavos) : null,
    yearlyTotal: complete && knownTotals ? fromCentavos(knownTotals.yearlyCentavos) : null,
    knownMonthlyTotal: knownTotals ? fromCentavos(knownTotals.monthlyCentavos) : null,
    knownYearlyTotal: knownTotals ? fromCentavos(knownTotals.yearlyCentavos) : null,
    dailyCostCentavos: complete && knownTotals ? knownTotals.dailyRateCentavos : null,
  }
}

export function createBudgetAdherenceSubscore(
  comparisons: readonly {
    isOverBudget: boolean | null
    spending: { success: true } | { success: false; message: string }
  }[]
): HealthSubscore {
  if (comparisons.length === 0) {
    return {
      name: 'Budget Adherence',
      score: 50,
      weight: 0.2,
      description: 'No active budgets set',
      tip: 'Create budgets for your top spending categories.',
    }
  }

  let withinCount = 0
  for (const { spending, isOverBudget } of comparisons) {
    if (!spending.success) {
      return {
        name: 'Budget Adherence',
        score: 0,
        weight: 0,
        description: spending.message,
        tip: 'Resolve incomplete budget reporting before using this subscore.',
      }
    }
    if (isOverBudget === false) withinCount += 1
  }

  const overCount = comparisons.length - withinCount
  const score = Math.round((withinCount / comparisons.length) * 100)
  return {
    name: 'Budget Adherence',
    score,
    weight: 0.2,
    description: `${withinCount} of ${comparisons.length} budgets within limit`,
    tip:
      score === 100
        ? 'All budgets are on track.'
        : `Focus on the ${overCount} over-budget categor${overCount === 1 ? 'y' : 'ies'}.`,
  }
}

export function createDebtToIncomeSubscore(
  monthlyIncome: number,
  debtBalance: number
): HealthSubscore {
  if (monthlyIncome <= 0) {
    return {
      name: 'Debt-to-Income',
      score: debtBalance === 0 ? 100 : 20,
      weight: 0.2,
      description: debtBalance === 0 ? 'No credit card debt' : 'Track income to measure debt ratio',
      tip:
        debtBalance === 0 ? 'No credit card debt.' : 'Track income so debt ratios are meaningful.',
    }
  }

  const ratio = debtBalance / monthlyIncome
  return {
    name: 'Debt-to-Income',
    score: ratio < 0.1 ? 100 : ratio <= 0.3 ? 60 : 20,
    weight: 0.2,
    description: `Debt ratio: ${Math.round(ratio * 100)}%`,
    tip:
      ratio < 0.1
        ? 'Your debt-to-income ratio is healthy.'
        : ratio <= 0.3
          ? 'Reducing card balances would improve this score.'
          : 'High revolving balances should be a priority.',
  }
}

export function createEmergencyFundSubscore(
  savingsBalance: number,
  trailingThreeMonthExpenses: number,
  /** Null only for an empty ledger, whose savings balance is zero. */
  currency: string | null
): HealthSubscore {
  const avgMonthlyExpenses = trailingThreeMonthExpenses / 3
  if (avgMonthlyExpenses <= 0) {
    return {
      name: 'Emergency Fund',
      score: savingsBalance > 0 ? 75 : 50,
      weight: 0.2,
      description:
        savingsBalance > 0 && currency !== null
          ? `Savings: ${formatMoney(savingsBalance, currency)}`
          : 'No savings accounts found',
      tip:
        savingsBalance > 0
          ? 'Track expenses to measure emergency-fund coverage.'
          : 'Open a savings account and start building a safety net.',
    }
  }

  const target = avgMonthlyExpenses * 3
  const coverage = savingsBalance / target
  const score = Math.min(100, Math.round(coverage * 100))
  return {
    name: 'Emergency Fund',
    score,
    weight: 0.2,
    description: `Covers ${(savingsBalance / avgMonthlyExpenses).toFixed(1)} months of expenses`,
    tip:
      score >= 100
        ? 'Emergency fund target is covered.'
        : `Aim for 3 months of expenses; you are ${Math.round(coverage * 100)}% there.`,
  }
}

export function createSpendingConsistencySubscore(monthlyExpenseTotals: number[]): HealthSubscore {
  const nonZeroMonths = monthlyExpenseTotals.filter((value) => value > 0)
  if (nonZeroMonths.length < 2) {
    return {
      name: 'Spending Consistency',
      score: 50,
      weight: 0.15,
      description: 'Not enough data yet',
      tip: 'Keep tracking expenses to unlock consistency insights.',
    }
  }

  const mean = nonZeroMonths.reduce((sum, value) => sum + value, 0) / nonZeroMonths.length
  const variance =
    nonZeroMonths.reduce((sum, value) => sum + (value - mean) ** 2, 0) / nonZeroMonths.length
  const cv = mean > 0 ? Math.sqrt(variance) / mean : 0
  const score = cv <= 0.1 ? 100 : cv <= 0.25 ? 80 : cv <= 0.4 ? 60 : cv <= 0.6 ? 40 : 20

  return {
    name: 'Spending Consistency',
    score,
    weight: 0.15,
    description: `Variation: ${Math.round(cv * 100)}% across ${nonZeroMonths.length} months`,
    tip:
      score >= 80
        ? 'Spending patterns are steady.'
        : 'Large month-to-month swings make budgeting harder.',
  }
}

export function summarizeHealthScores(subscores: HealthSubscore[]) {
  const totalWeight = subscores.reduce((sum, score) => sum + score.weight, 0)
  const overall =
    totalWeight > 0
      ? Math.round(
          subscores.reduce((sum, score) => sum + score.score * score.weight, 0) / totalWeight
        )
      : 0
  const tips = [...subscores]
    .sort((a, b) => a.score - b.score)
    .filter((score) => score.score < 100)
    .slice(0, 3)
    .map((score) => score.tip)

  return {
    overall,
    grade: scoreToGrade(overall),
    tips: tips.length > 0 ? tips : ['Your finances are looking strong across the board.'],
  }
}

export function buildRecapRecord(
  type: RecapType,
  start: string,
  end: string,
  title: string,
  summary: string,
  highlights: RecapHighlight[],
  currencies: string[]
): RecapRecord {
  return {
    id: generateId(),
    basis: 'gross_cashflow',
    currencyScope: 'all',
    currencies: [...currencies].sort(),
    type,
    period_start: start,
    period_end: end,
    title,
    summary,
    highlights,
    generated_at: new Date().toISOString(),
  }
}
