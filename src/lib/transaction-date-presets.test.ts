import { describe, expect, it } from 'vitest'
import dayjs from 'dayjs'
import {
  getTransactionDatePreset,
  previousTransactionDateBounds,
  transactionDateBounds,
} from './transaction-date-presets'

describe('transaction calendar date presets', () => {
  const today = dayjs('2026-03-18')
  it('ends every new window today, with inclusive month and year starts', () => {
    expect(transactionDateBounds('this-month', today)).toEqual({
      dateFrom: '2026-03-01',
      dateTo: '2026-03-18',
    })
    expect(transactionDateBounds('three-months', today)).toEqual({
      dateFrom: '2026-01-01',
      dateTo: '2026-03-18',
    })
    expect(transactionDateBounds('six-months', today)).toEqual({
      dateFrom: '2025-10-01',
      dateTo: '2026-03-18',
    })
    expect(transactionDateBounds('this-year', today)).toEqual({
      dateFrom: '2026-01-01',
      dateTo: '2026-03-18',
    })
    expect(transactionDateBounds('all', today)).toEqual({ dateFrom: '', dateTo: '' })
  })
  it('recognizes serialized legacy URLs without reinterpreting or rewriting their bounds', () => {
    for (const preset of ['month', '30-days', '90-days'] as const) {
      const bounds = transactionDateBounds(preset, today)
      expect(getTransactionDatePreset(bounds.dateFrom, bounds.dateTo, today)).toBe(preset)
    }
    expect(getTransactionDatePreset('2026-01-01', '2026-03-18', today)).toBe('three-months')
    expect(getTransactionDatePreset('2026-02-01', '2026-02-12', today)).toBe('custom')
    expect(getTransactionDatePreset('', '', today)).toBe('all')
  })

  it('compares month-to-date with the same dates in the previous calendar month', () => {
    expect(previousTransactionDateBounds('this-month', dayjs('2026-11-29'))).toEqual({
      dateFrom: '2026-10-01',
      dateTo: '2026-10-29',
    })
    expect(previousTransactionDateBounds('this-month', dayjs('2024-03-31'))).toEqual({
      dateFrom: '2024-02-01',
      dateTo: '2024-02-29',
    })
    expect(previousTransactionDateBounds('month', dayjs('2026-03-18'))).toEqual({
      dateFrom: '2026-02-01',
      dateTo: '2026-02-28',
    })
  })

  it('moves each calendar preset back one full period, without UTC shifts or overlap', () => {
    expect(previousTransactionDateBounds('three-months', today)).toEqual({
      dateFrom: '2025-10-01',
      dateTo: '2025-12-18',
    })
    expect(previousTransactionDateBounds('six-months', today)).toEqual({
      dateFrom: '2025-04-01',
      dateTo: '2025-09-18',
    })
    expect(previousTransactionDateBounds('this-year', dayjs('2024-02-29'))).toEqual({
      dateFrom: '2023-01-01',
      dateTo: '2023-02-28',
    })
  })

  it('uses consecutive equal lengths for rolling windows and omits unbounded or custom comparisons', () => {
    expect(previousTransactionDateBounds('30-days', today)).toEqual({
      dateFrom: '2026-01-18',
      dateTo: '2026-02-16',
    })
    expect(previousTransactionDateBounds('90-days', today)).toEqual({
      dateFrom: '2025-09-20',
      dateTo: '2025-12-18',
    })
    expect(previousTransactionDateBounds('custom', today)).toBeNull()
    expect(previousTransactionDateBounds('all', today)).toBeNull()
  })
})
