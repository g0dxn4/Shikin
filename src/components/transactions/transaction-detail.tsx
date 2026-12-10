import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { formatNativeMoney } from '@/lib/money'
import { getTransactionById, type TransactionPageRow } from '@/lib/transaction-query'
import { readRelatedTransactions, type RelatedTransaction } from '@/lib/transaction-related'
import { formatTransactionDate } from '@/lib/transaction-dates'
import {
  TRANSACTION_PAGE_INVALIDATION_EVENT,
  invalidateTransactionPage,
  isTransactionDeleted,
} from '@/lib/transaction-query-events'
import { getErrorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { useAccountStore } from '@/stores/account-store'
import { useCategoryStore } from '@/stores/category-store'
import { useTransactionStore, type ReviewFieldUpdate } from '@/stores/transaction-store'
import type { TransactionSplitWithCategory } from '@/types/database'
import { ConsumptionClassificationDialog } from './consumption-classification-dialog'
import { LegacyImportIdentityAction } from './legacy-import-identity-dialog'
import { TransactionFxEvidenceDetails } from './transaction-fx-evidence'
import { TransactionFacts } from './transaction-inspection'
import {
  canDeleteTransaction,
  isEligibleLegacyImportIdentityRow,
  isSplitDateEditable,
  isTransactionMetadataOnly,
  transactionProtection,
  transactionReviewProtection,
} from './transaction-inspection-eligibility'
import { transactionErrorMessage } from './transaction-error-message'
import { saveTransactionEdit, toSplitRows } from './transaction-edit'
import { TransactionForm, type SplitRowData, type TransactionFormValues } from './transaction-form'
import { TransactionAmount, TransactionFlags } from './transaction-list'
import { formatLocale } from '@/lib/format-locale'

type DetailState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; message: string }
  | {
      status: 'ready'
      transaction: TransactionPageRow
      splits: TransactionSplitWithCategory[]
      /** A re-read that failed during an edit; the editor and its draft stay. */
      refreshError?: string
    }

const EMPTY_CATEGORY_VALUE = '__none__'
const ACTION_CLASS = '!h-11 !min-h-11 md:!h-9 md:!min-h-9'
/** The pane's side inset; the inline editor's body and footer use the same one. */
const INSET = 'px-4 sm:px-5'
/** The first field a person can change; locked and read-only fields are skipped. */
const FIRST_EDITABLE_FIELD = [
  'input:not([type="hidden"]):not([disabled]):not([readonly])',
  'textarea:not([disabled]):not([readonly])',
  'select:not([disabled])',
  '[role="combobox"]:not([disabled])',
].join(', ')

interface TransactionDetailProps {
  id: string
  /**
   * The record as the list on screen read it, when listed: a record without splits shows at once
   * from it while the fresh read by id runs, instead of blanking the detail to a placeholder.
   */
  listed?: TransactionPageRow
  onClose: () => void
  /** Show another record (a related one) in this detail. */
  onOpen?: (id: string) => void
  /** Apply the list filters that show every record related to this one. */
  onShowRelated?: (transaction: Pick<TransactionPageRow, 'description' | 'account_id'>) => void
  /** Edit in place: the editor replaces the recorded facts and actions while true. */
  editing?: boolean
  /** Asks to enter (true) or leave (false) edit mode. Leaving this way never asks first. */
  onEditingChange?: (editing: boolean) => void
  /** Escape in edit mode; the owner asks before discarding. Without one, Escape just leaves. */
  onEditEscape?: () => void
  onDirtyChange?: (dirty: boolean) => void
  /** True while an edit is being written; the owner holds anything that would end it. */
  onSavingChange?: (saving: boolean) => void
}

/** Detail state for a newly shown record: the listed row when it needs nothing more. */
function detailFromListing(listed: TransactionPageRow | undefined): DetailState {
  return listed && !listed.has_splits
    ? { status: 'ready', transaction: listed, splits: [] }
    : { status: 'loading' }
}

/**
 * The selected record, read fresh by id so it never shows another scope's row. The header stays
 * on top and the actions at the bottom; recorded facts, corrections and related records scroll
 * between them. Edit mode swaps that middle and the actions for the editor.
 */
