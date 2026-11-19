import {
  CASH_FLOW_SQL,
  getCashFlowIntegrityFailure,
  type CashFlowIntegrityFailure,
  type CashFlowIntegrityRow,
} from '@shikin/finance-core'
import { query } from '@/lib/database'

class ReportingReadError extends Error {
  readonly reason: CashFlowIntegrityFailure['reason']
  readonly transactionIds: string[]

  constructor(reason: ReportingReadError['reason'], transactionId: string) {
    super(
      `Financial reporting is unavailable because transaction ${transactionId} contains invalid currency, centavo totals, or category allocations.`
    )
    this.transactionIds = [transactionId]
    this.name = 'ReportingReadError'
    this.reason = reason
  }
}

/** Validate eligible rows before a consumer publishes a complete aggregate. */
export async function assertReportingReadComplete(start?: string, end?: string): Promise<void> {
  const dateFilter = `${start ? ' AND t.date >= ?' : ''}${end ? ' AND t.date <= ?' : ''}`
  const rows = await query<CashFlowIntegrityRow>(
    `SELECT t.id, t.type, t.amount, t.currency,
       (SELECT COUNT(*) FROM transaction_splits s WHERE s.transaction_id = t.id) AS split_count,
       (SELECT SUM(s.amount) FROM transaction_splits s WHERE s.transaction_id = t.id) AS split_total,
       (SELECT COUNT(*) FROM transaction_splits s WHERE s.transaction_id = t.id
         AND (typeof(s.amount) != 'integer' OR s.amount <= 0)) AS invalid_splits
     FROM transactions t WHERE ${CASH_FLOW_SQL}${dateFilter}`,
    [...(start ? [start] : []), ...(end ? [end] : [])]
  )

  const failure = getCashFlowIntegrityFailure(rows)
  if (failure) throw new ReportingReadError(failure.reason, failure.transactionId)
}
