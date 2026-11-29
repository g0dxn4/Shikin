import {
  getTransactionDatePreset,
  transactionDateBounds,
  type TransactionDatePreset,
} from '@/lib/transaction-date-presets'
import type { TransactionListLocation } from '@/lib/transaction-list-location'

/** The period preset an address stands for; a stale preset name falls back to its bounds. */
export function transactionPeriodPreset(
  location: Pick<TransactionListLocation, 'datePreset' | 'dateFrom' | 'dateTo'>
): TransactionDatePreset {
  if (location.datePreset) {
    const bounds = transactionDateBounds(location.datePreset)
    if (bounds.dateFrom === location.dateFrom && bounds.dateTo === location.dateTo)
      return location.datePreset
  }
  return getTransactionDatePreset(location.dateFrom, location.dateTo)
}
