const ALLOCATION_TYPE_ORDER = [
  'stock',
  'etf',
  'crypto',
  'bond',
  'mutual_fund',
  'cetes',
  'other',
] as const

/** Chart tokens only. Extra types stay token-mixed so series are not one bone wash. */
const ALLOCATION_COLORS: Record<string, string> = {
  stock: 'var(--color-chart-1)',
  etf: 'var(--color-chart-2)',
  crypto: 'var(--color-chart-3)',
  bond: 'var(--color-chart-4)',
  mutual_fund: 'var(--color-chart-5)',
  cetes: 'color-mix(in srgb, var(--color-chart-2) 58%, var(--color-chart-5))',
  other: 'color-mix(in srgb, var(--color-chart-4) 62%, var(--color-chart-1))',
}

export type AllocationSegment = {
  type: string
  amountCentavos: number
  widthPercent: string
  fraction: number
  color: string
}

type CompleteAllocation = {
  currency: string
  totalCentavos: number
  segments: AllocationSegment[]
}

function normalizeCurrency(value: string | null | undefined): string | null {
  const normalized = value?.trim().toUpperCase()
  return normalized ? normalized : null
}

function exactWidthPercent(amountCentavos: number, totalCentavos: number): string | null {
  if (!Number.isSafeInteger(amountCentavos) || !Number.isSafeInteger(totalCentavos)) return null
  if (amountCentavos <= 0 || totalCentavos <= 0 || amountCentavos > totalCentavos) return null
  const percent = (amountCentavos / totalCentavos) * 100
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) return null
  return `${percent}%`
}

function allocationColor(type: string): string {
  return (
    ALLOCATION_COLORS[type] ?? `color-mix(in srgb, var(--color-chart-3) 50%, var(--color-chart-5))`
  )
}

/**
 * Already-converted complete allocation. Refuses a ring when the type parts
 * do not add back to the report total, or when any share would need a floor.
 */
export function buildCompleteAllocation({
  byType,
  currency,
  totalsComplete,
  totalMarketValue,
}: {
  byType: Record<string, { marketValue: number }>
  currency: string | null | undefined
  totalsComplete: boolean
  totalMarketValue: number | null | undefined
}): CompleteAllocation | null {
  const reportCurrency = normalizeCurrency(currency)
  if (
    !totalsComplete ||
    !reportCurrency ||
    totalMarketValue === null ||
    totalMarketValue === undefined
  )
    return null
  if (!Number.isSafeInteger(totalMarketValue) || totalMarketValue <= 0) return null
  const totalCentavos = totalMarketValue

  const entries = Object.entries(byType).filter(([, data]) => data.marketValue !== 0)
  if (entries.length === 0) return null
  if (entries.some(([, data]) => !Number.isSafeInteger(data.marketValue) || data.marketValue < 0)) {
    return null
  }

  const ordered = [...entries].sort(([left], [right]) => {
    const leftIndex = ALLOCATION_TYPE_ORDER.indexOf(left as (typeof ALLOCATION_TYPE_ORDER)[number])
    const rightIndex = ALLOCATION_TYPE_ORDER.indexOf(
      right as (typeof ALLOCATION_TYPE_ORDER)[number]
    )
    const leftRank = leftIndex === -1 ? ALLOCATION_TYPE_ORDER.length : leftIndex
    const rightRank = rightIndex === -1 ? ALLOCATION_TYPE_ORDER.length : rightIndex
    return leftRank - rightRank || left.localeCompare(right)
  })

  let sum = 0
  const segments: AllocationSegment[] = []
  for (const [type, data] of ordered) {
    const widthPercent = exactWidthPercent(data.marketValue, totalCentavos)
    if (!widthPercent) return null
    sum += data.marketValue
    if (!Number.isSafeInteger(sum)) return null
    segments.push({
      type,
      amountCentavos: data.marketValue,
      widthPercent,
      fraction: data.marketValue / totalCentavos,
      color: allocationColor(type),
    })
  }
  if (sum !== totalCentavos) return null
  return { currency: reportCurrency, totalCentavos, segments }
}

