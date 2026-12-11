import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from '@/i18n'
import { TransactionForm } from '../transaction-form'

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
    categories: [],
    isLoading: false,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
  }),
}))

vi.mock('@/stores/categorization-store', () => ({
  useCategorizationStore: () => ({
    suggestCategory: vi.fn().mockResolvedValue(null),
    rules: [],
    isLoading: false,
    loadRules: vi.fn(),
    deleteRule: vi.fn(),
  }),
}))

vi.mock('@/lib/transaction-fx', () => ({
  getLatestTransactionFxEvidence: vi.fn().mockResolvedValue(null),
  previewTransactionFxInput: vi.fn(),
}))

vi.mock('@/lib/transaction-subcategories', () => ({
  readTransactionSubcategories: vi.fn().mockResolvedValue([]),
}))

describe('transaction form validation messages', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('es')
  })

  afterEach(async () => {
    localStorage.removeItem('i18nextLng')
    await i18n.changeLanguage('en')
  })

  it('names the missing account in Spanish, never in zod English, and follows a language switch', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<TransactionForm onSubmit={onSubmit} />)

    await user.click(await screen.findByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText('Elige una cuenta')).toBeInTheDocument()
    expect(screen.getByText('Este campo es obligatorio')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/Too small|Invalid input|expected string/)
    expect(onSubmit).not.toHaveBeenCalled()

    await i18n.changeLanguage('en')
    await user.click(await screen.findByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Choose an account')).toBeInTheDocument()
    expect(screen.getByText('This field is required')).toBeInTheDocument()
  })
})
