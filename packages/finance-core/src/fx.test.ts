import { describe, expect, it } from 'vitest'
import {
  apportionConvertedAmount,
  assertFxDate,
  convertCentavosAsOf,
  convertDatedAmounts,
  planExchangeRate,
  projectDatedAmounts,
  selectEffectiveRate,
  selectValuationRatesAsOf,
  validateRateDecimal,
  type DatedExchangeRate,
} from './fx'
const rate = (
  id: string,
  effectiveFrom: string,
  rateDecimal: string,
  supersedesRateId: string | null = null
): DatedExchangeRate => ({
  id,
  fromCurrency: 'USD',
  toCurrency: 'MXN',
  rateDecimal,
  effectiveFrom,
  supersedesRateId,
  createdAt: '2025-09-01T00:00:00Z',
  sourceNote: null,
})
const rates = [
  rate('17', '2025-09-01', '17'),
  rate('18', '2025-09-15', '18'),
  rate('future', '2026-01-01', '19'),
]
const convert = (amountCentavos: number, asOfDate = '2025-09-14', history = rates) =>
  convertCentavosAsOf({
    amountCentavos,
    fromCurrency: 'USD',
    toCurrency: 'MXN',
    asOfDate,
    rates: history,
  })
describe('dated manual FX', () => {
  it('uses transaction date, midmonth boundary and explicitly supplied current date, never future/provider/inverse', () => {
    expect(convert(10000).amountCentavos).toBe(170000)
    expect(convert(10000, '2025-09-15').amountCentavos).toBe(180000)
    expect(convert(10000, '2025-12-31').rateId).toBe('18')
    expect(convert(10000, '2025-08-31')).toMatchObject({
      complete: false,
      amountCentavos: null,
      missingReason: 'missing_direct_rate',
    })
    expect(
      convertCentavosAsOf({
        amountCentavos: 100,
        fromCurrency: 'MXN',
        toCurrency: 'USD',
        asOfDate: '2025-10-01',
        rates,
      }).complete
    ).toBe(false)
    expect(
      convertCentavosAsOf({
        amountCentavos: -100,
        fromCurrency: 'USD',
        toCurrency: 'USD',
        asOfDate: '2025-10-01',
        rates: [],
      })
    ).toMatchObject({ complete: true, amountCentavos: -100, rateDecimal: '1', rateId: null })
    expect(selectValuationRatesAsOf(rates, 'MXN', '2025-09-15')).toEqual([
      { fromCurrency: 'USD', toCurrency: 'MXN', rateDecimal: '18' },
    ])
  })
  it('rounds each dated EUR parent exactly, including negative ties and decimal rates', () => {
    const half: DatedExchangeRate = {
      ...rate('eur-half', '2026-01-01', '0.5'),
      fromCurrency: 'EUR',
      toCurrency: 'USD',
    }
    expect(
      convertDatedAmounts(
        [
          { id: 'a', currency: 'EUR', amountCentavos: 1, date: '2026-01-01' },
          { id: 'b', currency: 'EUR', amountCentavos: 1, date: '2026-01-01' },
        ],
        'USD',
        [half]
      )
    ).toMatchObject({
      complete: true,
      totalCentavos: 2,
      knownTotalCentavos: 2,
      unresolvedIds: [],
      converted: [
        { id: 'a', amountCentavos: 1, rateId: 'eur-half' },
        { id: 'b', amountCentavos: 1, rateId: 'eur-half' },
      ],
    })
    expect(
      convertDatedAmounts(
        [{ id: 'negative', currency: 'EUR', amountCentavos: -1, date: '2026-01-01' }],
        'USD',
        [half]
      )
    ).toMatchObject({ complete: true, totalCentavos: -1, knownTotalCentavos: -1 })
    expect(
      convertDatedAmounts(
        [{ id: 'decimal', currency: 'EUR', amountCentavos: 50, date: '2026-01-01' }],
        'USD',
        [{ ...half, id: 'eur-decimal', rateDecimal: '0.29' }]
      )
    ).toMatchObject({ complete: true, totalCentavos: 15, knownTotalCentavos: 15 })
  })
  it('keeps future-only manual EUR evidence incomplete rather than converting it', () => {
    expect(
      convertDatedAmounts(
        [{ id: 'a', currency: 'EUR', amountCentavos: 1, date: '2026-01-01' }],
        'USD',
        [
          {
            ...rate('eur-future', '2026-01-02', '2'),
            fromCurrency: 'EUR',
            toCurrency: 'USD',
          },
        ]
      )
    ).toMatchObject({
      complete: false,
      totalCentavos: null,
      knownTotalCentavos: 0,
      unresolvedIds: ['a'],
      nativeTotals: [{ currency: 'EUR', amountCentavos: 1 }],
      converted: [
        { id: 'a', complete: false, amountCentavos: null, missingReason: 'missing_direct_rate' },
      ],
    })
  })
  it('validates exact decimals, signed half-cent, tiny rates and safe boundaries', () => {
    const half = [rate('half', '2025-09-01', '0.5')]
    expect(convert(1, undefined, half).amountCentavos).toBe(1)
    expect(convert(-1, undefined, half).amountCentavos).toBe(-1)
    expect(
      convert(1, undefined, [rate('tiny', '2025-09-01', `0.${'0'.repeat(39)}1`)]).amountCentavos
    ).toBe(0)
    expect(
      convert(Number.MAX_SAFE_INTEGER, undefined, [rate('one', '2025-09-01', '1')]).amountCentavos
    ).toBe(Number.MAX_SAFE_INTEGER)
    expect(() => convert(Number.MAX_SAFE_INTEGER)).toThrow(/safe integer/)
    expect(() => convert(1.1)).toThrow()
    for (const bad of [
      '1e-2',
      'NaN',
      'Infinity',
      '-1',
      '0',
      '+1',
      '.5',
      ' 1',
      '1.',
      '0.' + '1'.repeat(41),
    ])
      expect(() => validateRateDecimal(bad)).toThrow()
    expect(validateRateDecimal('001.2300')).toBe('1.23')
  })
  it('rejects impossible/non-calendar dates without timezone normalization', () => {
    for (const bad of [
      '2025-02-29',
      '1900-02-29',
      '2025-04-31',
      '2025-00-01',
      '2025-01-00',
      '0000-01-01',
      '2025-09-15T00:00:00Z',
      '2025-9-15',
    ])
      expect(() => assertFxDate(bad)).toThrow()
    for (const good of ['2000-02-29', '2024-02-29', '2025-09-15'])
      expect(() => assertFxDate(good)).not.toThrow()
  })
  it('converts parents individually and preserves known/native subtotals and unresolved IDs', () => {
    const result = convertDatedAmounts(
      [
        { id: 'a', amountCentavos: 1, currency: 'USD', date: '2025-09-01' },
        { id: 'b', amountCentavos: 1, currency: 'USD', date: '2025-09-01' },
        { id: 'missing', amountCentavos: 300, currency: 'EUR', date: '2025-09-01' },
      ],
      'MXN',
      [rate('half', '2025-09-01', '0.5')]
    )
    expect(result).toMatchObject({
      complete: false,
      totalCentavos: null,
      knownTotalCentavos: 2,
      unresolvedIds: ['missing'],
      nativeTotals: [
        { currency: 'EUR', amountCentavos: 300 },
        { currency: 'USD', amountCentavos: 2 },
      ],
    })
    expect(() =>
      convertDatedAmounts(
        [
          { id: 'a', amountCentavos: Number.MAX_SAFE_INTEGER, currency: 'USD', date: '2025-09-01' },
          { id: 'b', amountCentavos: 1, currency: 'USD', date: '2025-09-01' },
        ],
        'USD',
        []
      )
    ).toThrow(/safe integer/)
  })
  it('apportions with stable ID ties, signed symmetry, validated original totals and exact sum', () => {
    const allocations = [
      { id: 'b', amountCentavos: 1 },
      { id: 'a', amountCentavos: 1 },
      { id: 'c', amountCentavos: 1 },
    ]
    expect(apportionConvertedAmount(2, allocations, 3)).toEqual([
      { id: 'b', amountCentavos: 1 },
      { id: 'a', amountCentavos: 1 },
      { id: 'c', amountCentavos: 0 },
    ])
    expect(apportionConvertedAmount(-2, allocations, -3).map((r) => r.amountCentavos)).toEqual([
      -1, -1, 0,
    ])
    for (let target = 0; target < 200; target++)
      expect(
        apportionConvertedAmount(target, allocations, 3).reduce((s, r) => s + r.amountCentavos, 0)
      ).toBe(target)
    expect(() => apportionConvertedAmount(2, allocations, 4)).toThrow(/original/)
    expect(() => apportionConvertedAmount(-2, allocations, 3)).toThrow(/sign/)
    expect(() => apportionConvertedAmount(2, [{ id: 'a', amountCentavos: 0 }], 0)).toThrow()
  })
  it('rejects ambiguous chains and requires optimistic leaf corrections with acknowledgement', () => {
    const correction = rate('corrected', '2025-09-01', '17.1', '17')
    expect(
      selectEffectiveRate([...rates, correction].reverse(), 'USD', 'MXN', '2025-09-14')?.id
    ).toBe('corrected')
    for (const bad of [
      [...rates, correction, rate('fork', '2025-09-01', '17.2', '17')],
      [...rates, rate('duplicate', '2025-09-01', '17')],
      [rate('a', '2025-09-01', '17', 'b'), rate('b', '2025-09-01', '17', 'a')],
      [correction],
    ])
      expect(() => selectEffectiveRate(bad, 'USD', 'MXN', '2025-09-14')).toThrow()
    const input = {
      fromCurrency: 'USD',
      toCurrency: 'MXN',
      effectiveFrom: '2025-09-01',
      rateDecimal: '17.2',
      today: '2025-09-30',
      replacesRateId: '17',
    }
    expect(() => planExchangeRate(rates, input, { id: 'new', createdAt: 'now' })).toThrow(
      /acknowledgement/
    )
    const acknowledged = {
      ...input,
      acknowledgeHistoricalChange: true,
      auditNote: 'Correct transcription',
    }
    expect(
      planExchangeRate(rates, acknowledged, { id: 'new', createdAt: 'now' }).rate.supersedesRateId
    ).toBe('17')
    expect(() =>
      planExchangeRate([...rates, correction], acknowledged, { id: 'new', createdAt: 'now' })
    ).toThrow(/Stale/)
  })
})

