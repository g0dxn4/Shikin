/** Progress of one goal. Aggregate funding ratios have different semantics. */
export function goalProgressPercent(current: number, target: number): number {
  if (target <= 0 || current <= 0) return 0
  if (current >= target) return 100
  return Math.min(Math.round((current / target) * 100), 99)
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
