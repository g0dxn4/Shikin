import { describe, expect, it } from 'vitest'
import {
  amountField,
  optionalAmountField,
  formatAmountInput,
  formatDecimalInput,
  parseAmountInput,
  parseDecimalInput,
  type AmountInputMessages,
} from '@/lib/amount-input'

const messages: AmountInputMessages = {
  empty: 'empty',
  format: 'format',
  precision: 'precision',
  negative: 'negative',
  zero: 'zero',
  range: 'range',
}

describe('parseAmountInput', () => {
  it('reads grouped, plain and whole amounts as the same centavos', () => {
    for (const text of ['9,409.60', '9409.60', '9409.6', ' 9,409.60 ']) {
      expect(parseAmountInput(text)).toEqual({ ok: true, centavos: 940960 })
    }
    expect(parseAmountInput('9409')).toEqual({ ok: true, centavos: 940900 })
    expect(parseAmountInput('9,409')).toEqual({ ok: true, centavos: 940900 })
    expect(parseAmountInput('158,469.18')).toEqual({ ok: true, centavos: 15846918 })
    expect(parseAmountInput('.5')).toEqual({ ok: true, centavos: 50 })
  })

  it('refuses a comma that could be a decimal comma instead of guessing', () => {
    for (const text of ['12,5', '1,23', '9409,60', '9.409,60', '1,2345', ',5', '1,,000']) {
      expect(parseAmountInput(text)).toEqual({ ok: false, problem: 'format' })
    }
  })

  it('refuses more than two decimals, signs the field does not take, and empty input', () => {
    expect(parseAmountInput('1.005')).toEqual({ ok: false, problem: 'precision' })
    expect(parseAmountInput('-5')).toEqual({ ok: false, problem: 'negative' })
    expect(parseAmountInput('0.00')).toEqual({ ok: false, problem: 'zero' })
    expect(parseAmountInput('  ')).toEqual({ ok: false, problem: 'empty' })
    expect(parseAmountInput('$5')).toEqual({ ok: false, problem: 'format' })
    expect(parseAmountInput('0', 'nonNegative')).toEqual({ ok: true, centavos: 0 })
    expect(parseAmountInput('-1,697.05', 'any')).toEqual({ ok: true, centavos: -169705 })
    expect(parseAmountInput('99999999999999999')).toEqual({ ok: false, problem: 'range' })
  })
})

describe('formatAmountInput', () => {
  it('pre-fills stored centavos in the typed style and reads back unchanged', () => {
    expect(formatAmountInput(940960)).toBe('9,409.60')
    expect(formatAmountInput(-1697605)).toBe('-16,976.05')
    expect(formatAmountInput(5)).toBe('0.05')
    for (const centavos of [0, 5, 940960, 15846918, -1697605, Number.MAX_SAFE_INTEGER]) {
      expect(parseAmountInput(formatAmountInput(centavos), 'any')).toEqual({ ok: true, centavos })
    }
  })
})

describe('decimal inputs', () => {
  it('keeps every typed decimal digit and stores the decimal without grouping', () => {
    expect(parseDecimalInput('1,234.56789')).toEqual({ ok: true, decimal: '1234.56789' })
    expect(parseDecimalInput('17.25', { sign: 'positive' })).toEqual({ ok: true, decimal: '17.25' })
    expect(parseDecimalInput('0', { sign: 'positive' })).toEqual({ ok: false, problem: 'zero' })
    expect(formatDecimalInput('1234.56789')).toBe('1,234.56789')
  })
})

describe('amountField', () => {
  it('rejects an exact centavo value if the form would save a different amount', () => {
    const text = '90,071,992,547,409.87'
    expect(parseAmountInput(text)).toEqual({ ok: true, centavos: 9007199254740987 })
    expect(amountField(messages).safeParse(text)).toMatchObject({
      success: false,
      error: { issues: [{ message: 'range' }] },
    })
    expect(optionalAmountField(messages, 'any').safeParse('-' + text).success).toBe(false)
    expect(amountField(messages).parse('90,071,992,547,409.88')).toBe(90071992547409.88)
  })

  it('validates typed text to major units with the translated refusal', () => {
    const field = amountField(messages)
    expect(field.parse('9,409.60')).toBe(9409.6)
    const refused = field.safeParse('12,5')
    expect(refused.success).toBe(false)
    expect(refused.error?.issues[0]?.message).toBe('format')
  })
})
