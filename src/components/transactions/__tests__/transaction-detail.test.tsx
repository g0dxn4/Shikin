import { useState, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { TransactionDetail } from '../transaction-detail'
import { formatNativeMoney } from '@/lib/money'
import type * as QueryEvents from '@/lib/transaction-query-events'
import type { TransactionPageRow } from '@/lib/transaction-query'
import type { TransactionFormValues } from '../transaction-form'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
    i18n: { language: 'en' },
  }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: ({
    open,
    description,
    onConfirm,
  }: {
    open: boolean
    description: string
    onConfirm: () => void
  }) =>
    open ? (
      <div role="alertdialog" aria-label={description}>
        <button onClick={onConfirm}>Confirm delete</button>
      </div>
    ) : null,
}))
vi.mock('../legacy-import-identity-dialog', () => ({
  LegacyImportIdentityAction: ({ onChanged }: { onChanged?: () => void }) => (
    <button type="button" onClick={() => onChanged?.()}>
      identity.action
    </button>
  ),
}))
vi.mock('../consumption-classification-dialog', () => ({
  ConsumptionClassificationDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="classification" /> : null,
}))
vi.mock('../transaction-fx-evidence', () => ({
  TransactionFxEvidenceDetails: () => null,
}))
/** The real form is covered on its own; this stand-in reports what the pane hands it. */
vi.mock('../transaction-form', () => ({
  TransactionForm: ({
    transaction,
    metadataOnly,
    initialSplits,
    isLoading,
    onSubmit,
    onCancel,
    onDirtyChange,
    trailing,
  }: {
    transaction: TransactionPageRow
    metadataOnly?: boolean
    initialSplits?: unknown[]
    isLoading?: boolean
    onSubmit: (data: TransactionFormValues) => void
    onCancel?: () => void
    onDirtyChange?: (dirty: boolean) => void
    trailing?: ReactNode
  }) => (
    <form
      data-testid="transaction-form"
      data-metadata-only={String(!!metadataOnly)}
      data-initial-splits={initialSplits?.length ?? 0}
      onSubmit={(event) => {
        event.preventDefault()
        const description = String(new FormData(event.currentTarget).get('description'))
        onSubmit({
          amount: transaction.amount / 100,
          inputCurrency: transaction.currency,
          fxAcceptanceGuard: null,
          fxFinancialEdit: false,
          type: transaction.type,
          description,
          categoryId: transaction.category_id,
          subcategoryId: transaction.subcategory_id,
          reportingTreatment: 'normal',
          accountId: transaction.account_id,
          transferToAccountId: transaction.transfer_to_account_id,
          currency: transaction.currency,
          date: transaction.date,
          notes: transaction.notes,
        })
      }}
    >
      <div data-transaction-edit-body="">
        <input aria-label="form.amount" readOnly={metadataOnly} defaultValue="12.34" />
        <input
          aria-label="form.description"
          name="description"
          defaultValue={transaction.description}
          onChange={() => onDirtyChange?.(true)}
        />
        {trailing}
      </div>
      <div>
        <button type="button" onClick={onCancel}>
          actions.cancel
        </button>
        <button type="submit" disabled={isLoading}>
          actions.save
        </button>
      </div>
    </form>
  ),
}))

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getSplits: vi.fn(),
  update: vi.fn(),
  edit: vi.fn(),
  correctMetadata: vi.fn(),
  remove: vi.fn(),
  invalidate: vi.fn(),
  refreshError: null as string | null,
  accounts: [] as unknown[],
  categories: [] as unknown[],
  related: vi.fn(),
}))

vi.mock('@/lib/transaction-query', () => ({ getTransactionById: mocks.get }))
vi.mock('@/lib/transaction-related', () => ({ readRelatedTransactions: mocks.related }))
vi.mock('@/lib/transaction-query-events', async (importOriginal) => ({
  ...(await importOriginal<typeof QueryEvents>()),
  TRANSACTION_PAGE_INVALIDATION_EVENT: 'test:invalidate',
  invalidateTransactionPage: mocks.invalidate,
}))

function selectorStore<T extends object>(state: () => T, extra: object = {}) {
  return Object.assign(
    (selector?: (value: T) => unknown) => (selector ? selector(state()) : state()),
    extra
  )
}

