import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TransactionWriteRefusalError, classificationCatalog } from '@shikin/finance-core'
import { toast } from 'sonner'
import type { TransactionPageRow } from '@/lib/transaction-query'
import { TransactionDialog } from '../transaction-dialog'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && 'accounts' in options ? `${key}:${String(options.accounts)}` : key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  correctMetadata: vi.fn(),
  getTransactionById: vi.fn(),
  getSplits: vi.fn(),
}))
vi.mock('@/stores/ui-store', () => ({
  useUIStore: () => ({
    transactionDialogOpen: true,
    editingTransactionId: 'tx',
    closeTransactionDialog: vi.fn(),
    openTransactionDialog: vi.fn(),
  }),
}))
vi.mock('@/stores/transaction-store', () => ({
  useTransactionStore: Object.assign(
    () => ({
      add: vi.fn(),
      addWithSplits: vi.fn(),
      update: mocks.update,
      correctMetadata: mocks.correctMetadata,
      remove: vi.fn(),
    }),
    { getState: () => ({ fetchError: null }) }
  ),
}))
vi.mock('@/stores/account-store', () => ({
  useAccountStore: Object.assign(
    () => ({
      accounts: [{ id: 'acc-1', name: 'Checking', currency: 'USD' }],
      isLoading: false,
      fetchError: null,
      fetch: vi.fn().mockResolvedValue(undefined),
    }),
    {
      getState: () => ({
        getById: (id: string) => (id === 'acc-old' ? { id, name: 'Old card' } : undefined),
      }),
    }
  ),
}))
vi.mock('@/stores/category-store', () => ({
  useCategoryStore: () => ({
    categories: [{ id: 'cat-1', name: 'Food', type: 'expense', color: null, sort_order: 1 }],
    isLoading: false,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
  }),
}))
vi.mock('@/lib/split-service', () => ({ getSplits: mocks.getSplits }))
vi.mock('@/lib/transaction-query', () => ({ getTransactionById: mocks.getTransactionById }))
vi.mock('@/lib/transaction-query-events', () => ({ invalidateTransactionPage: vi.fn() }))
vi.mock('@/lib/transaction-fx', () => ({
  getLatestTransactionFxEvidence: vi.fn().mockResolvedValue(null),
  previewTransactionFxInput: vi.fn(),
}))
vi.mock('@/lib/consumption-service', () => ({
  readConsumptionClassificationContext: vi.fn().mockResolvedValue({
    allocations: [],
    purchaseOptions: [],
    classificationTypes: classificationCatalog([], []),
  }),
  setConsumptionClassification: vi.fn(),
  clearConsumptionClassification: vi.fn(),
}))
vi.mock('@/lib/import-identity-service', () => ({
  readLegacyImportIdentityTransaction: vi.fn(),
  previewLegacyImportIdentity: vi.fn(),
}))
vi.mock('@/lib/import-identity-actions', () => ({ bindLegacyImportIdentity: vi.fn() }))

const row: TransactionPageRow = {
  id: 'tx',
  account_id: 'acc-1',
  category_id: null,
  subcategory_id: null,
  type: 'expense',
  amount: 10000,
  currency: 'USD',
  description: 'Dinner',
  notes: null,
  date: '2026-01-02',
  tags: '',
  is_recurring: 0,
  transfer_to_account_id: null,
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  account_name: 'Checking',
  has_splits: 0,
}
const splitRow = { ...row, has_splits: 1 }
const storedSplits = [
  { id: 's1', transaction_id: 'tx', category_id: 'cat-1', amount: 6000, notes: null },
  { id: 's2', transaction_id: 'tx', category_id: 'cat-1', amount: 4000, notes: null },
]

