import { query } from '@/lib/database'
import type { TransactionPageRow } from '@/lib/transaction-query'

const RELATED_TRANSACTION_LIMIT = 20

export type RelatedTransaction = Pick<
  TransactionPageRow,
  'id' | 'date' | 'amount' | 'currency' | 'type' | 'description'
>

/**
 * The latest other records with the same description in the same account, newest first.
 * Bounded to twenty rows; archived records and archived transfer mirrors are not listed.
 */
export async function readRelatedTransactions(
  transaction: Pick<TransactionPageRow, 'id' | 'account_id' | 'description'>
): Promise<RelatedTransaction[]> {
  if (!transaction.description.trim()) return []
  return query<RelatedTransaction>(
    `SELECT t.id, t.date, t.amount, t.currency, t.type, t.description
       FROM transactions t
      WHERE t.account_id = $1
        AND t.description = $2
        AND t.id <> $3
        AND COALESCE(t.is_archived, 0) = 0
        AND COALESCE(t.transaction_kind, 'standard') <> 'archived_transfer_mirror'
      ORDER BY t.date DESC, t.created_at DESC, t.id DESC
      LIMIT $4`,
    [transaction.account_id, transaction.description, transaction.id, RELATED_TRANSACTION_LIMIT]
  )
}
