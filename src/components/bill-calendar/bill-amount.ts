import { formatMoney, fromCentavos } from '@/lib/money'

export function billCurrency(stored: string | null | undefined): string | null {
  const code = stored?.trim().toUpperCase()
  return code && /^[A-Z0-9]{2,10}$/.test(code) ? code : null
}

/** Ledger amounts are centavos even when the denomination is not an Intl currency. */
export function formatBillAmount(amount: number, currency: string, locale: string = 'en-US') {
  if (/^[A-Z]{3}$/.test(currency)) return formatMoney(amount, currency, locale)
  const decimal = fromCentavos(amount).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${decimal} ${currency}`
}
