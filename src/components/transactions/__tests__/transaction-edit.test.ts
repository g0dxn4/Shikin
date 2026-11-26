import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { TransactionPageRow } from '@/lib/transaction-query'
import type { TransactionSplitWithCategory } from '@/types/database'
import type { SplitRowData, TransactionFormValues } from '../transaction-form'
import { saveTransactionEdit, toSplitRows } from '../transaction-edit'

const t = ((key: string) => key) as unknown as TFunction<'transactions'>
const actions = { update: vi.fn(), correctMetadata: vi.fn() }

function makeRow(overrides: Partial<TransactionPageRow> = {}): TransactionPageRow {
  return {
    id: 'tx-1',
    account_id: 'account-1',
    category_id: null,
    subcategory_id: null,
    type: 'expense',
    amount: 2500,
    currency: 'MXN',
    description: 'Groceries',
    notes: null,
    date: '2026-03-01',
    tags: '[]',
    is_recurring: 0,
    transfer_to_account_id: null,
    status: 'posted',
    created_at: '2026-03-01T00:00:00Z',
    updated_at: '2026-03-01T00:00:00Z',
    account_name: 'Checking',
    has_splits: 0,
    ...overrides,
  }
}

function valuesOf(row: TransactionPageRow, patch: Partial<TransactionFormValues> = {}) {
  return {
    amount: row.amount / 100,
    inputCurrency: row.currency,
    fxAcceptanceGuard: null,
    fxFinancialEdit: false,
    type: row.type,
    description: row.description,
    categoryId: row.category_id,
    subcategoryId: row.subcategory_id,
    reportingTreatment: 'normal',
    accountId: row.account_id,
    transferToAccountId: row.transfer_to_account_id,
    currency: row.currency,
    date: row.date,
    notes: row.notes,
    ...patch,
  } satisfies TransactionFormValues
}

const recordedSplits: SplitRowData[] = [
  { categoryId: 'food', subcategoryId: null, amount: '15.00', notes: '' },
  { categoryId: 'home', subcategoryId: null, amount: '10.00', notes: '' },
]

describe('saveTransactionEdit', () => {
  beforeEach(() => {
    actions.update.mockReset().mockResolvedValue(undefined)
    actions.correctMetadata.mockReset().mockResolvedValue(undefined)
  })

  it('saves an ordinary record through the full update', async () => {
    const transaction = makeRow()
    const data = valuesOf(transaction, { amount: 31.5, description: 'Market' })
    await saveTransactionEdit(actions, { transaction, initialSplits: [], data }, t)
    expect(actions.update).toHaveBeenCalledExactlyOnceWith('tx-1', data)
    expect(actions.correctMetadata).not.toHaveBeenCalled()
  })

  it('corrects only metadata on a finalized record and refuses a money change there', async () => {
    const transaction = makeRow({ is_finalized_statement: 1 })
    await saveTransactionEdit(
      actions,
      { transaction, initialSplits: [], data: valuesOf(transaction, { description: 'Market' }) },
      t
    )
    expect(actions.correctMetadata).toHaveBeenCalledExactlyOnceWith(
      'tx-1',
      expect.objectContaining({ description: 'Market' }),
      undefined
    )

    await expect(
      saveTransactionEdit(
        actions,
        { transaction, initialSplits: [], data: valuesOf(transaction, { amount: 26 }) },
        t
      )
    ).rejects.toThrow('correction.financialLocked')
    expect(actions.update).not.toHaveBeenCalled()
  })

  it('replaces split parts in integer centavos without touching the parent money', async () => {
    const transaction = makeRow({ has_splits: 1 })
    const splits = [recordedSplits[0], { ...recordedSplits[1], categoryId: 'fun' }]
    await saveTransactionEdit(
      actions,
      { transaction, initialSplits: recordedSplits, data: valuesOf(transaction), splits },
      t
    )
    expect(actions.correctMetadata).toHaveBeenCalledExactlyOnceWith('tx-1', expect.any(Object), [
      { categoryId: 'food', subcategoryId: null, amount: 1500, notes: null },
      { categoryId: 'fun', subcategoryId: null, amount: 1000, notes: null },
    ])
  })

  it('moves a split date through the ordinary update but never together with new parts', async () => {
    const transaction = makeRow({ has_splits: 1 })
    const data = valuesOf(transaction, { date: '2026-03-02' })
    await saveTransactionEdit(
      actions,
      { transaction, initialSplits: recordedSplits, data, splits: recordedSplits },
      t
    )
    expect(actions.update).toHaveBeenCalledExactlyOnceWith('tx-1', data)

    await expect(
      saveTransactionEdit(
        actions,
        {
          transaction,
          initialSplits: recordedSplits,
          data,
          splits: [recordedSplits[1], recordedSplits[0]],
        },
        t
      )
    ).rejects.toThrow('writeRefusal.dateAndSplitsSeparately')
    expect(actions.update).toHaveBeenCalledOnce()
  })
})

describe('toSplitRows', () => {
  it('turns recorded parts into editor rows', () => {
    const split = {
      id: 's1',
      transaction_id: 'tx-1',
      category_id: 'food',
      subcategory_id: 'coffee',
      amount: 1505,
      notes: null,
      created_at: '',
      category_name: 'Food',
      category_color: null,
      subcategory_name: 'Coffee',
    } as TransactionSplitWithCategory
    expect(toSplitRows([split])).toEqual([
      { categoryId: 'food', subcategoryId: 'coffee', amount: '15.05', notes: '' },
    ])
  })
})
