import { describe, expect, it } from 'vitest'
import { formatCivilMonth, formatCivilMonthDay, weekdayNames } from '../civil-date'

describe('civil dates in the UI language', () => {
  it('formats a stored day without shifting it and in Spanish when Spanish is active', () => {
    expect(formatCivilMonthDay('2026-10-01', 'en')).toBe('Oct 1')
    expect(formatCivilMonthDay('2026-10-01', 'es')).toBe('1 oct')
    expect(formatCivilMonth('2026-10-01', 'es')).toBe('oct')
  })

  it('names weekdays Monday first, capitalised to stand alone', () => {
    expect(weekdayNames('en', 'short')).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
    expect(weekdayNames('es', 'short')[5]).toBe('Sáb')
    expect(weekdayNames('es', 'long')[2]).toBe('Miércoles')
  })

  it('leaves an impossible stored day literal', () => {
    expect(formatCivilMonthDay('2026-02-30', 'en')).toBe('2026-02-30')
  })
})
