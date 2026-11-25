import { describe, expect, it } from 'vitest'
import {
  formatTransactionDate,
  storedTransactionDate,
  transactionDayHeading,
} from '@/lib/transaction-dates'

const labels = { today: 'Today', yesterday: 'Yesterday' }

describe('transaction dates', () => {
  it('names today and yesterday, else the weekday and long date in the UI language', () => {
    const heading = (day: string, locale = 'en') =>
      transactionDayHeading(day, { locale, today: '2026-03-01', labels })
    expect(heading('2026-03-01')).toBe('Today')
    expect(heading('2026-02-28')).toBe('Yesterday')
    expect(heading('2026-02-27')).toBe('Friday, February 27, 2026')
    expect(heading('2026-02-27', 'es')).toBe('viernes, 27 de febrero de 2026')
  })

  it('keeps an impossible stored date literal', () => {
    expect(transactionDayHeading('2026-02-30', { locale: 'en', today: '2026-03-01', labels })).toBe(
      '2026-02-30'
    )
    expect(formatTransactionDate('2026-02-30', 'en', 'long')).toBe('2026-02-30')
  })

  it('formats the stored civil day without a local-time shift', () => {
    expect(storedTransactionDate('2026-03-01T23:30:00Z')).toBe('2026-03-01')
    expect(formatTransactionDate('2026-03-01T23:30:00Z', 'en', 'medium')).toBe('Mar 1, 2026')
    expect(formatTransactionDate('2026-03-01', 'es', 'long')).toBe('1 de marzo de 2026')
  })
})
