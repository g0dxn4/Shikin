import dayjs, { type Dayjs } from 'dayjs'

/** Chart ranges offered by the Accounts page; six months matches account-store `loadBalanceHistory`. */
export const ACCOUNT_HISTORY_RANGES = ['3m', '6m', '1y'] as const
export type AccountHistoryRange = (typeof ACCOUNT_HISTORY_RANGES)[number]

const RANGE_MONTHS: Record<AccountHistoryRange, number> = { '3m': 3, '6m': 6, '1y': 12 }

export type AccountHistoryPoint = {
  date: string
  balance: number
}

export type AccountHistoryRow = {
  account_id: string
  date: string
  balance: number
}

export function accountHistoryWindowStart(
  now: Dayjs = dayjs(),
  range: AccountHistoryRange = '6m'
): string {
  return now.subtract(RANGE_MONTHS[range], 'month').format('YYYY-MM-DD')
}

/**
 * One read-only SELECT for every visible account. Uses `$n` positional params in textual order
 * (the browser data server binds them as `?`), so the window start is bound twice.
 *
 * Per account it returns every record on or after `startDate` plus the latest record before it
 * (the carry-in), which is the evidence of the balance at the window start. It does not append
 * the current balance or invent daily points.
 */
export function buildAccountHistoryBatchQuery(
  accountIds: readonly string[],
  startDate: string
): { sql: string; params: unknown[] } | null {
  const ids = [...new Set(accountIds.map((id) => id.trim()).filter(Boolean))].sort()
  if (ids.length === 0 || !startDate) return null
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(', ')
  const since = `$${ids.length + 1}`
  const before = `$${ids.length + 2}`
  return {
    sql: `SELECT h.account_id, h.date, h.balance FROM account_balance_history h WHERE h.account_id IN (${placeholders}) AND (h.date >= ${since} OR h.date = (SELECT MAX(p.date) FROM account_balance_history p WHERE p.account_id = h.account_id AND p.date < ${before})) ORDER BY h.account_id ASC, h.date ASC`,
    params: [...ids, startDate, startDate],
  }
}

/**
 * Groups rows per account in date order. A record with no date or a balance that is not safe
 * integer centavos stays in its account's series as an unusable point (`balance: NaN`), so every
 * reader reports that account's history as unavailable instead of carrying the previous balance
 * across it.
 */
export function groupAccountHistoryRows(
  rows: readonly AccountHistoryRow[]
): Map<string, AccountHistoryPoint[]> {
  const grouped = new Map<string, AccountHistoryPoint[]>()
  for (const row of rows) {
    if (!row?.account_id) continue
    const date = typeof row.date === 'string' ? row.date : ''
    const series = grouped.get(row.account_id) ?? []
    series.push({
      date,
      balance: date && Number.isSafeInteger(row.balance) ? row.balance : Number.NaN,
    })
    grouped.set(row.account_id, series)
  }
  for (const series of grouped.values()) {
    series.sort((a, b) => a.date.localeCompare(b.date))
  }
  return grouped
}

/**
 * Records dated on or after the window start: the carry-in is evidence, not a point in the window.
 * An unusable record anywhere keeps the whole series, so the chart rejects it rather than drawing
 * a line through it.
 */
export function accountHistoryInWindow(
  points: readonly AccountHistoryPoint[],
  windowStart: string | null
): readonly AccountHistoryPoint[] {
  if (!windowStart || points.some((point) => !Number.isSafeInteger(point.balance))) return points
  const first = points.findIndex((point) => point.date >= windowStart)
  if (first === 0) return points
  return first < 0 ? [] : points.slice(first)
}

/**
 * Date-tick budget for the account plot box, not the viewport.
 * A 320px phone plot is about 286px wide and must use 2 ticks so the last two
 * labels cannot overlap. A 375px phone plot is about 341px and uses 3.
 * Desktop plots use up to 5; the chart drops that if measured labels collide.
 */
export function accountHistoryMaxDateTicks(plotWidth: number): 2 | 3 | 5 {
  if (!Number.isFinite(plotWidth) || plotWidth < 310) return 2
  if (plotWidth < 420) return 3
  return 5
}