vi.mock('@/stores/transaction-store', () => ({
  useTransactionStore: selectorStore(
    () => ({
      getSplits: mocks.getSplits,
      updateReviewFields: mocks.update,
      update: mocks.edit,
      correctMetadata: mocks.correctMetadata,
      remove: mocks.remove,
    }),
    { getState: () => ({ fetchError: mocks.refreshError }) }
  ),
}))
vi.mock('@/stores/account-store', () => ({
  useAccountStore: selectorStore(() => ({ accounts: mocks.accounts })),
}))
vi.mock('@/stores/category-store', () => ({
  useCategoryStore: selectorStore(() => ({ categories: mocks.categories })),
}))

function makeRow(overrides: Partial<TransactionPageRow> = {}): TransactionPageRow {
  return {
    id: 'tx-1',
    account_id: 'account-1',
    category_id: null,
    subcategory_id: null,
    type: 'expense',
    amount: 1234,
    currency: 'USD',
    description: 'Coffee',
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

interface DetailExtras {
  onOpen?: (id: string) => void
  onShowRelated?: (value: object) => void
  onEditingChange?: (editing: boolean) => void
}

async function renderDetail(
  row: TransactionPageRow | null = makeRow(),
  onClose = vi.fn(),
  extra: DetailExtras = {}
) {
  mocks.get.mockResolvedValue(row)
  render(<TransactionDetail id={row?.id ?? 'missing'} onClose={onClose} {...extra} />)
  if (row) await screen.findByRole('heading', { level: 3, name: row.description })
  return onClose
}

/** The page owns edit mode; this owner enters and leaves it exactly as asked. */
function EditableDetail({
  id,
  onEditEscape,
  onDirtyChange,
  onSavingChange,
}: {
  id: string
  onEditEscape?: () => void
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
}) {
  const [editing, setEditing] = useState(false)
  return (
    <TransactionDetail
      id={id}
      onClose={vi.fn()}
      editing={editing}
      onEditingChange={setEditing}
      onEditEscape={onEditEscape}
      onDirtyChange={onDirtyChange}
      onSavingChange={onSavingChange}
    />
  )
}

async function renderEditable(
  row: TransactionPageRow = makeRow(),
  props: {
    onEditEscape?: () => void
    onDirtyChange?: (dirty: boolean) => void
    onSavingChange?: (saving: boolean) => void
  } = {}
) {
  mocks.get.mockResolvedValue(row)
  render(<EditableDetail id={row.id} {...props} />)
  await screen.findByRole('heading', { level: 3, name: row.description })
}

function relatedRow(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `r${index}`,
    date: `2026-01-${String(index + 1).padStart(2, '0')}`,
    amount: 1000,
    currency: 'MXN',
    type: 'expense',
    description: 'Coffee',
    ...overrides,
  }
}

describe('TransactionDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.refreshError = null
    mocks.accounts = [
      {
        id: 'account-1',
        name: 'Checking',
        currency: 'USD',
        is_archived: 0,
        account_mode: 'transactional',
      },
      { id: 'eur', name: 'Euro', currency: 'EUR', is_archived: 0, account_mode: 'transactional' },
      {
        id: 'snapshot',
        name: 'Snapshot',
        currency: 'USD',
        is_archived: 0,
        account_mode: 'snapshot_only',
      },
      { id: 'old', name: 'Old', currency: 'USD', is_archived: 1, account_mode: 'transactional' },
    ]
    mocks.categories = [
      { id: 'food', name: 'Food', type: 'expense' },
      { id: 'salary', name: 'Salary', type: 'income' },
    ]
    mocks.getSplits.mockResolvedValue([])
    mocks.related.mockResolvedValue([])
    mocks.update.mockResolvedValue(undefined)
    mocks.edit.mockResolvedValue(undefined)
    mocks.correctMetadata.mockResolvedValue(undefined)
    mocks.remove.mockResolvedValue(undefined)
  })

  it('reads the record fresh and shows recorded facts first, without inventing missing ones', async () => {
    await renderDetail(
      makeRow({
        notes: 'Shared with Ana',
        tags: '["work","  "]',
        source: 'bank_import',
        status: 'pending',
        date: '2026-03-01',
        is_consumption_unclassified: 1,
      })
    )

    expect(mocks.get).toHaveBeenCalledWith('tx-1')
    const figure = document.querySelector('[data-transaction-figure]')
    expect(figure).toHaveTextContent('−$12.34')
    expect(figure).toHaveClass('text-foreground')
    expect(screen.getByText('March 1, 2026')).toBeInTheDocument()
    expect(screen.getByText('Shared with Ana')).toBeInTheDocument()
    expect(screen.getByText('work')).toBeInTheDocument()
    expect(screen.getByText('tx-1')).toBeInTheDocument()
    expect(screen.getAllByText('status.pending').length).toBeGreaterThan(0)
    // Classification work is flagged here, not on list rows.
    expect(document.querySelector('[data-transaction-flag="unclassified"]')).not.toBeNull()
    // Facts sit in a compact two-column grid: each label directly above its value.
    const date = screen.getByText('March 1, 2026').closest('dd')
    expect(date?.previousElementSibling).toHaveTextContent('ledger.date')
    expect(date?.closest('dl')).toHaveClass('grid-cols-2')
    expect(screen.queryByRole('region', { name: 'detail.related' })).not.toBeInTheDocument()
    // No related records: one quiet line, never an empty box.
    expect(await screen.findByText('detail.relatedNone')).toBeInTheDocument()
    expect(document.querySelector('[data-related-transaction]')).toBeNull()
  })

  it('lists the latest related records with date and native amount, and shows them all', async () => {
    mocks.related.mockResolvedValue([
      { id: 'r1', date: '2026-02-01', amount: 999, currency: 'USD', type: 'expense' },
      { id: 'r2', date: '2026-01-01', amount: 1500, currency: 'USD', type: 'expense' },
    ])
    const onOpen = vi.fn()
    const onShowRelated = vi.fn()
    const user = userEvent.setup()
    await renderDetail(makeRow(), vi.fn(), { onOpen, onShowRelated })

    const related = await screen.findByRole('region', { name: 'detail.related' })
    expect(mocks.related).toHaveBeenCalledWith({
      id: 'tx-1',
      account_id: 'account-1',
      description: 'Coffee',
    })
    const first = related.querySelector('[data-related-transaction="r1"]') as HTMLElement
    expect(first).toHaveTextContent('Feb 1, 2026')
    expect(first).toHaveTextContent('−$9.99')
    expect(related.querySelectorAll('[data-related-transaction]')).toHaveLength(2)

    await user.click(first)
    expect(onOpen).toHaveBeenCalledWith('r1')
    await user.click(within(related).getByRole('button', { name: 'detail.showAllRelated' }))
    expect(onShowRelated).toHaveBeenCalledWith({ description: 'Coffee', account_id: 'account-1' })
  })

  it('reports a failed related read instead of showing an empty section', async () => {
    mocks.related.mockRejectedValue(new Error('related read failed'))
    await renderDetail()
    const related = await screen.findByRole('region', { name: 'detail.related' })
    expect(within(related).getByRole('status')).toHaveTextContent('related read failed')
    expect(
      within(related).queryByRole('button', { name: 'detail.showAllRelated' })
    ).not.toBeInTheDocument()
  })

  it('omits notes and tags when none are recorded and shows income as a green plus', async () => {
    await renderDetail(makeRow({ type: 'income', amount: 5000, currency: 'MXN' }))
    expect(screen.queryByText('detail.notes')).not.toBeInTheDocument()
    expect(screen.queryByText('detail.tags')).not.toBeInTheDocument()
    const figure = document.querySelector('[data-transaction-figure]')
    expect(figure).toHaveClass('text-success')
    expect(figure?.textContent?.startsWith('+')).toBe(true)
    expect(document.querySelector('[data-transaction-money]')).toHaveTextContent('MXN')
  })

  it('lists split parts from the split reader', async () => {
    mocks.getSplits.mockResolvedValue([
      {
        id: 's1',
        transaction_id: 'tx-1',
        category_id: 'food',
        subcategory_id: null,
        amount: 600,
        notes: null,
        created_at: '',
        category_name: 'Food',
        category_color: null,
        subcategory_name: 'Coffee shops',
      },
      {
        id: 's2',
        transaction_id: 'tx-1',
        category_id: 'other',
        subcategory_id: null,
        amount: 634,
        notes: null,
        created_at: '',
        category_name: 'Other',
        category_color: null,
        subcategory_name: null,
      },
    ])
    await renderDetail(makeRow({ has_splits: 1 }))
    expect(mocks.getSplits).toHaveBeenCalledWith('tx-1')
    const parts = document.querySelector('[data-transaction-split-parts]') as HTMLElement
    expect(within(parts).getByText('Food · Coffee shops')).toBeInTheDocument()
    expect(within(parts).getByText('Other')).toBeInTheDocument()
  })

  it('shows a not-found state that closes the selection', async () => {
    const onClose = vi.fn()
    mocks.get.mockResolvedValueOnce(null)
    render(<TransactionDetail id="gone" onClose={onClose} />)
    await userEvent.setup().click(await screen.findByRole('button', { name: 'detail.close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('retries a failed read', async () => {
    mocks.get.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce(makeRow())
    render(<TransactionDetail id="tx-1" onClose={vi.fn()} />)
    expect(await screen.findByText('read failed')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'detail.retry' }))
    expect(await screen.findByRole('heading', { level: 3, name: 'Coffee' })).toBeInTheDocument()
    expect(mocks.get).toHaveBeenCalledTimes(2)
  })

  it('refreshes after an invalidation without stealing focus', async () => {
    await renderDetail()
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    mocks.get.mockResolvedValue(makeRow({ description: 'Coffee beans' }))
    act(() => {
      window.dispatchEvent(new Event('test:invalidate'))
    })
    expect(await screen.findByRole('heading', { level: 3, name: 'Coffee beans' })).toBeVisible()
    expect(outside).toHaveFocus()
    outside.remove()
  })

  it('offers only compatible accounts and corrects through the review write', async () => {
    await renderDetail()
    const account = screen.getByLabelText('review.account') as HTMLSelectElement
    expect(Array.from(account.options).map((option) => option.value)).toEqual(['account-1'])
    const category = screen.getByLabelText('review.category') as HTMLSelectElement
    expect(Array.from(category.options).map((option) => option.value)).toEqual(['__none__', 'food'])
    await userEvent.setup().selectOptions(category, 'food')
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith('tx-1', { categoryId: 'food' })
    )
    expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith('review')
    expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.invalidate.mock.invocationCallOrder[0]
    )
    expect(toast.success).toHaveBeenCalledWith('review.updated')
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('review.updated')
  })

  it('reports a committed correction separately from a failed refresh', async () => {
    mocks.update.mockImplementationOnce(async () => {
      mocks.refreshError = 'read unavailable'
    })
    await renderDetail()
    await userEvent.setup().selectOptions(screen.getByLabelText('review.category'), 'food')
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('toast.savedRefreshFailed'))
    expect(toast.success).toHaveBeenCalledWith('review.updated')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each<{
    name: string
    patch: Partial<TransactionPageRow>
    edit: boolean
    remove: boolean
    review: string | null
  }>([
    { name: 'ordinary', patch: {}, edit: true, remove: true, review: null },
    {
      name: 'matched',
      patch: { matched_transaction_id: 'linked' },
      edit: false,
      remove: false,
      review: 'review.protected.linked',
    },
    {
      name: 'receivable',
      patch: { is_receivable_payment: 1 },
      edit: false,
      remove: false,
      review: 'review.protected.receivable',
    },
    {
      name: 'reconciliation',
      patch: { is_reconciliation_adjustment: 1 },
      edit: false,
      remove: false,
      review: 'review.protected.reconciliation',
    },
    {
      name: 'workflow',
      patch: { transaction_kind: 'reconciliation_bridge' },
      edit: false,
      remove: false,
      review: 'review.protected.workflow',
    },
    {
      name: 'unresolved placeholder',
      patch: { is_placeholder: 1, placeholder_status: null },
      edit: true,
      remove: true,
      review: null,
    },
    {
      name: 'resolved placeholder',
      patch: { is_placeholder: 1, placeholder_status: 'resolved' },
      edit: false,
      remove: false,
      review: 'review.protected.placeholderLifecycle',
    },
    {
      name: 'finalized projection',
      patch: { is_finalized_statement: 1 },
      edit: true,
      remove: false,
      review: 'review.protected.finalized',
    },
    {
      name: 'finalization ID without projection',
      patch: { finalization_id: 'final' },
      edit: true,
      remove: false,
      review: null,
    },
    {
      name: 'split',
      patch: { has_splits: 1 },
      edit: true,
      remove: true,
      review: 'review.protected.split',
    },
    {
      name: 'transfer',
      patch: { type: 'transfer', transfer_to_account_id: 'other' },
      edit: true,
      remove: true,
      review: 'review.protected.transfer',
    },
    {
      name: 'split before every other review restriction',
      patch: {
        is_archived: 1,
        has_splits: 1,
        is_receivable_payment: 1,
        is_reconciliation_adjustment: 1,
        is_finalized_statement: 1,
        finalization_id: 'final',
        matched_transaction_id: 'linked',
        transaction_kind: 'archived_transfer_mirror',
        is_placeholder: 1,
        placeholder_status: 'cancelled',
        type: 'transfer',
      },
      edit: false,
      remove: false,
      review: 'review.protected.split',
    },
    {
      name: 'receivable before reconciliation and finalization',
      patch: {
        is_receivable_payment: 1,
        is_reconciliation_adjustment: 1,
        is_finalized_statement: 1,
        matched_transaction_id: 'linked',
      },
      edit: false,
      remove: false,
      review: 'review.protected.receivable',
    },
    {
      name: 'reconciliation before finalization and match',
      patch: {
        is_reconciliation_adjustment: 1,
        is_finalized_statement: 1,
        matched_transaction_id: 'linked',
      },
      edit: false,
      remove: false,
      review: 'review.protected.reconciliation',
    },
    {
      name: 'finalization before match',
      patch: { is_finalized_statement: 1, matched_transaction_id: 'linked' },
      edit: false,
      remove: false,
      review: 'review.protected.finalized',
    },
    {
      name: 'match before workflow',
      patch: { matched_transaction_id: 'linked', transaction_kind: 'reconciliation_bridge' },
      edit: false,
      remove: false,
      review: 'review.protected.linked',
    },
    {
      name: 'workflow before placeholder lifecycle',
      patch: {
        transaction_kind: 'reconciliation_bridge',
        is_placeholder: 1,
        placeholder_status: 'split',
      },
      edit: false,
      remove: false,
      review: 'review.protected.workflow',
    },
    {
      name: 'placeholder lifecycle before transfer',
      patch: { is_placeholder: 1, placeholder_status: 'cancelled', type: 'transfer' },
      edit: false,
      remove: false,
      review: 'review.protected.placeholderLifecycle',
    },
    {
      name: 'split before finalized transfer',
      patch: { has_splits: 1, is_finalized_statement: 1, type: 'transfer' },
      edit: true,
      remove: false,
      review: 'review.protected.split',
    },
  ])('applies operation-specific actions for $name', async ({ patch, edit, remove, review }) => {
    const user = userEvent.setup()
    const onEditingChange = vi.fn()
    await renderDetail(makeRow(patch), vi.fn(), { onEditingChange })

    expect(screen.queryByRole('button', { name: 'deleteTransaction' }) !== null).toBe(remove)
    if (review) {
      expect(screen.getByText(review)).toBeVisible()
      expect(screen.queryByRole('combobox', { name: 'review.category' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: 'review.account' })).not.toBeInTheDocument()
      // Records the editor cannot change are inspected here, not offered an editor.
      const label = patch.has_splits ? 'review.reviewSplit' : 'editTransaction'
      expect(screen.queryAllByRole('button', { name: label })).toHaveLength(edit ? 1 : 0)
      if (edit) {
        await user.click(screen.getByRole('button', { name: label }))
        expect(onEditingChange).toHaveBeenCalledExactlyOnceWith(true)
      }
      expect(mocks.update).not.toHaveBeenCalled()
    } else {
      expect(screen.getByRole('combobox', { name: 'review.category' })).toBeEnabled()
      expect(screen.getByRole('combobox', { name: 'review.account' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'editTransaction' }) !== null).toBe(edit)
      if (edit) {
        await user.click(screen.getByRole('button', { name: 'editTransaction' }))
        expect(onEditingChange).toHaveBeenCalledExactlyOnceWith(true)
      }
    }
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('classifies only unprotected expenses and income', async () => {
    await renderDetail()
    await userEvent.setup().click(screen.getByRole('button', { name: 'actions.classify' }))
    expect(screen.getByRole('dialog', { name: 'classification' })).toBeInTheDocument()
  })

  it('hides classification for transfers', async () => {
    await renderDetail(makeRow({ type: 'transfer', transfer_to_account_id: 'other' }))
    expect(screen.queryByRole('button', { name: 'actions.classify' })).not.toBeInTheDocument()
  })

  it('offers the legacy import identity action only for unbound rows', async () => {
    await renderDetail(
      makeRow({ import_source: null, import_external_id: null, import_fingerprint: null })
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'identity.action' }))
    expect(mocks.invalidate).toHaveBeenCalledWith('review')
  })

  it('hides the legacy import identity action for bound or unknown identities', async () => {
    await renderDetail(makeRow({ import_source: 'ofx', import_external_id: 'ext-1' }))
    expect(screen.queryByRole('button', { name: 'identity.action' })).not.toBeInTheDocument()
  })

  it.each([false, true])(
    'keeps deletion behind confirmation and reports refresh failure separately (incomplete=%s)',
    async (incomplete) => {
      mocks.remove.mockImplementationOnce(async () => {
        mocks.refreshError = incomplete ? 'read unavailable' : null
      })
      const user = userEvent.setup()
      const onClose = await renderDetail()

      await user.click(screen.getByRole('button', { name: 'deleteTransaction' }))
      expect(mocks.remove).not.toHaveBeenCalled()
      expect(screen.getByRole('alertdialog', { name: 'deleteConfirm' })).toBeInTheDocument()
      await user.click(screen.getByText('Confirm delete'))

      await waitFor(() => expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('tx-1'))
      expect(mocks.invalidate).toHaveBeenCalledWith('delete', 'tx-1')
      expect(toast.success).toHaveBeenCalledWith('toast.deleted')
      expect(toast.error).not.toHaveBeenCalled()
      if (incomplete) expect(toast.warning).toHaveBeenCalledWith('toast.savedRefreshFailed')
      else expect(toast.warning).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
    }
  )

  it('keeps a just-deleted record on screen, not as missing, while the post-commit refresh runs', async () => {
    const events = await vi.importActual<typeof QueryEvents>('@/lib/transaction-query-events')
    let finishRefresh!: () => void
    const refresh = new Promise<void>((resolve) => {
      finishRefresh = resolve
    })
    mocks.remove.mockImplementationOnce(async (id: string) => {
      // What the store does once the delete commits, before its slow view refresh finishes.
      events.invalidateTransactionPage('delete', id)
      window.dispatchEvent(new Event('test:invalidate'))
      await refresh
    })
    const user = userEvent.setup()
    const onClose = await renderDetail(makeRow({ id: 'tx-deleted' }))
    mocks.get.mockResolvedValue(null)

    await user.click(screen.getByRole('button', { name: 'deleteTransaction' }))
    await user.click(screen.getByText('Confirm delete'))
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('tx-deleted'))
    await act(async () => {})

    expect(screen.queryByText('detail.missing')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Coffee' })).toBeInTheDocument()
    expect(screen.getByRole('alertdialog', { name: 'deleteConfirm' })).toBeInTheDocument()
    expect(mocks.get).toHaveBeenCalledTimes(1)

    finishRefresh()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it('still reports a record deleted elsewhere as missing', async () => {
    await renderDetail(makeRow({ id: 'tx-elsewhere' }))
    mocks.get.mockResolvedValue(null)
    act(() => {
      window.dispatchEvent(new Event('test:invalidate'))
    })
    expect(await screen.findByText('detail.missing')).toBeInTheDocument()
  })

  describe('pane structure', () => {
    it('keeps the header on top, scrolls the middle, and pins the actions at the bottom', async () => {
      mocks.related.mockResolvedValue([relatedRow(1)])
      await renderDetail(makeRow({ notes: 'Shared with Ana', status: 'pending' }))
      const article = document.querySelector('[data-transaction-detail="tx-1"]') as HTMLElement
      expect(article).toHaveClass('flex', 'min-h-0', 'flex-1', 'flex-col')
      const [header, body, actions] = Array.from(article.children) as HTMLElement[]
      expect(header.tagName).toBe('HEADER')
      expect(within(header).getByRole('heading', { level: 3, name: 'Coffee' })).toBeVisible()
      expect(header).toContainElement(document.querySelector('[data-transaction-money]'))
      expect(header.querySelector('[data-transaction-flag="status-pending"]')).not.toBeNull()
      expect(body).toHaveAttribute('data-detail-body')
      expect(body).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto')
      expect(body).toContainElement(screen.getByText('Shared with Ana'))
      expect(body).toContainElement(await screen.findByRole('region', { name: 'detail.related' }))
      expect(actions).toHaveAttribute('data-detail-actions')
      expect(actions).toHaveClass('shrink-0')
      expect(within(actions).getByRole('button', { name: 'editTransaction' })).toBeVisible()
      expect(within(actions).getByRole('button', { name: 'deleteTransaction' })).toBeVisible()
    })
  })

  describe('related records', () => {
    it('lists up to twenty with how many are shown and a total per native currency', async () => {
      const rows = [
        ...Array.from({ length: 15 }, (_, index) => relatedRow(index)),
        ...Array.from({ length: 3 }, (_, index) =>
          relatedRow(15 + index, { type: 'income', amount: 500 })
        ),
        relatedRow(18, { currency: 'USD', amount: 999 }),
        relatedRow(19, { currency: 'USD', amount: 999 }),
      ]
      mocks.related.mockResolvedValue(rows)
      await renderDetail()
      const related = await screen.findByRole('region', { name: 'detail.related' })
      expect(related.querySelectorAll('[data-related-transaction]')).toHaveLength(20)
      const summary = related.querySelector('[data-related-summary]') as HTMLElement
      expect(summary).toHaveTextContent('detail.relatedShown:20')
      // Unlike currencies are never added together.
      expect(summary.querySelector('[data-related-total="MXN"]')).toHaveTextContent(
        `−${formatNativeMoney(13500, 'MXN', 'en')}`
      )
      expect(summary.querySelector('[data-related-total="USD"]')).toHaveTextContent(
        `−${formatNativeMoney(1998, 'USD', 'en')}`
      )
      expect(summary.querySelectorAll('[data-related-total]')).toHaveLength(2)
    })

    it('withholds a currency total that includes an unreadable amount', async () => {
      mocks.related.mockResolvedValue([
        relatedRow(1, { currency: 'USD', amount: -5 }),
        relatedRow(2, { currency: 'USD' }),
        relatedRow(3),
      ])
      await renderDetail()
      const summary = (await screen.findByRole('region', { name: 'detail.related' })).querySelector(
        '[data-related-summary]'
      ) as HTMLElement
      expect(summary.querySelector('[data-related-total="USD"]')).toHaveTextContent('—')
      expect(summary.querySelector('[data-related-total="USD"]')).not.toHaveTextContent('0.00')
      expect(summary.querySelector('[data-related-total="MXN"]')).toHaveTextContent(
        `−${formatNativeMoney(1000, 'MXN', 'en')}`
      )
    })
  })

  describe('editing in place', () => {
    it('saves through the shared save path and returns to view mode with the new values', async () => {
      const user = userEvent.setup()
      const onDirtyChange = vi.fn()
      await renderEditable(makeRow(), { onDirtyChange })

      await user.click(screen.getByRole('button', { name: 'editTransaction' }))
      const editor = screen.getByRole('region', { name: 'editTransaction' })
      // The header stays; the editor replaces the facts and the view actions.
      expect(screen.getByRole('heading', { level: 3, name: 'Coffee' })).toBeVisible()
      expect(screen.queryByRole('button', { name: 'deleteTransaction' })).not.toBeInTheDocument()
      await waitFor(() => expect(within(editor).getByLabelText('form.amount')).toHaveFocus())

      const description = within(editor).getByLabelText('form.description')
      await user.clear(description)
      await user.type(description, 'Coffee beans')
      expect(onDirtyChange).toHaveBeenLastCalledWith(true)

      mocks.get.mockResolvedValue(makeRow({ description: 'Coffee beans' }))
      await user.click(within(editor).getByRole('button', { name: 'actions.save' }))

      await waitFor(() =>
        expect(mocks.edit).toHaveBeenCalledExactlyOnceWith(
          'tx-1',
          expect.objectContaining({ description: 'Coffee beans' })
        )
      )
      expect(mocks.invalidate).toHaveBeenCalledWith('edit')
      expect(toast.success).toHaveBeenCalledWith('toast.updated')
      expect(await screen.findByRole('heading', { level: 3, name: 'Coffee beans' })).toBeVisible()
      expect(screen.queryByRole('region', { name: 'editTransaction' })).not.toBeInTheDocument()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'editTransaction' })).toHaveFocus()
      )
    })

    it('Cancel returns to view mode unchanged', async () => {
      const user = userEvent.setup()
      await renderEditable()
      await user.click(screen.getByRole('button', { name: 'editTransaction' }))
      const editor = screen.getByRole('region', { name: 'editTransaction' })
      await user.type(within(editor).getByLabelText('form.description'), ' to go')
      await user.click(within(editor).getByRole('button', { name: 'actions.cancel' }))

      expect(screen.queryByRole('region', { name: 'editTransaction' })).not.toBeInTheDocument()
      expect(screen.getByRole('heading', { level: 3, name: 'Coffee' })).toBeVisible()
      expect(mocks.edit).not.toHaveBeenCalled()
      expect(mocks.correctMetadata).not.toHaveBeenCalled()
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'editTransaction' })).toHaveFocus()
      )
    })

    it('keeps a refused save in edit mode and says why', async () => {
      const user = userEvent.setup()
      mocks.edit.mockRejectedValueOnce(new Error('refused'))
      await renderEditable()
      await user.click(screen.getByRole('button', { name: 'editTransaction' }))
      await user.click(screen.getByRole('button', { name: 'actions.save' }))
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('refused'))
      expect(screen.getByRole('region', { name: 'editTransaction' })).toBeVisible()
      expect(screen.getByRole('button', { name: 'actions.save' })).toBeEnabled()
      expect(mocks.invalidate).not.toHaveBeenCalled()
    })

    it('edits a split as metadata with its recorded parts and focuses the first editable field', async () => {
      const user = userEvent.setup()
      mocks.getSplits.mockResolvedValue([
        {
          id: 's1',
          transaction_id: 'tx-1',
          category_id: 'food',
          subcategory_id: null,
          amount: 600,
          notes: null,
          created_at: '',
          category_name: 'Food',
          category_color: null,
          subcategory_name: null,
        },
        {
          id: 's2',
          transaction_id: 'tx-1',
          category_id: 'other',
          subcategory_id: null,
          amount: 634,
          notes: null,
          created_at: '',
          category_name: 'Other',
          category_color: null,
          subcategory_name: null,
        },
      ])
      await renderEditable(makeRow({ has_splits: 1 }))
      await user.click(screen.getByRole('button', { name: 'review.reviewSplit' }))
      const form = screen.getByTestId('transaction-form')
      expect(form).toHaveAttribute('data-metadata-only', 'true')
      expect(form).toHaveAttribute('data-initial-splits', '2')
      // The locked amount is skipped; focus lands on the first field that can change.
      await waitFor(() => expect(screen.getByLabelText('form.description')).toHaveFocus())
    })

    it('hands Escape to the owner, which decides whether unsaved changes need a question', async () => {
      const user = userEvent.setup()
      const onEditEscape = vi.fn()
      await renderEditable(makeRow(), { onEditEscape })
      await user.click(screen.getByRole('button', { name: 'editTransaction' }))
      await user.keyboard('{Escape}')
      expect(onEditEscape).toHaveBeenCalledOnce()
      expect(screen.getByRole('region', { name: 'editTransaction' })).toBeVisible()
    })

    it('keeps the related records under the fields, read-only, filling the height left', async () => {
      const user = userEvent.setup()
      mocks.related.mockResolvedValue([relatedRow(1), relatedRow(2), relatedRow(3)])
      await renderEditable(makeRow(), { onDirtyChange: vi.fn() })
      await user.click(screen.getByRole('button', { name: 'editTransaction' }))
      const editor = screen.getByRole('region', { name: 'editTransaction' })
      const body = editor.querySelector('[data-transaction-edit-body]') as HTMLElement
      const related = await within(body).findByRole('region', { name: 'detail.related' })
      expect(related).toHaveAttribute('data-related-fill')
      expect(related).toHaveClass('flex-1')
      expect(related.querySelector('ul')).toHaveClass('min-h-24', 'overflow-y-auto')
      expect(related.querySelectorAll('[data-related-transaction]')).toHaveLength(3)
      // Context only: opening another record or changing filters would end the edit.
      expect(within(related).queryAllByRole('button')).toHaveLength(0)
      expect(related.querySelector('[data-related-summary]')).toHaveTextContent(
        'detail.relatedShown:3'
      )
    })

    it('reports a save in flight until it settles', async () => {
      const user = userEvent.setup()
      const onSavingChange = vi.fn()
      // The project targets ES2020, before Promise.withResolvers.
      let refuse: (error: Error) => void = () => {}
      mocks.edit.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            refuse = reject
          })
      )
      await renderEditable(makeRow(), { onSavingChange })
      await user.click(screen.getByRole('button', { name: 'editTransaction' }))
      await user.click(screen.getByRole('button', { name: 'actions.save' }))
      await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(true))
      expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()
      await act(async () => refuse(new Error('refused')))
      await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false))
      expect(screen.getByRole('region', { name: 'editTransaction' })).toBeVisible()
    })

    it('keeps the editor and the draft when a refresh fails during the edit', async () => {
      const user = userEvent.setup()
      await renderEditable()
      await user.click(screen.getByRole('button', { name: 'editTransaction' }))
      const description = screen.getByLabelText('form.description')
      await user.type(description, ' to go')

      mocks.get.mockRejectedValueOnce(new Error('disk gone'))
      act(() => {
        window.dispatchEvent(new Event('test:invalidate'))
      })
      const editor = screen.getByRole('region', { name: 'editTransaction' })
      expect(await within(editor).findByRole('alert')).toHaveTextContent(
        'detail.loadFailed disk gone'
      )
      expect(screen.getByLabelText('form.description')).toBe(description)
      expect(description).toHaveValue('Coffee to go')

      // Leaving the edit reads the record again instead of showing it stale.
      mocks.get.mockResolvedValue(makeRow({ description: 'Coffee (renamed)' }))
      await user.click(within(editor).getByRole('button', { name: 'actions.cancel' }))
      expect(
        await screen.findByRole('heading', { level: 3, name: 'Coffee (renamed)' })
      ).toBeVisible()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })
})
