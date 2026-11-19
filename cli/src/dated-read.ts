import dayjs from 'dayjs'
import { convertDatedAmounts, FX_CURRENCIES, type DatedAmount } from '@shikin/finance-core/fx'
import { getCurrencySettings, listExchangeRates } from './fx-service.js'

export type MainCurrencyUnconfigured = {
  success: false
  complete: false
  reason: 'main_currency_unconfigured'
  message: string
}

/** The single refusal shape for writes that need a main currency the ledger has not configured. */
export function mainCurrencyUnconfigured(message: string): MainCurrencyUnconfigured {
  return {
    success: false as const,
    complete: false as const,
    reason: 'main_currency_unconfigured' as const,
    message,
  }
}

export const mainCurrencySetupNeeded = mainCurrencyUnconfigured(
  'Configure the database main currency before creating a denominated plan.'
)

function createCurrency(explicit: string | null | undefined): string | null {
  return explicit?.trim().toUpperCase() || getCurrencySettings().mainCurrency
}

/** An omitted create currency means the configured main currency; never a USD fallback.
 * `subject` names the record in the refusal, e.g. "account". */
export function resolveCreateCurrency(
  explicit: string | null | undefined,
  subject: string
): { success: true; currency: string } | MainCurrencyUnconfigured {
  const currency = createCurrency(explicit)
  return currency
    ? { success: true, currency }
    : mainCurrencyUnconfigured(
        `No currency was given for the new ${subject} and no main currency is configured. Pass currency explicitly, or set the main currency first (set-main-currency). Nothing was written.`
      )
}

/** Inside the write transaction: the currency planned before it must still resolve the same,
 * so the stored currency and the insert are atomic. Throwing rolls the write back. */
export function confirmCreateCurrency(explicit: string | null | undefined, planned: string) {
  if (createCurrency(explicit) !== planned)
    throw new Error(
      'The main currency changed while this record was being created. Nothing was written; retry.'
    )
}

export function sumCentavos(amounts: readonly number[]): number {
  const total = amounts.reduce((sum, amount) => {
    if (!Number.isSafeInteger(amount)) throw new RangeError('Unsafe centavo amount')
    return sum + BigInt(amount)
  }, 0n)
  const result = Number(total)
  if (!Number.isSafeInteger(result)) throw new RangeError('Unsafe centavo total')
  return result
}

/** Recorded goal target and saved centavos per currency; goals are never added across currencies. */
export function goalTotalsByCurrency(
  goals: readonly { currency: string; target_amount: number; current_amount: number }[]
) {
  return [...new Set(goals.map((goal) => goal.currency))].sort().map((currency) => {
    const rows = goals.filter((goal) => goal.currency === currency)
    return {
      currency,
      targetCentavos: sumCentavos(rows.map((goal) => goal.target_amount)),
      savedCentavos: sumCentavos(rows.map((goal) => goal.current_amount)),
    }
  })
}

/** Never converts a currency aggregate. Callers supply individual source amounts and dates. */
export function readDatedAmounts(
  rows: readonly DatedAmount[],
  targetCurrency: string | null = getCurrencySettings().mainCurrency
) {
  if (targetCurrency !== null) {
    const result = convertDatedAmounts(rows, targetCurrency, listExchangeRates())
    return {
      ...result,
      reason: result.complete ? null : 'missing_direct_rate',
    }
  }
  const currencies = [...new Set(rows.map((row) => row.currency))].sort()
  return {
    complete: false as const,
    reason: 'main_currency_unconfigured' as const,
    toCurrency: null,
    totalCentavos: null,
    knownTotalCentavos: null,
    nativeTotals: currencies.map((currency) => ({
      currency,
      amountCentavos: sumCentavos(
        rows.filter((row) => row.currency === currency).map((row) => row.amountCentavos)
      ),
    })),
    unresolvedIds: rows.map((row) => row.id).sort(),
    converted: [],
  }
}

/** Today's rate is a current valuation/planning estimate, not a future occurrence rate. */
export function readCurrentAmounts(
  rows: readonly Omit<DatedAmount, 'date'>[],
  targetCurrency: string | null = getCurrencySettings().mainCurrency
) {
  const asOfDate = dayjs().format('YYYY-MM-DD')
  return {
    ...readDatedAmounts(
      rows.map((row) => ({ ...row, date: asOfDate })),
      targetCurrency
    ),
    asOfDate,
    policy: 'current_value_today' as const,
  }
}

/** A row without a stored currency stays unresolved and is never relabeled; neither is a
 * code outside the dated-FX vocabulary (for example an asset code). */
export function readCurrentAmountsWithUnknown(
  rows: readonly { id: string; amountCentavos: number; currency: string | null | undefined }[],
  targetCurrency: string | null = getCurrencySettings().mainCurrency
) {
  const supported: Omit<DatedAmount, 'date'>[] = []
  const unknownCurrencyIds: string[] = []
  const unsupportedCurrencyIds: string[] = []
  for (const row of rows) {
    const currency = row.currency?.trim().toUpperCase() ?? ''
    if ((FX_CURRENCIES as readonly string[]).includes(currency))
      supported.push({ id: row.id, amountCentavos: row.amountCentavos, currency })
    else (currency ? unsupportedCurrencyIds : unknownCurrencyIds).push(row.id)
  }
  const result = readCurrentAmounts(supported, targetCurrency)
  // Every currency supported: exactly the readCurrentAmounts shape.
  if (unknownCurrencyIds.length === 0 && unsupportedCurrencyIds.length === 0) return result
  return {
    ...result,
    complete: false as const,
    reason:
      result.reason ?? (unknownCurrencyIds.length ? 'unknown_currency' : 'unsupported_currency'),
    totalCentavos: null,
    unresolvedIds: [
      ...result.unresolvedIds,
      ...unknownCurrencyIds,
      ...unsupportedCurrencyIds,
    ].sort(),
    unknownCurrencyIds: unknownCurrencyIds.sort(),
    unsupportedCurrencyIds: unsupportedCurrencyIds.sort(),
  }
}
