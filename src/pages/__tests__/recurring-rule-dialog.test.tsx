import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  RecurringRuleDialog,
  toRecurringRuleFormData,
} from '@/components/transactions/recurring-rule-dialog'
import dayjs from 'dayjs'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const mockFetch = vi.fn().mockResolvedValue(undefined)
const mockFetchRecurring = vi.fn().mockResolvedValue(undefined)
const mockCreateRule = vi.fn()
const mockUpdateRule = vi.fn()
const mockGetRecurringById = vi.fn()
const mockCloseRecurringDialog = vi.fn()
let mockEditingRecurringId: string | null = null
let mockAccounts: Record<string, unknown>[] = []

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

const mockRules = [
  {
    id: 'rule-1',
    description: 'Monthly Rent',
    amount: 150000,
    type: 'expense',
    frequency: 'monthly',
    next_date: dayjs().add(1, 'month').format('YYYY-MM-DD'),
    end_date: '2027-12-31',
    account_id: 'acc-1',
    account_name: 'Checking',
    category_id: 'cat-1',
    subcategory_id: 'sub-1',
    category_name: 'Housing',
    category_color: '#ff0000',
    notes: 'Existing note',
    tags: '',
    anchor_kind: 'fixed_day',
    active: 1,
  },
]

vi.mock('@/stores/ui-store', () => ({
  useUIStore: () => ({
    openTransactionDialog: vi.fn(),
    recurringDialogOpen: true,
    editingRecurringId: mockEditingRecurringId,
    openRecurringDialog: vi.fn(),
    closeRecurringDialog: mockCloseRecurringDialog,
  }),
}))

vi.mock('@/stores/recurring-store', () => ({
  useRecurringStore: () => ({
    rules: mockRules,
    isLoading: false,
    fetchError: null,
    fetch: mockFetchRecurring,
    create: mockCreateRule,
    update: mockUpdateRule,
    toggleActive: vi.fn(),
    getById: mockGetRecurringById,
  }),
}))

vi.mock('@/stores/transaction-store', () => ({
  useTransactionStore: () => ({
    transactions: [],
    isLoading: false,
    fetchError: null,
    fetch: mockFetch,
    remove: vi.fn(),
    isSplit: vi.fn().mockReturnValue(false),
    getSplits: vi.fn().mockResolvedValue([]),
  }),
}))

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: mockAccounts,
    isLoading: false,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
  }),
}))

vi.mock('@/stores/category-store', () => ({
  useCategoryStore: () => ({
    categories: [
      { id: 'cat-1', name: 'Housing', type: 'expense', color: '#ff0000' },
      { id: 'cat-2', name: 'Utilities', type: 'expense', color: '#00ff00' },
    ],
    isLoading: false,
    fetchError: null,
    fetch: vi.fn().mockResolvedValue(undefined),
  }),
}))

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false
  HTMLElement.prototype.setPointerCapture ??= () => {}
  HTMLElement.prototype.releasePointerCapture ??= () => {}
  HTMLElement.prototype.scrollIntoView ??= () => {}
})

