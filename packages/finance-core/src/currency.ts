export interface CurrencyAmount {
  currency: string
  amountCentavos: number
}

export interface CurrencyTotal {
  currency: string
  amountCentavos: number
}

/** ISO 4217 codes are three letters; any other stored code (USDT, BTC-like assets) is not a currency to Intl. */
export function isIsoCurrencyCode(code: string): boolean {
  return /^[A-Za-z]{3}$/.test(code)
}

/**
 * Fraction digits to show for an amount stored as integer centavos in an ISO currency. The ledger
 * keeps two decimals whatever the currency, so Intl's own default (0 for JPY) would hide stored
 * value: ¥12.34 must not read ¥12. Whole amounts keep the currency's default; a non-zero
 * remainder always shows at least two digits.
 */
export function moneyFractionDigits(centavos: number, currency: string): number {
  const digits =
    new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  return centavos % 100 !== 0 ? Math.max(digits, 2) : digits
}

/** Aggregate integer centavos before any exchange-rate conversion. */
export function aggregateCentavosByCurrency(
  amounts: ReadonlyArray<CurrencyAmount>
): ReadonlyArray<CurrencyTotal> {
  const totals = new Map<string, number>()
  for (const amount of amounts) {
    const currency = normalizeCurrency(amount.currency)
    assertCentavos(amount.amountCentavos)
    const total = (totals.get(currency) ?? 0) + amount.amountCentavos
    if (!Number.isSafeInteger(total)) {
      throw new RangeError(`Centavo total for ${currency} exceeds the safe integer range`)
    }
    totals.set(currency, total)
  }

  return [...totals.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([currency, amountCentavos]) => ({ currency, amountCentavos }))
}

function normalizeCurrency(value: string): string {
  const normalized = value.trim().toUpperCase()
  if (!normalized) throw new TypeError('currency must not be empty')
  return normalized
}

function assertCentavos(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError('amountCentavos must be a safe integer')
  }
}
