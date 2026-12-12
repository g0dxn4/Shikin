import { formatNativeMoney } from '@/lib/money'

/**
 * A native amount and the currency label shown beside it. A currency name the locale writes as a
 * separate word ("168,150.00 MXN", "4,628.01 USD", "BTC 123.45") becomes the label, so the code is
 * never repeated; amounts with an attached symbol ("MX$168,150.00") take the ISO code as label.
 * `named` says whether the label came from the locale's own formatting.
 */
export function formatAmountWithLabel(centavos: number, currency: string, locale: string) {
  const formatted = formatNativeMoney(centavos, currency, locale, 'separate')
  const suffixed = /^(.*\d)\s+(\D+)$/u.exec(formatted)
  if (suffixed) return { amount: suffixed[1], label: suffixed[2], named: true }
  const prefixed = /^([-\u2212]?)(\p{L}+)\s+(.*\d.*)$/u.exec(formatted)
  if (prefixed) return { amount: prefixed[1] + prefixed[3], label: prefixed[2], named: true }
  return { amount: formatted, label: currency, named: false }
}

/** The amount and its label as one unbreakable phrase, for plain text and accessible names. */
export function formatAmountText(centavos: number, currency: string, locale: string) {
  const { amount, label } = formatAmountWithLabel(centavos, currency, locale)
  return `${amount}\u00a0${label}`
}
