import type { TFunction } from 'i18next'
import type { MetadataCorrection } from '@shikin/finance-core/corrections'
import { toCentavos } from '@/lib/money'
import type { SplitInput } from '@/lib/split-service'
import type { TransactionPageRow } from '@/lib/transaction-query'
import type { TransactionSplitWithCategory } from '@/types/database'
import type { SplitRowData, TransactionFormValues } from './transaction-form'
import {
  isSplitDateEditable,
  isTransactionMetadataOnly,
} from './transaction-inspection-eligibility'

/** The transaction store writes an edit may use. */
interface TransactionEditActions {
  update: (id: string, data: TransactionFormValues) => Promise<void>
  correctMetadata: (id: string, patch: MetadataCorrection, splits?: SplitInput[]) => Promise<void>
}

/** Recorded split parts as the editor's rows. */
export function toSplitRows(splits: TransactionSplitWithCategory[]): SplitRowData[] {
  return splits.map((split) => ({
    categoryId: split.category_id ?? '',
    subcategoryId: split.subcategory_id,
    amount: (split.amount / 100).toFixed(2),
    notes: split.notes ?? '',
  }))
}

/**
 * The one save path for an existing record, shared by every editor. Split and finalized records
 * change metadata only; a split date moves alone through the ordinary update. The store stays
 * authoritative and records history for both writes.
 */
export async function saveTransactionEdit(
  actions: TransactionEditActions,
  {
    transaction,
    initialSplits,
    data,
    splits,
  }: {
    /** The record as loaded when editing began. */
    transaction: TransactionPageRow
    initialSplits: SplitRowData[]
    data: TransactionFormValues
    splits?: SplitRowData[]
  },
  t: TFunction<'transactions'>
): Promise<void> {
  const splitsChanged =
    splits !== undefined && JSON.stringify(splits) !== JSON.stringify(initialSplits)
  const splitDateChanged = isSplitDateEditable(transaction) && data.date !== transaction.date
  if (splitDateChanged && splitsChanged) throw new Error(t('writeRefusal.dateAndSplitsSeparately'))

  if (splitDateChanged || (!splitsChanged && !isTransactionMetadataOnly(transaction))) {
    await actions.update(transaction.id, data)
    return
  }

  if (
    toCentavos(data.amount) !== transaction.amount ||
    data.type !== transaction.type ||
    data.accountId !== transaction.account_id ||
    data.currency !== transaction.currency ||
    data.date !== transaction.date ||
    data.transferToAccountId !== transaction.transfer_to_account_id
  )
    throw new Error(t('correction.financialLocked'))

  await actions.correctMetadata(
    transaction.id,
    {
      description: data.description,
      category_id: data.categoryId,
      subcategory_id: data.subcategoryId,
      notes: data.notes,
      reporting_treatment: data.reportingTreatment,
    },
    splitsChanged
      ? splits.map((split) => ({
          categoryId: split.categoryId,
          subcategoryId: split.subcategoryId,
          amount: toCentavos(Number(split.amount)),
          notes: split.notes || null,
        }))
      : undefined
  )
}