/** The holding fields a summary reads. Amounts are integer centavos. */
type SummarizableHolding = {
  id: string
  type: string
  marketValue: number | null
  currentPriceCurrency: string | null
  valuationTargetCurrency: string | null
  convertedMarketValue: number | null
  convertedCostBasis: number | null
  gainLoss: number | null
  valuationComplete: boolean
}

export type HoldingsSummary = {
  mainCurrency: string | null
  /** Native value per quote currency, main currency first. Never added together; null overflowed. */
  byCurrency: Array<{ currency: string; marketValue: number | null }>
  /** Main-currency figures; null unless every holding converts. */
  totalMarketValue: number | null
  totalCostBasis: number | null
  totalGainLoss: number | null
  totalGainLossPercent: number | null
  byType: Record<string, { marketValue: number }>
  totalsComplete: boolean
  gainsComplete: boolean
}

function safeSum(left: number | null, right: number): number | null {
  if (left === null) return null
  const total = left + right
  return Number.isSafeInteger(total) ? total : null
}

/**
 * Totals for a set of holdings. Native amounts stay per currency; main-currency totals need every
 * holding valued and converted, and gains also need every cost basis. Overflow is incomplete.
 */
export function summarizeHoldings(
  holdings: readonly SummarizableHolding[],
  mainCurrency: string | null
): HoldingsSummary {
  const native = new Map<string, number | null>()
  const byType: HoldingsSummary['byType'] = {}
  let totalMarketValue: number | null = 0
  let totalCostBasis: number | null = 0
  let totalsComplete = mainCurrency !== null
  let gainsComplete = totalsComplete

  for (const holding of holdings) {
    if (holding.marketValue !== null && holding.currentPriceCurrency) {
      const currency = holding.currentPriceCurrency
      const subtotal = native.get(currency)
      native.set(currency, safeSum(subtotal === undefined ? 0 : subtotal, holding.marketValue))
    }
    if (holding.valuationTargetCurrency !== mainCurrency) {
      totalsComplete = false
      gainsComplete = false
      continue
    }
    if (!holding.valuationComplete || holding.convertedMarketValue === null) {
      totalsComplete = false
    } else {
      totalMarketValue = safeSum(totalMarketValue, holding.convertedMarketValue)
      const type = (byType[holding.type] ??= { marketValue: 0 })
      type.marketValue += holding.convertedMarketValue
    }
    if (holding.convertedCostBasis === null || holding.gainLoss === null) {
      gainsComplete = false
    } else {
      totalCostBasis = safeSum(totalCostBasis, holding.convertedCostBasis)
    }
  }

  if (totalMarketValue === null) totalsComplete = false
  if (totalCostBasis === null) gainsComplete = false
  const complete = totalsComplete && gainsComplete
  const totalGainLoss =
    complete && totalMarketValue !== null && totalCostBasis !== null
      ? safeSum(totalMarketValue, -totalCostBasis)
      : null
  const byCurrency = [...native]
    .map(([currency, marketValue]) => ({ currency, marketValue }))
    .sort(
      (left, right) =>
        Number(right.currency === mainCurrency) - Number(left.currency === mainCurrency) ||
        left.currency.localeCompare(right.currency)
    )

  return {
    mainCurrency,
    byCurrency,
    totalMarketValue: totalsComplete ? totalMarketValue : null,
    totalCostBasis: complete ? totalCostBasis : null,
    totalGainLoss,
    totalGainLossPercent:
      totalGainLoss === null || totalCostBasis === null
        ? null
        : totalCostBasis !== 0
          ? Math.round((totalGainLoss / Math.abs(totalCostBasis)) * 10000) / 100
          : totalGainLoss === 0
            ? 0
            : null,
    byType,
    totalsComplete,
    gainsComplete: complete,
  }
}

/** Largest main-currency value first; holdings without one follow, in id order. */
export function sortHoldingsByValue<T extends { id: string; convertedMarketValue: number | null }>(
  holdings: readonly T[]
): T[] {
  return [...holdings].sort((left, right) => {
    const a = left.convertedMarketValue
    const b = right.convertedMarketValue
    if (a === null || b === null) {
      if (a !== b) return a === null ? 1 : -1
    } else if (a !== b) {
      return b - a
    }
    return left.id.localeCompare(right.id)
  })
}