async function openEditor(transaction: TransactionPageRow) {
  mocks.getTransactionById.mockResolvedValue(transaction)
  await act(async () => render(<TransactionDialog />))
  // Edit mode shows while the original FX input is still being read; Save waits for that.
  return waitFor(() => {
    const save = screen.getByRole('button', { name: 'actions.save' })
    expect(save).toBeEnabled()
    return save
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.update.mockResolvedValue(undefined)
  mocks.correctMetadata.mockResolvedValue(undefined)
  mocks.getSplits.mockResolvedValue(storedSplits)
})

describe('split entries keep their date editable', () => {
  it('saves a date-only split change through the ordinary edit', async () => {
    const save = await openEditor(splitRow)
    const date = screen.getByLabelText('form.date')
    expect(date).toHaveProperty('readOnly', false)
    expect(screen.getByLabelText('form.amount')).toHaveProperty('readOnly', true)
    fireEvent.change(date, { target: { value: '2026-01-09' } })
    await userEvent.setup().click(save)

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        'tx',
        expect.objectContaining({ date: '2026-01-09', amount: 100, accountId: 'acc-1' })
      )
    )
    expect(mocks.correctMetadata).not.toHaveBeenCalled()
  })

  it('asks for the date and the split change to be saved separately', async () => {
    const save = await openEditor(splitRow)
    fireEvent.change(screen.getByLabelText('form.date'), { target: { value: '2026-01-09' } })
    fireEvent.change(screen.getByLabelText('form.amount 1'), { target: { value: '50.00' } })
    fireEvent.change(screen.getByLabelText('form.amount 2'), { target: { value: '50.00' } })
    await userEvent.setup().click(save)

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('writeRefusal.dateAndSplitsSeparately')
    )
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.correctMetadata).not.toHaveBeenCalled()
  })

  it('keeps a finalized split date locked', async () => {
    await openEditor({ ...splitRow, is_finalized_statement: 1 })
    expect(screen.getByLabelText('form.date')).toHaveProperty('readOnly', true)
  })
})

describe('store refusals reach the user as translated toasts', () => {
  it.each([
    ['invalid_date', [], 'writeRefusal.invalid_date'],
    ['recurring_rule_mismatch', [], 'writeRefusal.recurring_rule_mismatch'],
    [
      'archived_account_balance_mutation',
      ['acc-old', 'acc-gone'],
      'writeRefusal.archived_account_balance_mutation:Old card, acc-gone',
    ],
  ] as const)('shows %s from the edit save', async (reason, accountIds, message) => {
    mocks.update.mockRejectedValueOnce(
      new TransactionWriteRefusalError({
        success: false,
        reason,
        message: 'core message',
        accountIds: [...accountIds],
      })
    )
    const save = await openEditor(row)
    await userEvent.setup().click(save)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
  })
})

describe('stored rows with values the app no longer accepts', () => {
  const badRow = { ...row, date: '2026-02-30', amount: 200_000_000_000 }

  it('opens an impossible date and over-limit amount and saves an unrelated correction', async () => {
    const save = await openEditor(badRow)
    expect(screen.getByLabelText('form.amount')).toHaveValue('2,000,000,000.00')
    expect(screen.getByText('writeRefusal.storedInvalidDate')).toBeInTheDocument()
    const description = screen.getByLabelText('form.description')
    const user = userEvent.setup()
    await user.clear(description)
    await user.type(description, 'Fixed text')
    await user.click(save)

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        'tx',
        expect.objectContaining({
          description: 'Fixed text',
          date: '2026-02-30',
          amount: 2_000_000_000,
        })
      )
    )
  })

  it('saves a corrected date and amount for the bad row', async () => {
    const save = await openEditor(badRow)
    fireEvent.change(screen.getByLabelText('form.date'), { target: { value: '2026-02-28' } })
    expect(screen.queryByText('writeRefusal.storedInvalidDate')).not.toBeInTheDocument()
    const amount = screen.getByLabelText('form.amount')
    const user = userEvent.setup()
    await user.clear(amount)
    await user.type(amount, '25')
    await user.click(save)

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        'tx',
        expect.objectContaining({ date: '2026-02-28', amount: 25 })
      )
    )
  })

  it('refuses a newly entered amount above the ceiling in the form', async () => {
    const save = await openEditor(badRow)
    const amount = screen.getByLabelText('form.amount')
    const user = userEvent.setup()
    await user.clear(amount)
    await user.type(amount, '1500000000')
    await user.click(save)

    expect(await screen.findByText('writeRefusal.amount_out_of_range')).toBeInTheDocument()
    expect(amount).toHaveAttribute('aria-invalid', 'true')
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
