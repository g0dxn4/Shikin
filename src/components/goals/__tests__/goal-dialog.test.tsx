import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GoalDialog } from '../goal-dialog'

import { useCurrencyStore } from '@/stores/currency-store'
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: ({
    open,
    title,
    onConfirm,
  }: {
    open: boolean
    title: string
    onConfirm: () => void
  }) =>
    open ? (
      <div data-testid="discard-confirm">
        <span>{title}</span>
        <button onClick={onConfirm}>Discard</button>
      </div>
    ) : null,
}))

const mockCloseGoalDialog = vi.fn()
const mockAdd = vi.fn()
const mockUpdate = vi.fn()
const mockGetById = vi.fn()
let editingGoalId: string | null = null

vi.mock('@/stores/ui-store', () => ({
  useUIStore: () => ({
    goalDialogOpen: true,
    editingGoalId,
    closeGoalDialog: mockCloseGoalDialog,
  }),
}))

vi.mock('@/stores/goal-store', () => ({
  GoalChangedError: class extends Error {},
  useGoalStore: () => ({
    add: mockAdd,
    update: mockUpdate,
    getById: mockGetById,
  }),
}))

const mockFetchAccounts = vi.fn().mockResolvedValue(undefined)

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: [],
    isLoading: false,
    fetchError: null,
    fetch: mockFetchAccounts,
  }),
}))

describe('GoalDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useCurrencyStore.setState({ mainCurrency: 'USD', preferredCurrency: 'USD', manualRates: [] })
    mockAdd.mockReset()
    mockUpdate.mockReset()
    mockGetById.mockReset()
    editingGoalId = null
  })

  it.each(['changed', 'deleted'])(
    'keeps the opening goal and the unsaved draft when a refresh shows it was %s',
    async (change) => {
      const { GoalChangedError } = await import('@/stores/goal-store')
      const { toast } = await import('sonner')
      editingGoalId = 'g'
      const opened = {
        id: 'g',
        name: 'Reserve',
        target_amount: 50000,
        current_amount: 10000,
        currency: 'USD',
      }
      mockGetById.mockReturnValue(opened)
      mockUpdate.mockRejectedValueOnce(new GoalChangedError())
      const user = userEvent.setup()
      const view = render(<GoalDialog />)
      const name = screen.getByLabelText('form.name')
      await user.type(name, ' renamed')
      mockGetById.mockReturnValue(
        change === 'deleted' ? undefined : { ...opened, current_amount: 11000 }
      )
      view.rerender(<GoalDialog />)
      await user.click(screen.getByRole('button', { name: 'actions.save' }))
      expect(mockUpdate).toHaveBeenCalledWith(
        'g',
        expect.objectContaining({ currentAmount: 100 }),
        opened
      )
      expect(await screen.findByRole('alert')).toHaveTextContent('error.changed')
      expect(name).toHaveValue('Reserve renamed')
      expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()
      expect(mockCloseGoalDialog).not.toHaveBeenCalled()
      expect(toast.success).not.toHaveBeenCalled()
      await user.keyboard('{Escape}')
      await screen.findByText('discard.title')
    }
  )

  it('constrains the dialog with a local vertical scroller', () => {
    render(<GoalDialog />)

    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toMatch(/max-h-\[calc\(100dvh-2rem\)\]/)
    expect(dialog.className).toContain('overflow-y-auto')
    expect(dialog.className).toContain('max-w-md')
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeInTheDocument()
  })

  it('prevents dialog closure while mutation is in flight', async () => {
    let resolveAdd: () => void = () => {}
    mockAdd.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveAdd = resolve
        })
    )

    render(<GoalDialog />)

    // Fill the form and submit
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('form.name'), 'Test Goal')
    await user.type(screen.getByLabelText('form.targetAmountWithCurrency'), '1000')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    // Verify the button shows loading state (dialog should stay open)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /actions\.saving/i })).toBeInTheDocument()
    })

    // Verify close was NOT called while loading
    expect(mockCloseGoalDialog).not.toHaveBeenCalled()

    await act(async () => {
      resolveAdd()
    })
  })

  it('asks before closing when the form has unsaved changes', async () => {
    const user = userEvent.setup()

    render(<GoalDialog />)

    await user.type(screen.getByLabelText('form.name'), 'Dirty Goal')
    await user.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.getByTestId('discard-confirm')).toBeInTheDocument()
    expect(mockCloseGoalDialog).not.toHaveBeenCalled()

    await act(async () => {
      screen.getByText('Discard').click()
    })

    expect(mockCloseGoalDialog).toHaveBeenCalled()
  })

  it('closes dialog after successful mutation', async () => {
    mockAdd.mockResolvedValueOnce(undefined)

    render(<GoalDialog />)

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('form.name'), 'Test Goal')
    await user.type(screen.getByLabelText('form.targetAmountWithCurrency'), '1000')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(mockCloseGoalDialog).toHaveBeenCalled()
    })
  })

  it('shows specific error toast when mutation throws', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockAdd.mockRejectedValueOnce(new Error('Goal DB error'))

    render(<GoalDialog />)

    await user.type(screen.getByLabelText('form.name'), 'Failing Goal')
    await user.type(screen.getByLabelText('form.targetAmountWithCurrency'), '1000')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Goal DB error')
    })
    expect(mockCloseGoalDialog).not.toHaveBeenCalled()
  })
})
