export const TRANSACTION_PAGE_INVALIDATION_EVENT = 'shikin:transaction-page-invalidate'

export type TransactionPageInvalidationReason =
  | 'add'
  | 'edit'
  | 'delete'
  | 'review'
  | 'import'
  | 'store-refresh'

/** Records this window removed; a screen showing one must not read it again as "missing". */
const deletedTransactionIds = new Set<string>()

/** Whether this window has just deleted the record, as opposed to it being absent for another reason. */
export function isTransactionDeleted(id: string): boolean {
  return deletedTransactionIds.has(id)
}

/**
 * The single public invalidation entrypoint for transaction page reads. A `delete` names the
 * removed record so open views of it can tell a deletion they just committed from a missing link.
 */
export function invalidateTransactionPage(
  reason: TransactionPageInvalidationReason,
  deletedTransactionId?: string
): void {
  if (reason === 'delete' && deletedTransactionId) deletedTransactionIds.add(deletedTransactionId)
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<TransactionPageInvalidationReason>(TRANSACTION_PAGE_INVALIDATION_EVENT, {
      detail: reason,
    })
  )
}
