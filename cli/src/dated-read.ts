import dayjs from 'dayjs'
import { convertDatedAmounts, FX_CURRENCIES, type DatedAmount } from '@shikin/finance-core/fx'
import { getCurrencySettings, listExchangeRates } from './fx-service.js'

export const mainCurrencySetupNeeded = {
  success: false as const,
  complete: false as const,
  reason: 'main_currency_unconfigured' as const,
  message: 'Configure the database main currency before creating a denominated plan.',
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
  if (unknownCurrencyIds.length === 0 && unsupportedCurrencyIds.length === 0)
    return { ...result, unknownCurrencyIds, unsupportedCurrencyIds }
  return {
    ...result,
    complete: false as const,
    reason:
      result.reason ?? (unknownCurrencyIds.length ? 'unknown_currency' : 'unsupported_currency'),
    totalCentavos: null,
    unresolvedIds: [...result.unresolvedIds, ...unknownCurrencyIds, ...unsupportedCurrencyIds].sort(),
    unknownCurrencyIds: unknownCurrencyIds.sort(),
    unsupportedCurrencyIds: unsupportedCurrencyIds.sort(),
  }
}
