/**
 * A figure carries one visible currency marker. When the formatter wrote only a symbol ($, €,
 * MX$) rather than the code, the code follows as screen-reader text so the denomination stays
 * unambiguous; a code the formatter already wrote (Spanish, asset codes) is never repeated.
 */
export function AssistiveCurrencyCode({
  formatted,
  currency,
}: {
  formatted: string
  currency: string
}) {
  return formatted.includes(currency) ? null : <span className="sr-only">{currency}</span>
}