describe('batch rate selection', () => {
  it('matches a chronological reference across correction chains, missing directions and boundaries', () => {
    const dates = [
      '2025-08-31',
      '2025-09-01',
      '2025-09-14',
      '2025-09-15',
      '2025-12-31',
      '2026-01-01',
    ]
    const rows = dates.flatMap((date) =>
      ['USD', 'MXN', 'EUR'].map((currency) => ({
        id: currency + date,
        date,
        currency,
        amountCentavos: 100,
      }))
    )
    const history = [...rates].reverse()
    const before = convertDatedAmounts(rows, 'MXN', history)
    history.unshift(rate('b', '2025-09-01', '21.01', 'a'), rate('a', '2025-09-01', '20', '17'))
    const after = convertDatedAmounts(rows, 'MXN', history)
    expect(before.converted.find((row) => row.id === 'USD2025-09-01')?.rateId).toBe('17')
    expect(after.converted.map(({ rateId, amountCentavos }) => [rateId, amountCentavos])).toEqual(
      [
        [null, null],
        ['b', 2101],
        ['b', 2101],
        ['18', 1800],
        ['18', 1800],
        ['future', 1900],
      ].flatMap((usd) => [usd, [null, 100], [null, null]])
    )
    expect(after.totalCentavos).toBeNull()
    expect(after.knownTotalCentavos).toBe(10302)
    expect(after.unresolvedIds).toEqual([...dates.map((date) => 'EUR' + date), 'USD2025-08-31'])
    expect(history.map(({ id }) => id)).toEqual(['b', 'a', 'future', '18', '17'])
  })

  it('validates the whole history once needed, even for same-currency inputs', () => {
    const invalid = [rate('bad', '2025-09-01', '0')]
    expect(convertDatedAmounts([], 'MXN', invalid)).toMatchObject({
      complete: true,
      totalCentavos: 0,
    })
    expect(() =>
      convertDatedAmounts(
        [{ id: 'one', date: '2025-09-01', currency: 'MXN', amountCentavos: 1 }],
        'MXN',
        invalid
      )
    ).toThrow(/positive/)
    expect(() => selectValuationRatesAsOf(invalid, 'MXN', '2025-09-01')).toThrow(/positive/)
  })
})

