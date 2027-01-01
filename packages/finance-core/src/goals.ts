import { isRealCalendarDate } from './transaction-write-policy.js'
import { centavoPercent } from './decimal-money.js'

/** Progress of one goal. Aggregate funding ratios have different semantics. */
export function goalProgressPercent(current: number, target: number): number {
  if (target <= 0 || current <= 0) return 0
  if (current >= target) return 100
  return Math.min(99, goalFundingPercent(current, target))
}

/** Aggregate funding can exceed 100%. Only individual goals use a completion cap. */
export function goalFundingPercent(current: number, target: number): number {
  if (target <= 0 || current <= 0) return 0
  // Legacy fractional rows still need a renderable progress indicator.
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(target))
    return Math.round((current / target) * 100)
  return centavoPercent(current, target)
}

/** Sum goals in one recorded currency. Nonnegative amounts can never cancel an overflow. */
export function sumGoalCentavos(
  rows: readonly { target_amount: number; current_amount: number }[]
) {
  let targetCentavos = 0
  let savedCentavos = 0
  for (const { target_amount, current_amount } of rows) {
    if (
      !Number.isSafeInteger(target_amount) ||
      target_amount <= 0 ||
      !Number.isSafeInteger(current_amount) ||
      current_amount < 0
    )
      return null
    targetCentavos += target_amount
    savedCentavos += current_amount
    if (!Number.isSafeInteger(targetCentavos) || !Number.isSafeInteger(savedCentavos)) return null
  }
  return { targetCentavos, savedCentavos }
}

/**
 * Monthly pace in centavos. Anchor the interval on the larger day of the month,
 * clamping at month end as in a calendar month difference. Keep the partial
 * month as a ratio of civil days until rounding the required contribution up.
 */
export function goalMonthlyCentavos(
  current: number,
  target: number,
  today: string,
  deadline: string | null
): number | null {
  if (!deadline || current >= target) return 0
  const remaining = target - current
  if (
    !Number.isSafeInteger(remaining) ||
    !isRealCalendarDate(today) ||
    !isRealCalendarDate(deadline)
  )
    return null
  if (deadline <= today) return remaining

  const start = new Date(today)
  const end = new Date(deadline)
  const months =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth()
  const forward = end.getUTCDate() >= start.getUTCDate()
  const base = forward ? start : end
  const day = Math.max(start.getUTCDate(), end.getUTCDate())
  function anchor(offset: number) {
    const last = new Date(base)
    last.setUTCMonth(base.getUTCMonth() + offset + 1, 0)
    return last.setUTCDate(Math.min(day, last.getUTCDate()))
  }
  const boundary = anchor(0)
  const span = BigInt(boundary - anchor(-1))
  const partial = BigInt(boundary - base.getTime())
  const duration = BigInt(months) * span + (forward ? partial : -partial)
  const pace = Number((BigInt(remaining) * span + duration - 1n) / duration)
  return Number.isSafeInteger(pace) ? pace : null
}