describe('RecurringRuleDialog accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockEditingRecurringId = null
    mockAccounts = [{ id: 'acc-1', name: 'Checking', currency: 'USD' }]
    mockCreateRule.mockReset()
    mockUpdateRule.mockReset()
    mockGetRecurringById.mockReset()
  })

  it('renders form fields with proper label associations', () => {
    render(<RecurringRuleDialog />)

    // Check that labels are associated with inputs via htmlFor/id
    expect(screen.getByLabelText('form.type')).toBeInTheDocument()
    expect(screen.getByLabelText('recurring.form.amount')).toBeInTheDocument()
    expect(screen.getByLabelText('recurring.form.description')).toBeInTheDocument()
    expect(screen.getByLabelText('form.account')).toBeInTheDocument()
    expect(screen.getByLabelText('form.category')).toBeInTheDocument()
    expect(screen.getByLabelText('recurring.form.frequency')).toBeInTheDocument()
    expect(screen.getByLabelText('recurring.form.nextDate')).toBeInTheDocument()
  })

  it('has proper error semantics when validation fails', async () => {
    const user = userEvent.setup()
    render(<RecurringRuleDialog />)

    // Try to submit without filling required fields
    const submitBtn = screen.getByRole('button', { name: 'actions.save' })
    await user.click(submitBtn)

    // Wait for validation errors and check error semantics
    await waitFor(() => {
      // Check aria-invalid on invalid fields
      const amountInput = screen.getByLabelText('recurring.form.amount')
      expect(amountInput).toHaveAttribute('aria-invalid', 'true')

      // Check error messages have role="alert"
      const amountError = document.querySelector('#rec-amount-error')
      if (amountError) {
        expect(amountError).toHaveAttribute('role', 'alert')
      }
    })
  })

  it('exposes aria-describedby linking errors to inputs', async () => {
    const user = userEvent.setup()
    render(<RecurringRuleDialog />)

    // Submit empty form to trigger errors
    const submitBtn = screen.getByRole('button', { name: 'actions.save' })
    await user.click(submitBtn)

    // Check that invalid inputs reference error elements
    await waitFor(() => {
      const amountInput = screen.getByLabelText('recurring.form.amount')
      const ariaDescribedBy = amountInput.getAttribute('aria-describedby')

      // If there's an error, it should be referenced
      if (ariaDescribedBy) {
        const errorElement = document.getElementById(ariaDescribedBy)
        expect(errorElement).toBeInTheDocument()
        expect(errorElement).toHaveAttribute('role', 'alert')
      }
    })
  })

  it('has accessible name for save button', () => {
    render(<RecurringRuleDialog />)

    const saveButton = screen.getByRole('button', { name: 'actions.save' })
    expect(saveButton).toBeInTheDocument()
  })

  it('shows specific error toast when mutation throws', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockEditingRecurringId = 'rule-1'
    mockGetRecurringById.mockReturnValue(mockRules[0])
    mockUpdateRule.mockRejectedValueOnce(new Error('Recurring DB error'))

    render(<RecurringRuleDialog />)

    await waitFor(() => {
      expect(screen.getByLabelText('recurring.form.description')).toHaveValue('Monthly Rent')
    })
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Recurring DB error')
    })
    expect(mockCloseRecurringDialog).not.toHaveBeenCalled()
  })

  it('select triggers have proper id for label association', () => {
    render(<RecurringRuleDialog />)

    // Select triggers should have ids matching their labels
    const typeSelect = document.querySelector('#rec-type')
    expect(typeSelect).toBeInTheDocument()

    const accountSelect = document.querySelector('#rec-account')
    expect(accountSelect).toBeInTheDocument()

    const categorySelect = document.querySelector('#rec-category')
    expect(categorySelect).toBeInTheDocument()

    const frequencySelect = document.querySelector('#rec-frequency')
    expect(frequencySelect).toBeInTheDocument()
  })

  it('exposes end date and notes controls using existing transaction labels', () => {
    render(<RecurringRuleDialog />)

    expect(screen.getByLabelText('recurring.form.endDate')).toBeInTheDocument()
    expect(screen.getByLabelText('form.notes')).toBeInTheDocument()
  })

  it('preserves a hidden valid subcategory on unrelated save and can set end date and notes', async () => {
    const user = userEvent.setup()
    mockEditingRecurringId = 'rule-1'
    mockGetRecurringById.mockReturnValue(mockRules[0])
    mockUpdateRule.mockResolvedValueOnce(undefined)

    render(<RecurringRuleDialog />)

    await waitFor(() => {
      expect(screen.getByLabelText('recurring.form.description')).toHaveValue('Monthly Rent')
    })
    expect(screen.getByLabelText('recurring.form.endDate')).toHaveValue('2027-12-31')
    expect(screen.getByLabelText('form.notes')).toHaveValue('Existing note')

    await user.clear(screen.getByLabelText('form.notes'))
    await user.type(screen.getByLabelText('form.notes'), 'Updated note')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(mockUpdateRule).toHaveBeenCalledWith(
        'rule-1',
        expect.objectContaining({
          description: 'Monthly Rent',
          categoryId: 'cat-1',
          subcategoryId: 'sub-1',
          endDate: '2027-12-31',
          notes: 'Updated note',
        })
      )
    })
  })

  it('keeps typed edits when the same rule is re-read under a new identity, and resets for another rule', async () => {
    const user = userEvent.setup()
    mockEditingRecurringId = 'rule-1'
    mockGetRecurringById.mockReturnValue(mockRules[0])
    const { rerender } = render(<RecurringRuleDialog />)
    const description = screen.getByLabelText('recurring.form.description')
    await waitFor(() => expect(description).toHaveValue('Monthly Rent'))

    await user.clear(description)
    await user.type(description, 'Rent v2')
    // A store refetch returns an equal rule as a new object while the dialog stays open.
    mockGetRecurringById.mockReturnValue({ ...mockRules[0] })
    rerender(<RecurringRuleDialog />)
    expect(description).toHaveValue('Rent v2')
    expect(mockFetchRecurring).not.toHaveBeenCalled()

    mockEditingRecurringId = 'rule-2'
    mockGetRecurringById.mockReturnValue({ ...mockRules[0], id: 'rule-2', description: 'Gym' })
    rerender(<RecurringRuleDialog />)
    await waitFor(() => expect(description).toHaveValue('Gym'))
  })

  it('clears subcategory when category is none or changed, and empty end date/notes become null', () => {
    const existing = { category_id: 'cat-1', subcategory_id: 'sub-1' }
    const values = {
      type: 'expense' as const,
      amount: 1500,
      description: 'Monthly Rent',
      accountId: 'acc-1',
      frequency: 'monthly' as const,
      anchorKind: 'fixed_day' as const,
      nextDate: '2026-05-01',
      tags: '',
    }

    expect(
      toRecurringRuleFormData({ ...values, categoryId: null, endDate: '', notes: '  ' }, existing)
    ).toMatchObject({
      categoryId: null,
      subcategoryId: null,
      endDate: null,
      notes: null,
    })
    expect(
      toRecurringRuleFormData(
        { ...values, categoryId: 'cat-2', endDate: '2028-01-01', notes: 'Kept' },
        existing
      )
    ).toMatchObject({
      categoryId: 'cat-2',
      subcategoryId: null,
      endDate: '2028-01-01',
      notes: 'Kept',
    })
    expect(
      toRecurringRuleFormData(
        { ...values, categoryId: 'cat-1', endDate: '2027-12-31', notes: 'Existing note' },
        existing
      )
    ).toMatchObject({ categoryId: 'cat-1', subcategoryId: 'sub-1' })
  })

  describe('closing, late saves and eligible accounts', () => {
    const openFor = (rule: Record<string, unknown> = mockRules[0]) => {
      mockEditingRecurringId = String(rule.id)
      mockGetRecurringById.mockReturnValue(rule)
    }
    const editedDescription = async (user: ReturnType<typeof userEvent.setup>) => {
      const description = screen.getByLabelText('recurring.form.description')
      await waitFor(() => expect(description).toHaveValue('Monthly Rent'))
      await user.type(description, ' v2')
    }

    it('asks before discarding typed changes on Escape, and closes at once when nothing changed', async () => {
      const user = userEvent.setup()
      openFor()
      render(<RecurringRuleDialog />)
      await waitFor(() =>
        expect(screen.getByLabelText('recurring.form.description')).toHaveValue('Monthly Rent')
      )

      await user.keyboard('{Escape}')
      expect(mockCloseRecurringDialog).toHaveBeenCalledTimes(1)
      mockCloseRecurringDialog.mockClear()

      await editedDescription(user)
      await user.keyboard('{Escape}')
      expect(mockCloseRecurringDialog).not.toHaveBeenCalled()
      expect(await screen.findByText('dialog.discardTitle')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'dialog.keepEditing' }))
      expect(mockCloseRecurringDialog).not.toHaveBeenCalled()
      expect(screen.getByLabelText('recurring.form.description')).toHaveValue('Monthly Rent v2')

      await user.keyboard('{Escape}')
      await user.click(await screen.findByRole('button', { name: 'dialog.discardConfirm' }))
      expect(mockCloseRecurringDialog).toHaveBeenCalledTimes(1)
    })

    it('cannot be closed while the save is running, and closes once it succeeds', async () => {
      const user = userEvent.setup()
      openFor()
      const save = deferred<void>()
      mockUpdateRule.mockReturnValueOnce(save.promise)
      render(<RecurringRuleDialog />)
      await editedDescription(user)

      await user.click(screen.getByRole('button', { name: 'actions.save' }))
      await waitFor(() => expect(mockUpdateRule).toHaveBeenCalledTimes(1))
      await user.keyboard('{Escape}')
      expect(mockCloseRecurringDialog).not.toHaveBeenCalled()
      expect(screen.queryByText('dialog.discardTitle')).not.toBeInTheDocument()

      save.resolve()
      await waitFor(() => expect(mockCloseRecurringDialog).toHaveBeenCalledTimes(1))
    })

    it('does not close a different rule’s dialog when an earlier save finishes late', async () => {
      const user = userEvent.setup()
      openFor()
      const save = deferred<void>()
      mockUpdateRule.mockReturnValueOnce(save.promise)
      const { rerender } = render(<RecurringRuleDialog />)
      await editedDescription(user)
      await user.click(screen.getByRole('button', { name: 'actions.save' }))
      await waitFor(() => expect(mockUpdateRule).toHaveBeenCalledTimes(1))

      openFor({ ...mockRules[0], id: 'rule-2', description: 'Gym' })
      rerender(<RecurringRuleDialog />)
      await waitFor(() =>
        expect(screen.getByLabelText('recurring.form.description')).toHaveValue('Gym')
      )
      save.resolve()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'actions.save' })).toBeEnabled()
      )

      expect(mockCloseRecurringDialog).not.toHaveBeenCalled()
    })

    it('lists only active accounts that take transactions', async () => {
      const user = userEvent.setup()
      mockAccounts = [
        {
          id: 'acc-1',
          name: 'Checking',
          currency: 'USD',
          is_archived: 0,
          account_mode: 'transactional',
        },
        {
          id: 'acc-s',
          name: 'Broker',
          currency: 'USD',
          is_archived: 0,
          account_mode: 'snapshot_only',
        },
        {
          id: 'acc-a',
          name: 'Old bank',
          currency: 'USD',
          is_archived: 1,
          account_mode: 'transactional',
        },
      ]
      render(<RecurringRuleDialog />)

      await user.click(screen.getByLabelText('form.account'))
      const options = await screen.findAllByRole('option')
      expect(options.map((option) => option.textContent)).toEqual(['Checking'])
    })

    it('does not save a rule whose account can no longer post, and says why', async () => {
      const user = userEvent.setup()
      mockAccounts = [
        {
          id: 'acc-1',
          name: 'Checking',
          currency: 'USD',
          is_archived: 0,
          account_mode: 'transactional',
        },
        {
          id: 'acc-s',
          name: 'Broker',
          currency: 'USD',
          is_archived: 0,
          account_mode: 'snapshot_only',
        },
      ]
      openFor({ ...mockRules[0], account_id: 'acc-s' })
      render(<RecurringRuleDialog />)

      expect(await screen.findByText('dialog.accountUnavailable')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'actions.save' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('dialog.accountUnavailable')
      expect(mockUpdateRule).not.toHaveBeenCalled()
    })

    it('keeps a transfer rule read-only', () => {
      openFor({ ...mockRules[0], type: 'transfer' })
      render(<RecurringRuleDialog />)

      expect(screen.getByRole('alert')).toHaveTextContent('dialog.transferReadOnly')
      expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()
    })
  })
})