describe('partial report conversion', () => {
  const date = '2025-09-15'
  const paid = { date, id: 'paid', amountCentavos: 200, currency: 'USD' }
  const uncovered = { ...paid, id: 'uncovered', date: '2025-08-31', amountCentavos: -50 }
  const other = { ...paid, id: 'other', currency: 'CHF', amountCentavos: 77 }
  const missing = { ...paid, id: 'missing', currency: '' }
  const nativeTotals = [
    { currency: 'CHF', amountCentavos: 77 },
    { currency: 'USD', amountCentavos: 150 },
  ]

  it.each(['USD', 'CHF', ''])(
    'requires a real calendar date for %s even without a main currency',
    (currency) => {
      for (const target of ['MXN', null]) {
        const invalid = { ...paid, currency, date: '2025-02-29' }
        expect(() => projectDatedAmounts([invalid], target, rates)).toThrow(/Invalid calendar date/)
      }
    }
  )

  it('keeps native subtotals and separates unconvertible, unknown and uncovered evidence', () => {
    const rows = [uncovered, paid, other, missing]
    for (const order of [rows, [...rows].reverse()]) {
      expect(projectDatedAmounts(order, 'MXN', rates)).toMatchObject({
        complete: false,
        reason: 'missing_direct_rate',
        totalCentavos: null,
        knownTotalCentavos: 3600,
        nativeTotals,
        unresolvedIds: ['missing', 'other', 'uncovered'],
        unknownCurrencyIds: ['missing'],
        unsupportedCurrencyIds: ['other'],
      })
      expect(projectDatedAmounts(order, null, rates)).toMatchObject({
        complete: false,
        reason: 'main_currency_unconfigured',
        totalCentavos: null,
        knownTotalCentavos: null,
        nativeTotals,
        unresolvedIds: ['missing', 'other', 'paid', 'uncovered'],
      })
    }
  })

  it('requires the same identity and amount invariants even outside the conversion set', () => {
    expect(projectDatedAmounts([paid], 'MXN', rates)).toMatchObject({
      complete: true,
      totalCentavos: 3600,
      reason: null,
    })
    expect(projectDatedAmounts([other], 'MXN', rates).reason).toBe('unsupported_currency')
    expect(projectDatedAmounts([missing], 'MXN', rates).reason).toBe('unknown_currency')
    for (const target of ['MXN', null]) {
      expect(() => projectDatedAmounts([paid, { ...other, id: paid.id }], target, rates)).toThrow(
        /Duplicate/
      )
      expect(() => projectDatedAmounts([{ ...other, amountCentavos: 0.1 }], target, rates)).toThrow(
        RangeError
      )
    }
  })
})
