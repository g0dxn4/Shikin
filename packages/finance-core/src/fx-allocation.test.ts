import { expect, it } from 'vitest'
import { apportionConvertedAmount, convertCentavosAsOf } from './fx'

type Part = { id: string; amountCentavos: number }

// Place one cent at a time where it most reduces the squared error from
// the ideal share. Compare deficits scaled by native total, all small integers.
// This gives each share its floor, then prioritizes the greatest unmet shares.
function reference(parts: Part[], native: number, converted: number, sign: number): Part[] {
  const seats = parts.map(({ id, amountCentavos }) => ({
    id,
    deficit: converted * amountCentavos,
    awarded: 0,
  }))
  for (let cent = 0; cent < converted; cent++) {
    const best = seats.reduce((a, b) =>
      b.deficit > a.deficit || (b.deficit === a.deficit && b.id < a.id) ? b : a
    )
    best.deficit -= native
    best.awarded += sign
  }
  return seats.map(({ id, awarded }) => ({ id, amountCentavos: awarded }))
}

it('matches signed parent rounding and stable split awards across 2,400 seeded examples', () => {
  let state = 0x4a91be07
  const draw = (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * limit)
  }
  const ids = ['2', '10', 'a', 'Z', 'á', 'A']
  const pair = { fromCurrency: 'EUR', toCurrency: 'MXN' }
  const asOfDate = '2026-02-12'
  for (let sample = 0; sample < 1200; sample++) {
    // Three identical weights at 0.5 force both parent and allocation ties.
    const tie = sample % 10 === 0
    const parts = ids.slice(0, tie ? 3 : 1 + draw(ids.length)).map((id) => ({
      id,
      amountCentavos: tie ? 1 : 1 + draw(15),
    }))
    const native = parts.reduce((total, row) => total + row.amountCentavos, 0)
    const thousandths = tie ? 500 : 1 + draw(3000)
    const rateDecimal =
      String(Math.floor(thousandths / 1000)) + '.' + String(thousandths % 1000).padStart(3, '0')
    const magnitude = Math.floor((native * thousandths + 500) / 1000)
    for (const sign of [-1, 1]) {
      const label = JSON.stringify({ sample, parts, rateDecimal, sign })
      const original = native * sign
      const result = convertCentavosAsOf({
        ...pair,
        asOfDate,
        amountCentavos: original,
        rates: [
          {
            ...pair,
            id: 'direct',
            rateDecimal,
            effectiveFrom: asOfDate,
            supersedesRateId: null,
            createdAt: '2026-02-12T00:00:00Z',
            sourceNote: null,
          },
        ],
      })
      const converted = magnitude === 0 ? 0 : sign * magnitude
      expect(result.amountCentavos, label).toBe(converted)
      const expected = reference(parts, native, magnitude, sign)
      const actual = apportionConvertedAmount(converted, parts, original)
      expect(actual, label).toEqual(expected)
      expect(
        actual.reduce((n, part) => n + part.amountCentavos, 0),
        label
      ).toBe(converted)
      const reversed = apportionConvertedAmount(converted, [...parts].reverse(), original)
      expect(reversed, label).toEqual([...expected].reverse())
    }
  }
})
