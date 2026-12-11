import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TransactionForm } from '../transaction-form'
import type { TransactionWithDetails } from '@/stores/transaction-store'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

const mockFetchAccounts = vi.fn().mockResolvedValue(undefined)
const mockFetchCategories = vi.fn().mockResolvedValue(undefined)
let mockAccountsFetchError: string | null = null
let mockCategoriesFetchError: string | null = null

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: [
      { id: 'acc-1', name: 'Checking', currency: 'USD' },
      { id: 'acc-2', name: 'Savings', currency: 'EUR' },
      { id: 'acc-3', name: 'Wallet', currency: 'MXN' },
    ],
    isLoading: false,
    fetchError: mockAccountsFetchError,
    fetch: mockFetchAccounts,
  }),
}))

vi.mock('@/stores/category-store', () => ({
  useCategoryStore: () => ({
    categories: [
      { id: 'cat-1', name: 'Food', type: 'expense', color: '#ff0000', sort_order: 1 },
      { id: 'cat-2', name: 'Salary', type: 'income', color: '#00ff00', sort_order: 2 },
      { id: 'cat-3', name: 'Transport', type: 'expense', color: null, sort_order: 3 },
    ],
    isLoading: false,
    fetchError: mockCategoriesFetchError,
    fetch: mockFetchCategories,
  }),
}))

const fxMocks = vi.hoisted(() => ({
  getLatestTransactionFxEvidence: vi.fn().mockResolvedValue(null),
  previewTransactionFxInput: vi.fn(),
}))
vi.mock('@/lib/transaction-fx', () => fxMocks)

vi.mock('@/stores/categorization-store', () => ({
  useCategorizationStore: () => ({
    suggestCategory: vi.fn().mockResolvedValue(null),
    rules: [],
    isLoading: false,
    loadRules: vi.fn(),
    deleteRule: vi.fn(),
  }),
}))

const subcategoryMocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@/lib/transaction-subcategories', () => ({
  readTransactionSubcategories: subcategoryMocks.read,
}))

function nativeSelectWith(value: string): HTMLSelectElement {
  return [...document.querySelectorAll('select')].find((select) =>
    [...select.options].some((option) => option.value === value)
  ) as HTMLSelectElement
}

const editable: TransactionWithDetails = {
  id: 'tx-sub',
  account_id: 'acc-1',
  category_id: 'cat-1',
  subcategory_id: 'sub-1',
  type: 'expense',
  amount: 1200,
  currency: 'USD',
  description: 'Espresso',
  notes: null,
  date: '2024-06-15',
  tags: '',
  is_recurring: 0,
  transfer_to_account_id: null,
  created_at: '2024-06-15T00:00:00Z',
  updated_at: '2024-06-15T00:00:00Z',
  account_name: 'Checking',
}

