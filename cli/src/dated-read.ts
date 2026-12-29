import dayjs from 'dayjs'
import { sumGoalCentavos } from '@shikin/finance-core'
import {
  assertFxDate,
  convertDatedAmounts,
  FX_CURRENCIES,
  type DatedAmount,
} from '@shikin/finance-core/fx'
import { getCurrencySettings, listExchangeRates } from './fx-service.js'

export type MainCurrencyUnconfigured = {
  success: false
  complete: false
  reason: 'main_currency_unconfigured'
  message: string
}

/** The single refusal shape for writes that need a main currency the ledger has not configured. */
function mainCurrencyUnconfigured(message: string): MainCurrencyUnconfigured {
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
  const totals = []
  for (const currency of [...new Set(goals.map((goal) => goal.currency))].sort()) {
    const amounts = sumGoalCentavos(goals.filter((goal) => goal.currency === currency))
    if (!amounts) return null
    totals.push({ currency, ...amounts })
  }
  return totals
}

const fxCurrencies = new Set<string>(FX_CURRENCIES)

/** Convert eligible rows individually. Ledger codes outside the manual FX list still
 * carry native amounts, while a missing currency cannot be grouped with any other row. */
export function readDatedAmounts(
  rows: readonly DatedAmount[],
  targetCurrency: string | null = getCurrencySettings().mainCurrency
) {
  const supported = rows.filter((row) => fxCurrencies.has(row.currency))
  const result =
    targetCurrency === null
      ? null
      : convertDatedAmounts(supported, targetCurrency, listExchangeRates())
  if (result && supported.length === rows.length)
    return { ...result, reason: result.complete ? null : 'missing_direct_rate' }

  // The core only sees the supported subset. Check identities across the whole input.
  const ids = new Set<string>()
  const native = new Map<string, number[]>()
  const unknownCurrencyIds: string[] = []
  const unsupportedCurrencyIds: string[] = []
  for (const row of rows) {
    if (!row.id || ids.has(row.id)) throw new Error('Duplicate or empty amount ID')
    ids.add(row.id)
    if (!fxCurrencies.has(row.currency)) {
      assertFxDate(row.date)
      if (!row.currency) {
        if (!Number.isSafeInteger(row.amountCentavos)) throw new RangeError('Unsafe centavo amount')
        unknownCurrencyIds.push(row.id)
        continue
      }
      unsupportedCurrencyIds.push(row.id)
    }
    const amounts = native.get(row.currency) ?? []
    amounts.push(row.amountCentavos)
    native.set(row.currency, amounts)
  }

  return {
    complete: false as const,
    reason: !result
      ? 'main_currency_unconfigured'
      : !result.complete
        ? 'missing_direct_rate'
        : unknownCurrencyIds.length
          ? 'unknown_currency'
          : 'unsupported_currency',
    toCurrency: targetCurrency,
    totalCentavos: null,
    knownTotalCentavos: result?.knownTotalCentavos ?? null,
    nativeTotals: [...native.keys()].sort().map((currency) => ({
      currency,
      amountCentavos: sumCentavos(native.get(currency)!),
    })),
    unresolvedIds: result
      ? [...result.unresolvedIds, ...unknownCurrencyIds, ...unsupportedCurrencyIds].sort()
      : [...ids].sort(),
    converted: result?.converted ?? [],
    ...(supported.length === rows.length
      ? {}
      : {
          unknownCurrencyIds: unknownCurrencyIds.sort(),
          unsupportedCurrencyIds: unsupportedCurrencyIds.sort(),
        }),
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
  return readCurrentAmounts(
    rows.map((row) => ({ ...row, currency: row.currency?.trim().toUpperCase() ?? '' })),
    targetCurrency
  )
}
