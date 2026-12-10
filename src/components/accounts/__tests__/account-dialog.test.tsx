import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AccountDialog } from '../account-dialog'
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

const mockCloseAccountDialog = vi.fn()
const mockAdd = vi.fn()
const mockUpdate = vi.fn()
const mockGetById = vi.fn()

vi.mock('@/stores/ui-store', () => ({
  useUIStore: () => ({
    accountDialogOpen: true,
    editingAccountId: null,
    closeAccountDialog: mockCloseAccountDialog,
  }),
}))

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    add: mockAdd,
    update: mockUpdate,
    getById: mockGetById,
  }),
}))

describe('AccountDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAdd.mockReset()
    mockUpdate.mockReset()
    mockGetById.mockReset()
    useCurrencyStore.setState({ mainCurrency: 'USD' })
  })

  it('prevents dialog closure while mutation is in flight', async () => {
    let resolveAdd: () => void = () => {}
    mockAdd.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveAdd = resolve
        })
    )

    render(<AccountDialog />)

    // Trigger the mutation by submitting the form
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('form.name'), 'Test Account')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    // Verify button shows loading state (dialog should stay open)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '...' })).toBeInTheDocument()
    })

    // Verify close was NOT called while loading
    expect(mockCloseAccountDialog).not.toHaveBeenCalled()

    await act(async () => {
      resolveAdd()
    })
  })

  it('asks before closing when the form has unsaved changes', async () => {
    const user = userEvent.setup()

    render(<AccountDialog />)

    await user.type(screen.getByLabelText('form.name'), 'Dirty Account')
    await user.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.getByTestId('discard-confirm')).toBeInTheDocument()
    expect(mockCloseAccountDialog).not.toHaveBeenCalled()

    await act(async () => {
      screen.getByText('Discard').click()
    })

    expect(mockCloseAccountDialog).toHaveBeenCalled()
  })

  it('asks before closing after only the currency was changed, with a translated prompt', async () => {
    HTMLElement.prototype.hasPointerCapture ??= () => false
    HTMLElement.prototype.setPointerCapture ??= () => {}
    HTMLElement.prototype.releasePointerCapture ??= () => {}
    HTMLElement.prototype.scrollIntoView ??= () => {}
    const user = userEvent.setup()
    render(<AccountDialog />)

    await user.click(screen.getByLabelText('form.currency'))
    await user.click(await screen.findByRole('option', { name: 'EUR' }))
    await user.keyboard('{Escape}')

    expect(await screen.findByTestId('discard-confirm')).toHaveTextContent('discard.title')
    expect(mockCloseAccountDialog).not.toHaveBeenCalled()
  })

  it('renders dialog with create mode title', () => {
    render(<AccountDialog />)

    // Title and description both render "addAccount"
    const elements = screen.getAllByText('addAccount')
    expect(elements.length).toBeGreaterThanOrEqual(1)
  })

  it('renders form inside dialog', () => {
    render(<AccountDialog />)

    // The form fields are rendered (proving the dialog is open)
    expect(screen.getByLabelText('form.name')).toBeInTheDocument()
  })

  it('calls add and shows success toast on create submit', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockAdd.mockResolvedValueOnce(undefined)
    render(<AccountDialog />)

    await user.type(screen.getByLabelText('form.name'), 'New Account')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(mockAdd).toHaveBeenCalled()
      expect(toast.success).toHaveBeenCalledWith('toast.created')
      expect(mockCloseAccountDialog).toHaveBeenCalled()
    })
  })

  it('shows error toast when add throws', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockAdd.mockRejectedValueOnce(new Error('DB error'))
    render(<AccountDialog />)

    await user.type(screen.getByLabelText('form.name'), 'Failing Account')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('DB error')
    })
  })
})