describe('TransactionForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAccountsFetchError = null
    mockCategoriesFetchError = null
    fxMocks.getLatestTransactionFxEvidence.mockResolvedValue(null)
    // A preview timer can still fire after a test ends; it must always get a promise back.
    fxMocks.previewTransactionFxInput.mockReset().mockRejectedValue(new Error('No preview here'))
    subcategoryMocks.read.mockResolvedValue([])
  })

  it('states the split balance in the entered currency, never a borrowed dollar sign', async () => {
    const user = userEvent.setup()
    render(
      <TransactionForm
        transaction={{ ...editable, account_id: 'acc-3', currency: 'MXN', amount: 10000 }}
        onSubmit={vi.fn()}
      />
    )
    await user.click(screen.getByRole('button', { name: 'split.toggle' }))
    expect(screen.getByText('split.remaining: MX$100.00')).toBeInTheDocument()

    await user.type(screen.getByLabelText('form.amount 1'), '150')
    expect(screen.getByText('split.overAllocated MX$50.00')).toBeInTheDocument()
  })

  it('shows the bare split balance while the currency is unknown', async () => {
    const user = userEvent.setup()
    render(<TransactionForm onSubmit={vi.fn()} />)
    await user.type(screen.getByLabelText('form.amount'), '25')
    await user.click(screen.getByRole('button', { name: 'form.moreOptions' }))
    await user.click(screen.getByRole('button', { name: 'split.toggle' }))
    const remaining = screen.getByText(/^split\.remaining:/)
    expect(remaining).toHaveTextContent('split.remaining: 25.00')
    expect(remaining).not.toHaveTextContent('$')
  })

  it('renders the essential fields and folds currency, split, and notes for a new entry', async () => {
    const user = userEvent.setup()
    render(<TransactionForm onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.amount')).toBeInTheDocument()
    expect(screen.getByLabelText('form.description')).toBeInTheDocument()
    expect(screen.getByLabelText('form.date')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeInTheDocument()
    expect(screen.queryByLabelText('form.notes')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'split.toggle' })).not.toBeInTheDocument()

    const more = screen.getByRole('button', { name: 'form.moreOptions' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await user.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText('form.notes')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'split.toggle' })).toBeInTheDocument()
    expect(document.querySelector('#tx-input-currency')).toBeInTheDocument()
  })

  it('keeps Save reachable in a sticky footer', () => {
    render(<TransactionForm onSubmit={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'actions.save' }).parentElement).toHaveClass(
      'sticky',
      'bottom-0'
    )
  })

  it('pins Cancel and Save below a scrolling body when edited in place', async () => {
    const onCancel = vi.fn()
    render(<TransactionForm transaction={editable} onSubmit={vi.fn()} onCancel={onCancel} />)
    const save = screen.getByRole('button', { name: 'actions.save' })
    const cancel = screen.getByRole('button', { name: 'actions.cancel' })
    const footer = save.parentElement as HTMLElement
    expect(cancel.parentElement).toBe(footer)
    expect(footer).not.toHaveClass('sticky')
    const body = document.querySelector('[data-transaction-edit-body]') as HTMLElement
    expect(body).toHaveClass('overflow-y-auto', 'min-h-0', 'flex-1')
    expect(body).toContainElement(screen.getByLabelText('form.amount'))
    expect(body).not.toContainElement(footer)
    expect(footer.parentElement?.tagName).toBe('FORM')
    await userEvent.setup().click(cancel)
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('fills the height under the fields with trailing context in the scrolling body', () => {
    render(
      <TransactionForm
        transaction={editable}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        trailing={<section data-testid="trailing">Related</section>}
      />
    )
    const body = document.querySelector('[data-transaction-edit-body]') as HTMLElement
    expect(body).toHaveClass('flex', 'flex-col')
    const [fields, trailing] = Array.from(body.children)
    expect(fields).toHaveClass('shrink-0', '@container')
    expect(fields).toContainElement(screen.getByLabelText('form.amount'))
    expect(trailing).toBe(screen.getByTestId('trailing'))
  })

  it.each([
    ['inline', { onCancel: vi.fn() }],
    ['dialog', {}],
  ])('stacks paired fields one per row when the %s form is narrower than 25rem', (_, props) => {
    render(<TransactionForm transaction={editable} onSubmit={vi.fn()} {...props} />)
    for (const label of ['form.account', 'form.date']) {
      const row = screen.getByText(label).closest('.grid') as HTMLElement
      expect(row).toHaveClass('@min-[25rem]:grid-cols-2')
      expect(row).not.toHaveClass('grid-cols-2')
      expect(row).not.toHaveClass('sm:grid-cols-2')
      // The query reads the form's own width, not the window's.
      expect(row.parentElement?.closest('.\\@container')).not.toBeNull()
    }
  })

  it('does not assume a currency before an account is chosen', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<TransactionForm onSubmit={onSubmit} />)
    await user.click(screen.getByRole('button', { name: 'form.moreOptions' }))

    const inputCurrency = document.querySelector('#tx-input-currency') as HTMLElement
    expect(inputCurrency).toHaveTextContent('form.currencyPlaceholder')
    expect(inputCurrency).not.toHaveTextContent('USD')

    fireEvent.change(nativeSelectWith('acc-2'), { target: { value: 'acc-2' } })
    await waitFor(() => expect(inputCurrency).toHaveTextContent('EUR'))

    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('reads only the stored category subcategories and shows the stored choice', async () => {
    subcategoryMocks.read.mockResolvedValue([{ id: 'sub-1', name: 'Coffee shops' }])
    render(<TransactionForm transaction={editable} onSubmit={vi.fn()} />)

    await waitFor(() => expect(subcategoryMocks.read).toHaveBeenCalledWith('cat-1'))
    await waitFor(() => {
      const select = nativeSelectWith('sub-1')
      expect(select.value).toBe('sub-1')
      expect([...select.options].map((option) => option.text)).toContain('Coffee shops')
    })
    expect(subcategoryMocks.read).toHaveBeenCalledTimes(1)
  })

  it('clears the subcategory and its list when the category changes', async () => {
    subcategoryMocks.read.mockImplementation(async (categoryId: string) =>
      categoryId === 'cat-1' ? [{ id: 'sub-1', name: 'Coffee shops' }] : []
    )
    render(<TransactionForm transaction={editable} onSubmit={vi.fn()} />)
    await waitFor(() => expect(nativeSelectWith('sub-1').value).toBe('sub-1'))

    fireEvent.change(nativeSelectWith('cat-3'), { target: { value: 'cat-3' } })
    await waitFor(() => expect(subcategoryMocks.read).toHaveBeenLastCalledWith('cat-3'))
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('select')].some((select) =>
          [...select.options].some((option) => option.value === 'sub-1')
        )
      ).toBe(false)
    )
  })

  it('explains a failed subcategory read instead of showing an empty list as complete', async () => {
    subcategoryMocks.read.mockRejectedValue(new Error('locked'))
    render(<TransactionForm transaction={editable} onSubmit={vi.fn()} />)
    expect(await screen.findByText('form.subcategoriesFailed')).toHaveAttribute('role', 'alert')
  })

  it('calls fetchAccounts and fetchCategories on mount', () => {
    render(<TransactionForm onSubmit={vi.fn()} />)

    expect(mockFetchAccounts).toHaveBeenCalled()
    expect(mockFetchCategories).toHaveBeenCalled()
  })

  it('has correct create mode defaults', () => {
    render(<TransactionForm onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.description')).toHaveValue('')
  })

  it('populates fields in edit mode', () => {
    const transaction: TransactionWithDetails = {
      id: 'tx-1',
      account_id: 'acc-1',
      category_id: 'cat-1',
      subcategory_id: null,
      type: 'income',
      amount: 5000, // 50.00 in centavos
      currency: 'USD',
      description: 'Freelance work',
      notes: 'Some notes',
      date: '2024-06-15',
      tags: '',
      is_recurring: 0,
      transfer_to_account_id: null,
      created_at: '2024-06-15T00:00:00Z',
      updated_at: '2024-06-15T00:00:00Z',
      account_name: 'Checking',
      category_name: 'Salary',
      category_color: '#00ff00',
    }

    render(<TransactionForm transaction={transaction} onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.description')).toHaveValue('Freelance work')
    expect(screen.getByLabelText('form.amount')).toHaveValue('50.00')
    expect(screen.getByLabelText('form.date')).toHaveValue('2024-06-15')
    expect(screen.getByLabelText('form.notes')).toHaveValue('Some notes')
  })

  describe('original FX input read', () => {
    const evidenceRow = {
      id: 'evidence-1',
      transaction_id: 'tx-sub',
      original_transaction_id: 'tx-sub',
      original_account_id: 'acc-1',
      transaction_type: 'expense',
      status: 'posted',
      ledger_treatment: 'normal',
      input_amount_centavos: 1000,
      input_currency: 'EUR',
      account_amount_centavos: 1100,
      account_currency: 'USD',
      account_balance_delta_centavos: -1100,
      transaction_date: '2024-06-15',
      rate_id: 'rate-1',
      rate_decimal: '1.1',
      created_at: '2024-06-15T00:00:00Z',
    }
    const foreign = { ...editable, amount: 1100 }

    it('locks the amount until the original input is read, then starts clean from it', async () => {
      const user = userEvent.setup()
      const onDirtyChange = vi.fn()
      let resolveHeld!: (value: unknown) => void
      const held = new Promise<unknown>((resolve) => {
        resolveHeld = resolve
      })
      fxMocks.getLatestTransactionFxEvidence.mockReturnValueOnce(held)
      render(
        <TransactionForm transaction={foreign} onSubmit={vi.fn()} onDirtyChange={onDirtyChange} />
      )
      const amount = screen.getByLabelText('form.amount')

      expect(amount).toHaveAttribute('readonly')
      expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()
      await user.type(amount, '99')
      expect(amount).toHaveValue('11.00')

      await act(async () => resolveHeld(evidenceRow))
      await waitFor(() => expect(amount).not.toHaveAttribute('readonly'))
      expect(amount).toHaveValue('10.00')
      expect(nativeSelectWith('EUR')).toHaveValue('EUR')
      expect(onDirtyChange).toHaveBeenLastCalledWith(false)

      await user.clear(amount)
      await user.type(amount, '25')
      expect(amount).toHaveValue('25')
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
    })

    it('keeps an edit typed before the original input arrives as an unsaved change', async () => {
      const user = userEvent.setup()
      const onDirtyChange = vi.fn()
      let resolveHeld!: (value: unknown) => void
      const held = new Promise<unknown>((resolve) => {
        resolveHeld = resolve
      })
      fxMocks.getLatestTransactionFxEvidence.mockReturnValueOnce(held)
      render(
        <TransactionForm transaction={foreign} onSubmit={vi.fn()} onDirtyChange={onDirtyChange} />
      )
      const description = screen.getByLabelText('form.description')
      await user.type(description, ' extra')
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

      await act(async () => resolveHeld(evidenceRow))
      await waitFor(() =>
        expect(screen.getByLabelText('form.amount')).not.toHaveAttribute('readonly')
      )

      expect(screen.getByLabelText('form.amount')).toHaveValue('10.00')
      expect(description).toHaveValue(`${foreign.description} extra`)
      expect(onDirtyChange).toHaveBeenLastCalledWith(true)

      await user.clear(description)
      await user.type(description, foreign.description)
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    })

    it('says so and keeps the amount locked when the read fails, until a retry succeeds', async () => {
      const user = userEvent.setup()
      fxMocks.getLatestTransactionFxEvidence.mockRejectedValueOnce(new Error('database busy'))
      render(<TransactionForm transaction={foreign} onSubmit={vi.fn()} />)

      expect(await screen.findByText('fx.evidenceReadFailed')).toBeInTheDocument()
      expect(screen.getByLabelText('form.amount')).toHaveAttribute('readonly')
      expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()

      fxMocks.getLatestTransactionFxEvidence.mockResolvedValueOnce(evidenceRow)
      await user.click(screen.getByRole('button', { name: 'fx.evidenceRetry' }))

      await waitFor(() =>
        expect(screen.getByLabelText('form.amount')).not.toHaveAttribute('readonly')
      )
      expect(screen.getByLabelText('form.amount')).toHaveValue('10.00')
      expect(screen.queryByText('fx.evidenceReadFailed')).not.toBeInTheDocument()
    })
  })

  describe('unsaved-change tracking for selectors', () => {
    const settled = () =>
      waitFor(() => expect(screen.getByLabelText('form.amount')).not.toHaveAttribute('readonly'))
    const selectWithOptions = (...values: string[]) =>
      [...document.querySelectorAll('select')].find((select) =>
        values.every((value) => [...select.options].some((option) => option.value === value))
      )!

    it('marks an account-only change as unsaved and clears it when put back', async () => {
      const onDirtyChange = vi.fn()
      render(
        <TransactionForm transaction={editable} onSubmit={vi.fn()} onDirtyChange={onDirtyChange} />
      )
      await settled()
      expect(onDirtyChange).toHaveBeenLastCalledWith(false)

      const account = selectWithOptions('acc-1', 'acc-2', 'acc-3')
      fireEvent.change(account, { target: { value: 'acc-2' } })
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
      fireEvent.change(account, { target: { value: 'acc-1' } })
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    })

    it('marks a type-only change as unsaved', async () => {
      const onDirtyChange = vi.fn()
      render(
        <TransactionForm transaction={editable} onSubmit={vi.fn()} onDirtyChange={onDirtyChange} />
      )
      await settled()

      fireEvent.change(nativeSelectWith('transfer'), { target: { value: 'income' } })
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
    })

    it('marks a destination-only change as unsaved', async () => {
      const onDirtyChange = vi.fn()
      render(
        <TransactionForm
          transaction={{
            ...editable,
            type: 'transfer',
            category_id: null,
            subcategory_id: null,
            transfer_to_account_id: 'acc-2',
          }}
          onSubmit={vi.fn()}
          onDirtyChange={onDirtyChange}
        />
      )
      await settled()
      expect(onDirtyChange).toHaveBeenLastCalledWith(false)

      fireEvent.change(selectWithOptions('__none__', 'acc-2', 'acc-3'), {
        target: { value: 'acc-3' },
      })
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
    })
  })

  it('amount input has font-heading text-2xl class', () => {
    render(<TransactionForm onSubmit={vi.fn()} />)

    const amountInput = screen.getByLabelText('form.amount')
    expect(amountInput).toHaveClass('font-heading', 'text-2xl')
  })

  it('disables submit and shows "..." when isLoading', () => {
    render(<TransactionForm onSubmit={vi.fn()} isLoading />)

    const btn = screen.getByRole('button', { name: '...' })
    expect(btn).toBeDisabled()
  })

  it('shows prerequisite error and disables submit when account/category loads fail', () => {
    mockAccountsFetchError = 'Accounts unavailable'
    mockCategoriesFetchError = 'Categories unavailable'

    render(<TransactionForm onSubmit={vi.fn()} />)

    expect(screen.getByText('prerequisites.title')).toBeInTheDocument()
    expect(screen.getByText('prerequisites.accounts: Accounts unavailable')).toBeInTheDocument()
    expect(screen.getByText('prerequisites.categories: Categories unavailable')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()
  })

  it('does not block transfer submission when only categories fail', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    mockCategoriesFetchError = 'Categories unavailable'

    const transaction: TransactionWithDetails = {
      id: 'tx-transfer',
      account_id: 'acc-1',
      category_id: null,
      subcategory_id: null,
      type: 'transfer',
      amount: 1000,
      currency: 'USD',
      description: 'Move money',
      notes: null,
      date: '2024-06-15',
      tags: '',
      is_recurring: 0,
      transfer_to_account_id: 'acc-2',
      created_at: '2024-06-15T00:00:00Z',
      updated_at: '2024-06-15T00:00:00Z',
      account_name: 'Checking',
      transfer_to_account_name: 'Savings',
    }

    render(<TransactionForm transaction={transaction} onSubmit={onSubmit} />)

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'actions.save' })).not.toBeDisabled()
    )

    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'transfer', transferToAccountId: 'acc-2' })
      )
    })
  })

  it('does not block uncategorized submission when only categories fail', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    mockCategoriesFetchError = 'Categories unavailable'

    const transaction: TransactionWithDetails = {
      id: 'tx-expense',
      account_id: 'acc-1',
      category_id: null,
      subcategory_id: null,
      type: 'expense',
      amount: 2550,
      currency: 'USD',
      description: 'Groceries',
      notes: null,
      date: '2024-06-15',
      tags: '',
      is_recurring: 0,
      transfer_to_account_id: null,
      created_at: '2024-06-15T00:00:00Z',
      updated_at: '2024-06-15T00:00:00Z',
      account_name: 'Checking',
    }

    render(<TransactionForm transaction={transaction} onSubmit={onSubmit} />)

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'actions.save' })).not.toBeDisabled()
    )

    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'expense', categoryId: null })
      )
    })
  })

  it('shows validation error for empty required fields on submit', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<TransactionForm onSubmit={onSubmit} />)

    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      // amount is required (positive), description is required (min 1)
      expect(onSubmit).not.toHaveBeenCalled()
    })
  })

  it('calls onSubmit with valid form values when editing', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()

    const transaction: TransactionWithDetails = {
      id: 'tx-1',
      account_id: 'acc-1',
      category_id: null,
      subcategory_id: null,
      type: 'expense',
      amount: 2550,
      currency: 'USD',
      description: 'Groceries',
      notes: null,
      date: '2024-06-15',
      tags: '',
      is_recurring: 0,
      transfer_to_account_id: null,
      created_at: '2024-06-15T00:00:00Z',
      updated_at: '2024-06-15T00:00:00Z',
      account_name: 'Checking',
    }

    render(<TransactionForm transaction={transaction} onSubmit={onSubmit} />)

    await waitFor(() => expect(screen.getByRole('button', { name: 'actions.save' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 25.5,
          description: 'Groceries',
          type: 'expense',
        })
      )
    })
  })

  it('saves a pre-filled amount unchanged, reads thousands commas, and refuses a decimal comma', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<TransactionForm transaction={{ ...editable, amount: 940960 }} onSubmit={onSubmit} />)
    const amount = screen.getByLabelText('form.amount')
    expect(amount).toHaveValue('9,409.60')
    // The amount unlocks once the original input has been read.
    await waitFor(() => expect(amount).not.toHaveAttribute('readonly'))

    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 9409.6 }))
    )

    await user.clear(amount)
    await user.type(amount, '12,5')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    expect(await screen.findByText('amountInput.format')).toBeInTheDocument()
    expect(onSubmit).toHaveBeenCalledTimes(1)

    await user.clear(amount)
    await user.type(amount, '1,250')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 1250 }))
    )
  })

  it('requires and submits the exact foreign-input preview guard while disabling splits', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const acceptanceGuard = {
      version: 1 as const,
      inputAmountCentavos: 1000,
      inputCurrency: 'EUR',
      accountId: 'acc-1',
      accountCurrency: 'USD',
      mainCurrency: 'USD',
      transactionDate: '2024-06-15',
      transactionType: 'expense' as const,
      status: 'posted' as const,
      ledgerTreatment: 'normal' as const,
      accountAmountCentavos: 1100,
      rateId: 'rate-1',
      effectiveFrom: '2024-06-01',
      rateDecimal: '1.1',
      direction: 'EUR->USD',
    }
    fxMocks.previewTransactionFxInput.mockResolvedValue({
      inputAmountCentavos: 1000,
      inputCurrency: 'EUR',
      accountId: 'acc-1',
      accountCurrency: 'USD',
      mainCurrency: 'USD',
      transactionDate: '2024-06-15',
      transactionType: 'expense',
      status: 'posted',
      ledgerTreatment: 'normal',
      accountAmountCentavos: 1100,
      accountBalanceDeltaCentavos: -1100,
      conversion: {
        complete: true,
        amountCentavos: 1100,
        missingReason: null,
        fromCurrency: 'EUR',
        toCurrency: 'USD',
        asOfDate: '2024-06-15',
        rateId: 'rate-1',
        effectiveFrom: '2024-06-01',
        rateDecimal: '1.1',
        direction: 'EUR->USD',
      },
      acceptanceGuard,
    })

    render(<TransactionForm onSubmit={onSubmit} />)
    await user.type(screen.getByLabelText('form.amount'), '10')
    await user.type(screen.getByLabelText('form.description'), 'Foreign lunch')
    fireEvent.change(screen.getByLabelText('form.date'), { target: { value: '2024-06-15' } })
    const selects = [...document.querySelectorAll('select')]
    const accountSelect = selects.find((select) =>
      [...select.options].some((option) => option.text === 'Checking')
    )!
    fireEvent.change(accountSelect, { target: { value: 'acc-1' } })
    await user.click(screen.getByRole('button', { name: 'form.moreOptions' }))
    const currencySelect = [...document.querySelectorAll('select')].find((select) =>
      [...select.options].some((option) => option.value === 'EUR')
    )!
    fireEvent.change(currencySelect, { target: { value: 'EUR' } })

    expect(screen.getByRole('button', { name: 'split.toggle' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()
    expect(await screen.findByText('fx.previewTitle')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'actions.save' })).not.toBeDisabled()
    )
    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 10,
          inputCurrency: 'EUR',
          fxAcceptanceGuard: acceptanceGuard,
        })
      )
    )
  })

  it('renders "form.categoryNone" option in category select', () => {
    render(<TransactionForm onSubmit={vi.fn()} />)

    // The None option is always rendered (may appear in trigger and hidden select)
    const noneElements = screen.getAllByText('form.categoryNone')
    expect(noneElements.length).toBeGreaterThanOrEqual(1)
  })

  describe('accessibility', () => {
    it('has proper label associations for all fields', async () => {
      render(<TransactionForm onSubmit={vi.fn()} />)
      await userEvent.setup().click(screen.getByRole('button', { name: 'form.moreOptions' }))

      // Check that all inputs have associated labels
      expect(screen.getByLabelText('form.amount')).toHaveAttribute('id', 'tx-amount')
      expect(screen.getByLabelText('form.description')).toHaveAttribute('id', 'tx-description')
      expect(screen.getByLabelText('form.date')).toHaveAttribute('id', 'tx-date')
      expect(screen.getByLabelText('form.notes')).toBeInTheDocument()
      expect(screen.getByLabelText('form.account')).toBeInTheDocument()
    })

    it('exposes aria-invalid and aria-describedby when validation fails', async () => {
      const user = userEvent.setup()
      render(<TransactionForm onSubmit={vi.fn()} />)

      // Submit empty form
      await user.click(screen.getByRole('button', { name: 'actions.save' }))

      await waitFor(() => {
        // Check error semantics on amount field
        const amountInput = screen.getByLabelText('form.amount')
        expect(amountInput).toHaveAttribute('aria-invalid', 'true')

        // Check error has role="alert" if present
        const amountError = document.querySelector('#tx-amount-error')
        if (amountError) {
          expect(amountError).toHaveAttribute('role', 'alert')
        }
      })
    })

    it('select triggers have proper id for label association', () => {
      render(<TransactionForm onSubmit={vi.fn()} />)

      // Account select should have id
      const accountSelect = document.querySelector('#tx-account')
      expect(accountSelect).toBeInTheDocument()
    })

    it('has accessible split toggle button', async () => {
      render(<TransactionForm onSubmit={vi.fn()} />)
      await userEvent.setup().click(screen.getByRole('button', { name: 'form.moreOptions' }))

      // Split toggle should be a button with accessible name
      const splitToggle = screen.getByRole('button', { name: 'split.toggle' })
      expect(splitToggle).toBeInTheDocument()
    })
  })
})
