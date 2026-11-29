import type { ScopedReportResult } from '@shikin/finance-core'

/** Ratio presentation for one plan. Never combine plans, periods, or currencies. */

export type BudgetUsageTone = 'success' | 'warning' | 'destructive' | 'unavailable'

export type BudgetUsageStatus = 'safe' | 'warning' | 'critical' | 'overBudget' | 'unavailable'

export interface BudgetUsageVisualInput {
  percentUsed?: number | null
  comparison?: { limitComparable?: boolean } | null
  result?: { complete?: boolean } | null
}

export interface BudgetUsageVisual {
  filled: boolean
  /** True percent when a ratio may be drawn; otherwise null so the UI shows an em dash. */
  percent: number | null
  /** Stroke length, capped at 100. Null when the ring must stay empty. */
  visualPercent: number | null
  tone: BudgetUsageTone
  status: BudgetUsageStatus
}

export interface BudgetUsageStatusCounts {
  total: number
  over: number
  tight: number
  unavailable: number
}

function finitePercent(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * A filled ring is allowed only for a comparable, complete result with a real percent.
 * Over-100 stays numeric; the stroke caps separately.
 */
export function budgetUsageVisual(input: BudgetUsageVisualInput): BudgetUsageVisual {
  const percentUsed = input.percentUsed
  const filled =
    input.comparison?.limitComparable === true &&
    input.result?.complete === true &&
    finitePercent(percentUsed)

  if (!filled || !finitePercent(percentUsed)) {
    return {
      filled: false,
      percent: null,
      visualPercent: null,
      tone: 'unavailable',
      status: 'unavailable',
    }
  }

  const visualPercent = Math.max(0, Math.min(percentUsed, 100))
  if (percentUsed > 100) {
    return {
      filled: true,
      percent: percentUsed,
      visualPercent,
      tone: 'destructive',
      status: 'overBudget',
    }
  }
  if (percentUsed > 80) {
    return {
      filled: true,
      percent: percentUsed,
      visualPercent,
      tone: 'destructive',
      status: 'critical',
    }
  }
  if (percentUsed > 60) {
    return {
      filled: true,
      percent: percentUsed,
      visualPercent,
      tone: 'warning',
      status: 'warning',
    }
  }
  return {
    filled: true,
    percent: percentUsed,
    visualPercent,
    tone: 'success',
    status: 'safe',
  }
}

/** Counts only. Amounts are intentionally absent so callers cannot present a combined total. */
export function budgetUsageStatusCounts(
  plans: readonly BudgetUsageVisualInput[]
): BudgetUsageStatusCounts {
  const counts: BudgetUsageStatusCounts = { total: plans.length, over: 0, tight: 0, unavailable: 0 }
  for (const plan of plans) {
    const visual = budgetUsageVisual(plan)
    if (visual.status === 'overBudget') counts.over += 1
    else if (visual.status === 'critical') counts.tight += 1
    else if (!visual.filled) counts.unavailable += 1
  }
  return counts
}

const DAY_MS = 86_400_000
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function dayNumber(date: unknown): number | null {
  if (typeof date !== 'string' || !ISO_DATE.test(date)) return null
  const time = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(time) ? time / DAY_MS : null
}

export interface BudgetPaceInput {
  limitCentavos?: number | null
  comparison?: {
    limitComparable?: boolean
    planPeriodStart?: string
    planPeriodEnd?: string
  } | null
  result?: { window?: { end?: string } } | null
}

export interface BudgetPace {
  /** Share of the plan period elapsed through the window end, 0 to 1. */
  fraction: number
  elapsedDays: number
  totalDays: number
  /** Plan days after the window end. */
  daysLeft: number
  /** Even-pace usage through the window end; the same rounding as the KPI guide. */
  paceCentavos: number
}

/** Where an even pace would stand at the window end. Null when the limit is not comparable. */
export function budgetPace(input: BudgetPaceInput): BudgetPace | null {
  const limit = input.limitCentavos
  if (input.comparison?.limitComparable !== true) return null
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit)) return null
  const start = dayNumber(input.comparison.planPeriodStart)
  const end = dayNumber(input.comparison.planPeriodEnd)
  const through = dayNumber(input.result?.window?.end)
  if (start === null || end === null || through === null || end < start) return null
  if (through < start || through > end) return null
  const totalDays = end - start + 1
  const elapsedDays = through - start + 1
  const days = BigInt(totalDays)
  return {
    fraction: elapsedDays / totalDays,
    elapsedDays,
    totalDays,
    daysLeft: end - through,
    paceCentavos: Number((BigInt(limit) * BigInt(elapsedDays) + days / 2n) / days),
  }
}

export interface BudgetContributor {
  transactionId: string
  date: string | null
  /** The plan's measure in its currency, summed over this transaction's selected allocations. */
  centavos: number
}

/**
 * The transactions that used the most of this plan, from its own result: selected allocations,
 * never the full parent amount. Transactions with an unvalued allocation are left out and
 * counted in `unvalued`, so the list never shows a partial amount.
 */
export function largestBudgetContributors(
  result:
    | Pick<ScopedReportResult, 'allocations' | 'contributors' | 'budgetUsage'>
    | null
    | undefined,
  limit = 5
): { rows: BudgetContributor[]; unvalued: number } {
  if (!result?.allocations || !result.contributors || !result.budgetUsage) {
    return { rows: [], unvalued: 0 }
  }
  const { measure } = result.budgetUsage
  const totals = new Map<string, bigint | null>()
  for (const allocation of result.allocations) {
    const value = allocation.amounts[measure]
    const current = totals.get(allocation.transactionId)
    if (current === null) continue
    totals.set(
      allocation.transactionId,
      value === null || !Number.isSafeInteger(value) ? null : (current ?? 0n) + BigInt(value)
    )
  }
  let unvalued = 0
  const rows: BudgetContributor[] = []
  for (const contributor of result.contributors) {
    const total = totals.get(contributor.transactionId)
    if (total === undefined) continue
    if (total === null) {
      unvalued += 1
      continue
    }
    const centavos = Number(total)
    if (centavos > 0 && Number.isSafeInteger(centavos)) {
      rows.push({ transactionId: contributor.transactionId, date: contributor.date, centavos })
    }
  }
  rows.sort((a, b) => b.centavos - a.centavos || (b.date ?? '').localeCompare(a.date ?? ''))
  return { rows: rows.slice(0, limit), unvalued }
}
