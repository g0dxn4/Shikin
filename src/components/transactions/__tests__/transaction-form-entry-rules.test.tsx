import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TransactionForm } from '../transaction-form'
import type { TransactionWithDetails } from '@/stores/transaction-store'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))
vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: [{ id: 'acc-1', name: 'Checking', currency: 'USD' }],
    isLoading: false,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
  }),
}))
vi.mock('@/stores/category-store', () => ({
  useCategoryStore: () => ({
    categories: [
      { id: 'cat-1', name: 'Food', type: 'expense', color: null, sort_order: 1 },
      { id: 'cat-3', name: 'Transport', type: 'expense', color: null, sort_order: 2 },
      { id: 'cat-2', name: 'Salary', type: 'income', color: null, sort_order: 3 },
    ],
    isLoading: false,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
  }),
}))
vi.mock('@/stores/categorization-store', () => ({
  useCategorizationStore: () => ({ suggestCategory: vi.fn().mockResolvedValue(null) }),
}))
vi.mock('@/lib/transaction-fx', () => ({
  getLatestTransactionFxEvidence: vi.fn().mockResolvedValue(null),
  previewTransactionFxInput: vi.fn(),
}))

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false
  HTMLElement.prototype.setPointerCapture ??= () => {}
  HTMLElement.prototype.releasePointerCapture ??= () => {}
  HTMLElement.prototype.scrollIntoView ??= () => {}
})
beforeEach(() => vi.clearAllMocks())

const transaction: TransactionWithDetails = {
  id: 'tx-1',
  account_id: 'acc-1',
  category_id: 'cat-1',
  subcategory_id: 'sub-food',
  type: 'expense',
  amount: 2550,
  currency: 'USD',
  description: 'Groceries',
  notes: null,
  date: '2026-01-02',
  tags: '',
  is_recurring: 0,
  transfer_to_account_id: null,
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  account_name: 'Checking',
}

describe('TransactionForm entry rules', () => {
  it('clears the subcategory when the category changes', async () => {
    const onSubmit = vi.fn()
    const user = userEvent.setup()
    render(<TransactionForm transaction={transaction} onSubmit={onSubmit} />)

    await user.click(screen.getByRole('combobox', { name: 'form.category' }))
    await user.click(await screen.findByRole('option', { name: 'Transport' }))
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ categoryId: 'cat-3', subcategoryId: null })
      )
    )
  })

  it('clears the category and subcategory when the type changes', async () => {
    const onSubmit = vi.fn()
    const user = userEvent.setup()
    render(<TransactionForm transaction={transaction} onSubmit={onSubmit} />)

    await user.click(screen.getByRole('combobox', { name: 'form.type' }))
    await user.click(await screen.findByRole('option', { name: 'types.income' }))
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'income', categoryId: null, subcategoryId: null })
      )
    )
  })

  it('caps a newly entered amount at 1,000,000,000.00 inclusive', async () => {
    const onSubmit = vi.fn()
    const user = userEvent.setup()
    render(<TransactionForm onSubmit={onSubmit} />)
    const amount = screen.getByLabelText('form.amount')
    expect(amount).toHaveAttribute('max', '1000000000')

    await user.type(amount, '1000000000.01')
    await user.type(screen.getByLabelText('form.description'), 'Too much')
    await user.click(screen.getByRole('combobox', { name: 'form.account' }))
    await user.click(await screen.findByRole('option', { name: 'Checking' }))
    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    expect(await screen.findByText('writeRefusal.amount_out_of_range')).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()

    await user.clear(amount)
    await user.type(amount, '1000000000')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ amount: 1_000_000_000 }))
    )
  })
})
