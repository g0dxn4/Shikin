const CENTAVO_DECIMAL_PLACES = 2

export type DecimalCentavosResult =
  | { ok: true; centavos: number }
  | { ok: false; reason: 'invalid_decimal' | 'excess_precision' | 'unsafe_centavos' }

/** Parses a signed, ungrouped, dot-decimal token without first rounding to major units. */
export function parseDecimalCentavos(token: string): DecimalCentavosResult {
  const match = /^([+-]?)(?=\d|\.\d)(\d*)(?:\.(\d*))?$/.exec(token)
  if (!match) return { ok: false, reason: 'invalid_decimal' }
  const [, sign, whole, fraction = ''] = match
  if (fraction.length > CENTAVO_DECIMAL_PLACES) {
    return { ok: false, reason: 'excess_precision' }
  }

  const centavos = Number(whole + fraction.padEnd(CENTAVO_DECIMAL_PLACES, '0'))
  if (!Number.isSafeInteger(centavos)) return { ok: false, reason: 'unsafe_centavos' }
  return { ok: true, centavos: sign === '-' && centavos !== 0 ? -centavos : centavos }
}
