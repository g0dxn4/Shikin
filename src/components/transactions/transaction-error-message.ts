import type { TFunction } from 'i18next'
import { TransactionWriteRefusalError } from '@shikin/finance-core'
import { getErrorMessage } from '@/lib/errors'
import { useAccountStore } from '@/stores/account-store'

/** One translation point for every transaction save/delete failure shown to the user. */
export function transactionErrorMessage(error: unknown, t: TFunction<'transactions'>): string {
  if (error instanceof TransactionWriteRefusalError) {
    if (error.reason !== 'archived_account_balance_mutation')
      return t(`writeRefusal.${error.reason}`)
    const { getById } = useAccountStore.getState()
    const accounts = error.accountIds.map((id) => getById(id)?.name ?? id).join(', ')
    return t('writeRefusal.archived_account_balance_mutation', {
      accounts,
      count: error.accountIds.length,
    })
  }
  return getErrorMessage(error, t('toast.error'))
}
