import { z } from 'zod'
import { toCentavos } from './money'

/**
 * Typed amounts, one rule in every language: a point marks the decimals and a comma may only
 * group thousands ("9,409.60", "9409.60", "9409"). Anything else, such as a decimal comma
 * ("12,5", "1,23"), is refused with a reason instead of being read as a different amount.
 * Statement and CSV imports keep their own declared formats and never use this rule.
 */

export type AmountInputProblem = 'empty' | 'format' | 'precision' | 'negative' | 'zero' | 'range'

export type AmountInputMessages = Record<AmountInputProblem, string>

/** Which signs a field accepts. */
export type AmountSign = 'positive' | 'nonNegative' | 'any'

type Rejected = { ok: false; problem: AmountInputProblem }

const TYPED_DECIMAL = /^(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d*))?|\.(\d+))$/
const PLAIN_DECIMAL = /^(-?)(\d+)((?:\.\d+)?)$/

function groupThousands(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * A typed decimal as a plain decimal string without grouping ("1,234.5" becomes "1234.5").
 * `maxFractionDigits` refuses extra decimals rather than rounding them away.
 */
export function parseDecimalInput(
  text: string,
  { maxFractionDigits = Infinity, sign = 'nonNegative' as AmountSign } = {}
): { ok: true; decimal: string } | Rejected {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, problem: 'empty' }
  const negative = trimmed.startsWith('-')
  const match = TYPED_DECIMAL.exec(negative ? trimmed.slice(1) : trimmed)
  if (!match) return { ok: false, problem: 'format' }
  const integer = (match[1] ?? '0').replace(/,/g, '').replace(/^0+(?=\d)/, '')
  const fraction = match[2] ?? match[3] ?? ''
  if (fraction.length > maxFractionDigits) return { ok: false, problem: 'precision' }
  const zero = /^0*$/.test(integer + fraction)
  if (negative && !zero && sign !== 'any') return { ok: false, problem: 'negative' }
  if (zero && sign === 'positive') return { ok: false, problem: 'zero' }
  const decimal = `${integer}${fraction ? `.${fraction}` : ''}`
  return { ok: true, decimal: negative && !zero ? `-${decimal}` : decimal }
}

/** A typed money amount as exact integer centavos. */
export function parseAmountInput(
  text: string,
  sign: AmountSign = 'positive'
): { ok: true; centavos: number } | Rejected {
  const parsed = parseDecimalInput(text, { maxFractionDigits: 2, sign })
  if (!parsed.ok) return parsed
  const [, minus, integer, fraction] = PLAIN_DECIMAL.exec(parsed.decimal)!
  const magnitude = Number(integer) * 100 + Number(fraction.slice(1).padEnd(2, '0'))
  if (!Number.isSafeInteger(magnitude)) return { ok: false, problem: 'range' }
  return { ok: true, centavos: minus ? -magnitude : magnitude }
}

/** Stored centavos as the field shows them for editing: "9,409.60". Parses back unchanged. */
export function formatAmountInput(centavos: number): string {
  const magnitude = Math.abs(centavos)
  const integer = groupThousands(String(Math.trunc(magnitude / 100)))
  const fraction = String(magnitude % 100).padStart(2, '0')
  return `${centavos < 0 ? '-' : ''}${integer}.${fraction}`
}

/** A stored plain decimal ("1234.5678") as the field shows it for editing: "1,234.5678". */
export function formatDecimalInput(decimal: string): string {
  const match = PLAIN_DECIMAL.exec(decimal.trim())
  return match ? `${match[1]}${groupThousands(match[2]!)}${match[3]}` : decimal
}

function readAmount(
  text: string,
  context: z.RefinementCtx,
  messages: AmountInputMessages,
  sign: AmountSign
): number {
  const parsed = parseAmountInput(text, sign)
  // Form models use major-unit numbers. Refuse values that change on the way back.
  if (parsed.ok && toCentavos(parsed.centavos / 100) === parsed.centavos)
    return parsed.centavos / 100
  context.addIssue({ code: 'custom', message: messages[parsed.ok ? 'range' : parsed.problem] })
  return z.NEVER
}

/**
 * A form field holding the typed text that validates to major units (9409.6). Every refusal
 * carries its translated message.
 */
export function amountField(messages: AmountInputMessages, sign: AmountSign = 'positive') {
  return z.string().transform((text, context) => readAmount(text, context, messages, sign))
}

/** {@link amountField} that may be left empty, which validates to `null`. */
export function optionalAmountField(messages: AmountInputMessages, sign: AmountSign) {
  return z
    .string()
    .transform((text, context) => (text.trim() ? readAmount(text, context, messages, sign) : null))
}

/** A form field holding the typed text that validates to a plain decimal string ("1234.5"). */
export function decimalField(messages: AmountInputMessages) {
  return z.string().transform((text, context): string => {
    const parsed = parseDecimalInput(text)
    if (parsed.ok) return parsed.decimal
    context.addIssue({ code: 'custom', message: messages[parsed.problem] })
    return z.NEVER
  })
}