export function TransactionDetail({
  id,
  listed,
  onClose,
  onOpen,
  onShowRelated,
  editing = false,
  onEditingChange,
  onEditEscape,
  onDirtyChange,
  onSavingChange,
}: TransactionDetailProps) {
  const { t } = useTranslation('transactions')
  const getSplits = useTransactionStore((state) => state.getSplits)
  const [state, setState] = useState<DetailState>(() => detailFromListing(listed))
  const [reloadToken, setReloadToken] = useState(0)
  const sequence = useRef(0)
  // A saved edit stays on screen until the record is read back, so the view never shows the
  // values from before the save.
  const leaveEditAfterRead = useRef(false)
  const settleSavedEdit = useEffectEvent(() => {
    if (!leaveEditAfterRead.current) return
    leaveEditAfterRead.current = false
    onEditingChange?.(false)
  })
  // A failed re-read during an edit keeps the record and the draft, and says why above it.
  const settleFailedRead = useEffectEvent(
    (failed: Extract<DetailState, { status: 'missing' | 'error' }>) => {
      const refreshError =
        failed.status === 'missing'
          ? t('detail.missing')
          : `${t('detail.loadFailed')} ${failed.message}`
      setState((previous) =>
        editing && previous.status === 'ready' ? { ...previous, refreshError } : failed
      )
    }
  )

  useEffect(() => {
    const handleInvalidation = () => setReloadToken((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, handleInvalidation)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, handleInvalidation)
  }, [])

  // A different record starts from its listed row or a clean loading state; a refresh keeps the
  // shown facts.
  const [loadedId, setLoadedId] = useState(id)
  if (loadedId !== id) {
    setLoadedId(id)
    setState(detailFromListing(listed))
  }

  useEffect(() => {
    const current = ++sequence.current
    // A deletion this window just committed is not a missing record: keep what is on screen
    // until the pane closes. Deep links and external deletions still read and report as missing.
    if (reloadToken > 0 && isTransactionDeleted(id)) return
    void (async () => {
      try {
        const transaction = await getTransactionById(id)
        if (current !== sequence.current) return
        if (!transaction) {
          settleFailedRead({ status: 'missing' })
          settleSavedEdit()
          return
        }
        const splits = transaction.has_splits ? await getSplits(id) : []
        if (current !== sequence.current) return
        setState({ status: 'ready', transaction, splits })
        settleSavedEdit()
      } catch (error) {
        if (current !== sequence.current) return
        settleFailedRead({ status: 'error', message: getErrorMessage(error) })
        settleSavedEdit()
      }
    })()
    return () => {
      if (current === sequence.current) sequence.current += 1
    }
  }, [getSplits, id, reloadToken])

  const handleSaved = useCallback(() => {
    leaveEditAfterRead.current = true
    setReloadToken((value) => value + 1)
    invalidateTransactionPage('edit')
  }, [])

  // Once the edit ends, a record whose re-read failed is read again rather than shown stale.
  if (!editing && state.status === 'ready' && state.refreshError) {
    setState({ ...state, refreshError: undefined })
    setReloadToken((value) => value + 1)
  }

  if (state.status === 'loading')
    return (
      <div className={cn('flex flex-col gap-3 pb-4', INSET)} aria-busy="true">
        <span className="sr-only" role="status">
          {t('detail.loading')}
        </span>
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-12 w-48" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  if (state.status === 'missing')
    return (
      <div className={cn('flex flex-col items-start gap-3 pb-4 text-sm', INSET)}>
        <p className="text-muted-foreground">{t('detail.missing')}</p>
        <Button type="button" variant="outline" className={ACTION_CLASS} onClick={onClose}>
          {t('detail.close')}
        </Button>
      </div>
    )
  if (state.status === 'error')
    return (
      <div className={cn('flex flex-col items-start gap-3 pb-4 text-sm', INSET)} role="alert">
        <p className="text-destructive">{t('detail.loadFailed')}</p>
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{state.message}</p>
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          onClick={() => setReloadToken((value) => value + 1)}
        >
          {t('detail.retry')}
        </Button>
      </div>
    )

  return (
    <ReadyDetail
      transaction={state.transaction}
      splits={state.splits}
      reloadToken={reloadToken}
      onClose={onClose}
      onOpen={onOpen}
      onShowRelated={onShowRelated}
      editing={editing}
      onEditingChange={onEditingChange}
      onEditEscape={onEditEscape}
      onDirtyChange={onDirtyChange}
      onSavingChange={onSavingChange}
      refreshError={state.refreshError}
      onSaved={handleSaved}
    />
  )
}

function ReadyDetail({
  transaction,
  splits,
  reloadToken,
  onClose,
  onOpen,
  onShowRelated,
  editing,
  onEditingChange,
  onEditEscape,
  onDirtyChange,
  onSavingChange,
  refreshError,
  onSaved,
}: {
  transaction: TransactionPageRow
  splits: TransactionSplitWithCategory[]
  reloadToken: number
  editing: boolean
  refreshError?: string
  onSaved: () => void
} & Omit<TransactionDetailProps, 'id' | 'editing'>) {
  const { t } = useTranslation('transactions')
  const { t: tConsumption } = useTranslation('consumption')
  const updateReviewFields = useTransactionStore((state) => state.updateReviewFields)
  const remove = useTransactionStore((state) => state.remove)
  const accounts = useAccountStore((state) => state.accounts)
  const categories = useCategoryStore((state) => state.categories)
  const [saving, setSaving] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [classifyOpen, setClassifyOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const categoryId = useId()
  const accountId = useId()
  const editButtonRef = useRef<HTMLButtonElement>(null)

  const protection = transactionProtection(transaction)
  const reviewProtection = transactionReviewProtection(transaction)
  // The editor offers every change the store accepts; protected records are inspected only.
  const canEdit = !protection
  const isEditing = editing && canEdit
  const compatibleAccounts = accounts.filter(
    (account) =>
      account.is_archived === 0 &&
      (account.account_mode ?? 'transactional') === 'transactional' &&
      account.currency === transaction.currency
  )
  const categoryOptions = categories.filter((category) => category.type === transaction.type)

  // A record that became protected while edit mode was requested leaves it.
  useEffect(() => {
    if (editing && !canEdit) onEditingChange?.(false)
  }, [canEdit, editing, onEditingChange])

  // Leaving edit mode returns focus to the button that entered it.
  const wasEditing = useRef(isEditing)
  useEffect(() => {
    if (wasEditing.current && !isEditing) editButtonRef.current?.focus()
    wasEditing.current = isEditing
  }, [isEditing])

  const correct = useCallback(
    async (fields: ReviewFieldUpdate) => {
      setSaving(true)
      try {
        await updateReviewFields(transaction.id, fields)
        invalidateTransactionPage('review')
        const message = t('review.updated', { description: transaction.description })
        setAnnouncement(message)
        toast.success(message)
        if (useTransactionStore.getState().fetchError) toast.warning(t('toast.savedRefreshFailed'))
      } catch (error) {
        const message = transactionErrorMessage(error, t)
        setAnnouncement(message)
        toast.error(message)
      } finally {
        setSaving(false)
      }
    },
    [t, transaction.description, transaction.id, updateReviewFields]
  )

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await remove(transaction.id)
      invalidateTransactionPage('delete', transaction.id)
      toast.success(t('toast.deleted'))
      if (useTransactionStore.getState().fetchError) toast.warning(t('toast.savedRefreshFailed'))
      setConfirmDelete(false)
      onClose()
    } catch (error) {
      toast.error(transactionErrorMessage(error, t))
    } finally {
      setDeleting(false)
    }
  }

  const canClassify =
    (transaction.type === 'expense' || transaction.type === 'income') && !protection
  const canBindIdentity = isEligibleLegacyImportIdentityRow(transaction)
  const canDelete = canDeleteTransaction(transaction)

  return (
    <article
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-transaction-detail={transaction.id}
    >
      <header
        data-detail-header=""
        className={cn('flex min-w-0 shrink-0 flex-col gap-2 pb-5', INSET)}
      >
        <h3 className="text-base font-semibold break-words">{transaction.description || '—'}</h3>
        <TransactionAmount transaction={transaction} variant="hero" />
        <TransactionFlags transaction={transaction} showUnclassified />
      </header>

      {isEditing ? (
        <InlineEditor
          transaction={transaction}
          splits={splits}
          onSaved={onSaved}
          onCancel={() => onEditingChange?.(false)}
          onEscape={onEditEscape ?? (() => onEditingChange?.(false))}
          onDirtyChange={onDirtyChange}
          onSavingChange={onSavingChange}
          refreshError={refreshError}
          related={<RelatedTransactions transaction={transaction} reloadToken={reloadToken} fill />}
        />
      ) : (
        <>
          <div
            data-detail-body=""
            className={cn(
              'border-border flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain border-t py-4',
              INSET
            )}
          >
            <TransactionFacts transaction={transaction} splits={splits} />

            {reviewProtection ? (
              <p className="native-callout" data-tone="warning">
                <AlertTriangle aria-hidden="true" />
                <span>{t(reviewProtection)}</span>
              </p>
            ) : (
              <section
                aria-label={t('detail.corrections')}
                className="border-border grid gap-3 border-t pt-4 sm:grid-cols-2"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={categoryId} className="text-muted-foreground text-xs">
                    {t('review.category')}
                  </label>
                  <select
                    id={categoryId}
                    className="native-select text-foreground !h-11 w-full min-w-0 md:!h-9"
                    value={transaction.category_id ?? EMPTY_CATEGORY_VALUE}
                    disabled={saving}
                    onChange={(event) =>
                      void correct({
                        categoryId:
                          event.target.value === EMPTY_CATEGORY_VALUE ? null : event.target.value,
                      })
                    }
                  >
                    <option value={EMPTY_CATEGORY_VALUE}>{t('form.categoryNone')}</option>
                    {transaction.category_id &&
                    !categoryOptions.some((category) => category.id === transaction.category_id) ? (
                      <option value={transaction.category_id}>
                        {transaction.category_name ?? transaction.category_id}
                      </option>
                    ) : null}
                    {categoryOptions.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label htmlFor={accountId} className="text-muted-foreground text-xs">
                    {t('review.account')}
                  </label>
                  <select
                    id={accountId}
                    className="native-select text-foreground !h-11 w-full min-w-0 md:!h-9"
                    value={transaction.account_id}
                    disabled={saving || compatibleAccounts.length === 0}
                    onChange={(event) => void correct({ accountId: event.target.value })}
                  >
                    {!compatibleAccounts.some(
                      (account) => account.id === transaction.account_id
                    ) ? (
                      <option value={transaction.account_id}>
                        {transaction.account_name ?? transaction.account_id}
                      </option>
                    ) : null}
                    {compatibleAccounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </select>
                </div>
              </section>
            )}

            {protection && protection !== reviewProtection ? (
              <p className="native-callout" data-tone="warning">
                <AlertTriangle aria-hidden="true" />
                <span>{t(protection)}</span>
              </p>
            ) : null}

            <TransactionFxEvidenceDetails transactionId={transaction.id} />
            <RelatedTransactions
              transaction={transaction}
              reloadToken={reloadToken}
              onOpen={onOpen}
              onShowRelated={onShowRelated}
            />

            <p className="sr-only" role="status" aria-live="polite">
              {announcement}
            </p>
          </div>

          {canEdit || canClassify || canBindIdentity || canDelete ? (
            <footer
              data-detail-actions=""
              className={cn(
                'border-border flex shrink-0 flex-wrap gap-2 border-t pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]',
                INSET
              )}
            >
              {canEdit ? (
                <Button
                  ref={editButtonRef}
                  type="button"
                  className={ACTION_CLASS}
                  onClick={() => onEditingChange?.(true)}
                >
                  {transaction.has_splits ? t('review.reviewSplit') : t('editTransaction')}
                </Button>
              ) : null}
              {canClassify ? (
                <Button
                  type="button"
                  variant="outline"
                  className={ACTION_CLASS}
                  onClick={() => setClassifyOpen(true)}
                >
                  {tConsumption('actions.classify')}
                </Button>
              ) : null}
              {canBindIdentity ? (
                <LegacyImportIdentityAction
                  transactionId={transaction.id}
                  onChanged={() => invalidateTransactionPage('review')}
                />
              ) : null}
              {canDelete ? (
                <Button
                  type="button"
                  variant="outline"
                  className={`text-destructive ${ACTION_CLASS}`}
                  onClick={() => setConfirmDelete(true)}
                >
                  {t('deleteTransaction')}
                </Button>
              ) : null}
            </footer>
          ) : null}
        </>
      )}

      {canClassify ? (
        <ConsumptionClassificationDialog
          transactionId={transaction.id}
          open={classifyOpen}
          onOpenChange={setClassifyOpen}
          onChanged={() => invalidateTransactionPage('review')}
        />
      ) : null}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('deleteTransaction')}
        description={t('deleteConfirm')}
        confirmLabel={t('deleteTransaction')}
        variant="destructive"
        isLoading={deleting}
        onConfirm={handleDelete}
      />
    </article>
  )
}

/**
 * The shared editor in place of the recorded view. It edits the record as it was when editing
 * began, even if the list refreshes meanwhile, and saves through the one existing-record path.
 */
function InlineEditor({
  transaction,
  splits,
  onSaved,
  onCancel,
  onEscape,
  onDirtyChange,
  onSavingChange,
  refreshError,
  related,
}: {
  transaction: TransactionPageRow
  splits: TransactionSplitWithCategory[]
  onSaved: () => void
  onCancel: () => void
  onEscape: () => void
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
  refreshError?: string
  /** Read-only context under the fields, filling the height the fields leave. */
  related: ReactNode
}) {
  const { t } = useTranslation('transactions')
  const update = useTransactionStore((state) => state.update)
  const correctMetadata = useTransactionStore((state) => state.correctMetadata)
  const [loaded] = useState(transaction)
  const [initialSplits] = useState(() => toSplitRows(splits))
  const [submitting, setSubmitting] = useState(false)
  const regionRef = useRef<HTMLElement>(null)

  useEffect(() => {
    regionRef.current?.querySelector<HTMLElement>(FIRST_EDITABLE_FIELD)?.focus()
  }, [])

  useEffect(() => {
    onSavingChange?.(submitting)
  }, [onSavingChange, submitting])

  const save = async (data: TransactionFormValues, editedSplits?: SplitRowData[]) => {
    setSubmitting(true)
    try {
      await saveTransactionEdit(
        { update, correctMetadata },
        { transaction: loaded, initialSplits, data, splits: editedSplits },
        t
      )
      toast.success(t('toast.updated'))
      if (useTransactionStore.getState().fetchError) toast.warning(t('toast.savedRefreshFailed'))
      // Stays busy until the saved record is read back and the view replaces the editor.
      onSaved()
    } catch (error) {
      toast.error(transactionErrorMessage(error, t))
      setSubmitting(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Open menus and dialogs claim Escape first and mark it handled.
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    onEscape()
  }

  return (
    <section
      ref={regionRef}
      aria-label={t('editTransaction')}
      className="border-border flex min-h-0 flex-1 flex-col border-t"
      onKeyDown={handleKeyDown}
    >
      {refreshError ? (
        <p
          role="alert"
          className={cn(
            'text-destructive border-border shrink-0 border-b py-2 text-xs [overflow-wrap:anywhere]',
            INSET
          )}
        >
          {refreshError}
        </p>
      ) : null}
      <TransactionForm
        key={loaded.id}
        transaction={loaded}
        initialSplits={initialSplits}
        metadataOnly={isTransactionMetadataOnly(loaded)}
        dateEditable={isSplitDateEditable(loaded)}
        onSubmit={(data, editedSplits) => void save(data, editedSplits)}
        isLoading={submitting}
        onDirtyChange={onDirtyChange}
        onCancel={onCancel}
        trailing={related}
      />
    </section>
  )
}

type RelatedState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; rows: RelatedTransaction[] }

/**
 * Net effect on this account per native currency: income adds, spending and transfers out take
 * away. An unreadable amount withholds its currency's total rather than understating it.
 */
function relatedTotals(rows: RelatedTransaction[]): { currency: string; net: number | null }[] {
  const totals = new Map<string, number | null>()
  for (const row of rows) {
    const total = totals.has(row.currency) ? (totals.get(row.currency) ?? null) : 0
    const readable = Number.isSafeInteger(row.amount) && row.amount >= 0
    const next =
      total === null || !readable
        ? null
        : total + (row.type === 'income' ? row.amount : -row.amount)
    totals.set(row.currency, next !== null && Number.isSafeInteger(next) ? next : null)
  }
  return [...totals].map(([currency, net]) => ({ currency, net }))
}

/** Earlier records with this description in this account, or one quiet line when there are none. */
function RelatedTransactions({
  transaction,
  reloadToken,
  onOpen,
  onShowRelated,
  fill = false,
}: {
  transaction: TransactionPageRow
  reloadToken: number
  onOpen?: (id: string) => void
  onShowRelated?: TransactionDetailProps['onShowRelated']
  /** Takes the height left in a column and scrolls its rows inside it. */
  fill?: boolean
}) {
  const { t, i18n } = useTranslation('transactions')
  const locale = formatLocale(i18n)
  const headingId = useId()
  const [state, setState] = useState<RelatedState>({ status: 'loading' })
  const { id, account_id: accountId, description } = transaction

  useEffect(() => {
    let current = true
    readRelatedTransactions({ id, account_id: accountId, description }).then(
      (rows) => {
        if (current) setState({ status: 'ready', rows })
      },
      (error: unknown) => {
        if (current) setState({ status: 'error', message: getErrorMessage(error) })
      }
    )
    return () => {
      current = false
    }
  }, [accountId, description, id, reloadToken])

  if (state.status === 'loading') return null
  if (state.status === 'ready' && state.rows.length === 0)
    return <p className="text-muted-foreground text-xs">{t('detail.relatedNone')}</p>
  return (
    <section
      aria-labelledby={headingId}
      data-related-fill={fill ? '' : undefined}
      className={cn('flex min-w-0 flex-col gap-2', fill && 'flex-1')}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h4 id={headingId} className="text-muted-foreground text-xs font-medium">
          {t('detail.related')}
        </h4>
        {state.status === 'ready' && onShowRelated ? (
          <Button
            type="button"
            variant="link"
            className="text-accent !h-11 !min-h-11 px-1 md:!h-8 md:!min-h-8"
            onClick={() => onShowRelated({ description, account_id: accountId })}
          >
            {t('detail.showAllRelated')}
          </Button>
        ) : null}
      </div>
      {state.status === 'error' ? (
        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]" role="status">
          {t('detail.relatedFailed')} {state.message}
        </p>
      ) : (
        <>
          <ul
            className={cn(
              'divide-border -mx-2 divide-y',
              // Filling a column, the rows scroll inside, never below about two rows; one or
              // two rows keep their own height.
              fill && 'overflow-y-auto overscroll-contain',
              fill && (state.rows.length > 2 ? 'min-h-24' : 'min-h-0')
            )}
          >
            {state.rows.map((row) => {
              const content = (
                <>
                  <span className="text-muted-foreground text-sm tabular-nums">
                    {formatTransactionDate(row.date, locale, 'medium')}
                  </span>
                  <TransactionAmount transaction={row} className="text-sm" />
                </>
              )
              return (
                <li key={row.id}>
                  {onOpen ? (
                    <button
                      type="button"
                      data-related-transaction={row.id}
                      onClick={() => onOpen(row.id)}
                      className="hover:bg-row-selected/55 focus-visible:ring-ring flex min-h-11 w-full min-w-0 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 md:min-h-9"
                    >
                      {content}
                    </button>
                  ) : (
                    <div
                      data-related-transaction={row.id}
                      className="flex min-w-0 items-center justify-between gap-3 px-2 py-1.5"
                    >
                      {content}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          <p
            data-related-summary=""
            className="text-muted-foreground flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs tabular-nums"
          >
            <span>{t('detail.relatedShown', { count: state.rows.length })}</span>
            <span aria-hidden="true">·</span>
            <span>{t('detail.relatedTotal')}</span>
            {relatedTotals(state.rows).map(({ currency, net }, index) => {
              const formatted =
                net === null ? '—' : formatNativeMoney(Math.abs(net), currency, locale)
              const sign = net === null || net === 0 ? '' : net > 0 ? '+' : '−'
              return (
                <span key={currency} className="inline-flex items-baseline gap-1.5">
                  {index > 0 ? <span aria-hidden="true">·</span> : null}
                  <span data-related-total={currency} className="text-foreground font-medium">
                    {`${sign}${formatted}`}
                    {formatted.includes(currency) ? null : ` ${currency}`}
                  </span>
                </span>
              )
            })}
          </p>
        </>
      )}
    </section>
  )
}
