import { describe, expect, it } from 'vitest'
import { formatAmountWithLabel } from '@/components/accounts/amount-label'

describe('formatAmountWithLabel', () => {
  it('uses the currency Spanish writes after the number as the only label', () => {
    expect(formatAmountWithLabel(15_846_918, 'MXN', 'es')).toEqual({
      amount: '158,469.18',
      label: 'MXN',
      named: true,
    })
    expect(formatAmountWithLabel(462_801, 'USD', 'es')).toEqual({
      amount: '4,628.01',
      label: 'USD',
      named: true,
    })
    expect(formatAmountWithLabel(-2_850_856, 'MXN', 'es')).toEqual({
      amount: '−28,508.56',
      label: 'MXN',
      named: true,
    })
  })

  it('labels a leading-symbol amount with its ISO code', () => {
    expect(formatAmountWithLabel(16_815_000, 'MXN', 'en')).toEqual({
      amount: 'MX$168,150.00',
      label: 'MXN',
      named: false,
    })
    expect(formatAmountWithLabel(-462_801, 'USD', 'en')).toEqual({
      amount: '−$4,628.01',
      label: 'USD',
      named: false,
    })
  })

  it('moves a code written as a word to the label, whichever side the locale puts it', () => {
    expect(formatAmountWithLabel(12_345, 'BTC', 'es')).toEqual({
      amount: '123.45',
      label: 'BTC',
      named: true,
    })
    expect(formatAmountWithLabel(-12_345, 'BTC', 'en')).toEqual({
      amount: '−123.45',
      label: 'BTC',
      named: true,
    })
  })
})
