import { query } from '@/lib/database'

export interface TransactionSubcategoryOption {
  id: string
  name: string
}

/** Subcategories the transaction editor may offer for one stored category. */
export async function readTransactionSubcategories(
  categoryId: string
): Promise<TransactionSubcategoryOption[]> {
  return query<TransactionSubcategoryOption>(
    'SELECT id, name FROM subcategories WHERE category_id = $1 ORDER BY name COLLATE NOCASE, id',
    [categoryId]
  )
}
