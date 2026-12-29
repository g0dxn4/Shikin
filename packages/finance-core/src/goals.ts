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
  // Round the exact fraction once. Floating point can put 29/200 just below 14.5%.
  const denominator = BigInt(target)
  return Number((BigInt(current) * 100n + denominator / 2n) / denominator)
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
