/// <reference lib="es2023.intl" />

/**
 * The one place that decides how the interface language writes numbers, money, percents and
 * dates. Spanish in any region is written the Mexican way ("9,409.60"); every other language keeps
 * the locale it asked for. Money in Spanish always carries its ISO code after the figure
 * ("158,469.18 MXN", "165 k USD"), because Mexican style writes pesos and dollars alike with "$".
 */

const SPANISH_FORMAT_LOCALE = 'es-MX'
const FALLBACK_FORMAT_LOCALE = 'en'
const CODE_SEPARATOR = '\u00a0'

interface LanguageSource {
  language?: string
  resolvedLanguage?: string
}

function primaryLanguage(tag: string): string {
  return tag.split(/[-_]/, 1)[0]!.toLowerCase()
}

function validLocale(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag).length === 1
  } catch {
    return false
  }
}

/**
 * The formatting locale for an interface language: an i18next instance (its shown language and
 * the one the system asked for) or a plain language tag. Formatting a locale again is a no-op.
 */
export function formatLocale(source: LanguageSource | string | null | undefined): string {
  const requested = (typeof source === 'string' ? source : source?.language)?.trim()
  const resolved = typeof source === 'string' ? undefined : source?.resolvedLanguage?.trim()
  const shown = resolved || requested
  if (!shown || !validLocale(shown)) return FALLBACK_FORMAT_LOCALE
  if (primaryLanguage(shown) === 'es') return SPANISH_FORMAT_LOCALE
  // A regional variant of the shown language (en-GB under English) keeps its own conventions.
  if (requested && resolved && validLocale(requested)) {
    if (primaryLanguage(requested) === primaryLanguage(resolved)) return requested
  }
  return shown
}

type PlainNumberFormatOptions = Omit<Intl.NumberFormatOptions, 'style' | 'currencyDisplay'> & {
  style?: 'decimal' | 'percent' | 'unit'
}

/** Numbers and percents in the interface language. Money goes through {@link currencyFormat}. */
export function numberFormat(
  locale: string | undefined,
  options?: PlainNumberFormatOptions
): Intl.NumberFormat {
  return new Intl.NumberFormat(formatLocale(locale), options)
}

/** Dates and times in the interface language. */
export function dateTimeFormat(
  locale: string | undefined,
  options?: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(formatLocale(locale), options)
}

type NumericInput = number | `${number}`

/** The parts of `Intl.NumberFormat` money formatting uses. */
export interface CurrencyFormat {
  format(value: NumericInput): string
  formatToParts(value: NumericInput): Intl.NumberFormatPart[]
  resolvedOptions(): Intl.ResolvedNumberFormatOptions
}

/** `-MXN 1,234.50` as parts becomes `-1,234.50 MXN`: the code leaves its place and closes the figure. */
function codeAfter(parts: Intl.NumberFormatPart[]): Intl.NumberFormatPart[] {
  const index = parts.findIndex((part) => part.type === 'currency')
  if (index === -1) return parts
  const code = parts[index]!
  const spacing = (part: Intl.NumberFormatPart | undefined) =>
    part?.type === 'literal' && part.value.trim() === ''
  const start = spacing(parts[index - 1]) ? index - 1 : index
  const end = spacing(parts[index + 1]) ? index + 2 : index + 1
  return [
    ...parts.slice(0, start),
    ...parts.slice(end),
    { type: 'literal', value: CODE_SEPARATOR },
    code,
  ]
}

/**
 * Money in the interface language. Spanish writes the ISO code after the figure whatever
 * `currencyDisplay` asks for; other languages keep Intl's own currency display.
 */
export function currencyFormat(
  locale: string | undefined,
  currency: string,
  options?: Omit<Intl.NumberFormatOptions, 'style' | 'currency'>
): CurrencyFormat {
  const resolvedLocale = formatLocale(locale)
  // Only Spanish writes the ISO code after the figure instead of a currency symbol.
  if (primaryLanguage(resolvedLocale) !== 'es') {
    return new Intl.NumberFormat(resolvedLocale, { ...options, style: 'currency', currency })
  }
  const format = new Intl.NumberFormat(resolvedLocale, {
    ...options,
    style: 'currency',
    currency,
    currencyDisplay: 'code',
  })
  const formatToParts = (value: NumericInput) => codeAfter(format.formatToParts(value))
  return {
    format: (value) =>
      formatToParts(value)
        .map((part) => part.value)
        .join(''),
    formatToParts,
    resolvedOptions: () => format.resolvedOptions(),
  }
}
