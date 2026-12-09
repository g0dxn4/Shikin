import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useBlocker, useNavigate, useSearchParams, type BlockerFunction } from 'react-router'
import { ArrowLeftRight, MoreHorizontal, Plus, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ActionDisclosure } from '@/components/ui/action-disclosure'
import { ErrorBanner } from '@/components/ui/error-banner'
import { ErrorState } from '@/components/ui/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { TransactionViewTabs } from '@/components/transactions/transaction-view-tabs'
import { TransactionFilters } from '@/components/transactions/transaction-filters'
import { transactionPeriodPreset } from '@/components/transactions/transaction-period-preset'
import {
  ClassificationPointer,
  TRANSACTION_DOCK_QUERY,
  TransactionList,
} from '@/components/transactions/transaction-list'
import {
  TransactionKpi,
  type TransactionTotalsState,
} from '@/components/transactions/transaction-kpi'
import { TransactionDetail } from '@/components/transactions/transaction-detail'
import { StatementImportDialog } from '@/components/transactions/statement-import-dialog'
import { Upcoming } from '@/components/transactions/upcoming'
import { useUIStore } from '@/stores/ui-store'
import { useAccountStore } from '@/stores/account-store'
import { useCategoryStore } from '@/stores/category-store'
import { useTransactionPageQuery } from '@/hooks/use-transaction-page-query'
import { usePageReady } from '@/hooks/use-page-ready'
import { invalidateTransactionPage } from '@/lib/transaction-query-events'
import { isTauri } from '@/lib/runtime'
import { settledReviewCounts } from '@/lib/transaction-review-counts'
import {
  CLEARED_TRANSACTION_FILTERS,
  DEFAULT_TRANSACTION_LIST_LOCATION,
  canonicalTransactionListSearch,
  countActiveTransactionFilters,
  parseTransactionListLocation,
  serializeTransactionListLocation,
  withTransactionScope,
  type TransactionListLocation,
  type TransactionScopePatch,
  type TransactionsTab,
} from '@/lib/transaction-list-location'

/** Phones (below the `md` screen) read fewer rows by default. */
const NARROW_QUERY = '(max-width: 47.99rem)'
const NARROW_PAGE_SIZE = 25
/**
 * Docked, the page fills the viewport down to the shell's bottom padding (1.75rem + 2rem), below
 * the desktop title bar (2.5rem) when there is one, so the list and the detail end together.
 */
const DOCKED_PAGE_HEIGHT = isTauri
  ? 'min-[1920px]:h-[calc(100dvh-6.25rem)]'
  : 'min-[1920px]:h-[calc(100dvh-3.75rem)]'

/**
 * Upcoming's two panels sit side by side from `xl`; the page fills the viewport the same way so
 * both reach its bottom and their lists scroll inside. Short windows keep a usable floor.
 */
const UPCOMING_PAGE_HEIGHT = isTauri
  ? 'xl:h-[calc(100dvh-6.25rem)] xl:min-h-[36rem]'
  : 'xl:h-[calc(100dvh-3.75rem)] xl:min-h-[36rem]'

/**
 * A pane kept docked by an edit that outlived a resize below 1920px: it sticks to the top of the
 * scrolling page, bounded by the viewport less the shell's chrome and padding (phone header and
 * bottom bar, then wider padding, plus the desktop title bar), so its actions stay in view.
 */
const FROZEN_DOCK_HEIGHT = isTauri
  ? 'h-[calc(100dvh-11.75rem-env(safe-area-inset-bottom))] md:h-[calc(100dvh-5rem)] lg:h-[calc(100dvh-6.25rem)]'
  : 'h-[calc(100dvh-9.25rem-env(safe-area-inset-bottom))] md:h-[calc(100dvh-2.5rem)] lg:h-[calc(100dvh-3.75rem)]'

/**
 * The record edited in place. The layout (docked pane or sheet) is fixed for the whole edit so
 * a resize never remounts the editor and loses the draft.
 */
interface EditSession {
  id: string
  docked: boolean
  dirty: boolean
  saving: boolean
}

/** What an edit asks of anything that would end it: nothing, a question, or to wait. */
type EditHold = 'none' | 'dirty' | 'saving'

/** Asks before `proceed` discards unsaved edits; runs it at once when there are none. */
type ConfirmDiscard = (proceed: () => void) => void

function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia?.(query)
      media?.addEventListener('change', onChange)
      return () => media?.removeEventListener('change', onChange)
    },
    [query]
  )
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(query).matches ?? false,
    () => false
  )
}

/**
 * Every address change is derived from the latest location, never from a captured render.
 * `flushSync` renders the change at once instead of as a transition, so a new selection never
 * leaves the previous record's actions on screen to be clicked.
 */
type GoToLocation = (
  update: (current: TransactionListLocation) => TransactionListLocation,
  options?: { replace?: boolean; flushSync?: boolean }
) => void

export function Transactions() {
  const { t } = useTranslation('transactions')
  const { t: tCommon } = useTranslation('common')
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  // An explicit page size in the address always wins; without one, phones read fewer rows.
  const defaultPageSize = useMediaQuery(NARROW_QUERY)
    ? NARROW_PAGE_SIZE
    : DEFAULT_TRANSACTION_LIST_LOCATION.pageSize
  const location = useMemo(
    () => parseTransactionListLocation(searchParams, defaultPageSize),
    [defaultPageSize, searchParams]
  )
  const { openTransactionDialog } = useUIStore()
  const [importOpen, setImportOpen] = useState(false)
  const [editHold, setEditHold] = useState<EditHold>('none')
  const [pendingDiscard, setPendingDiscard] = useState<{ proceed: () => void } | null>(null)
  const [discardSignal, setDiscardSignal] = useState(0)
  const askToDiscard = useCallback<ConfirmDiscard>((proceed) => setPendingDiscard({ proceed }), [])
  /** For changes that leave the All tab: a save in flight holds them, unsaved edits ask first. */
  const leaveAfterAsking: ConfirmDiscard = (proceed) => {
    if (editHold === 'saving') return
    if (editHold === 'dirty') askToDiscard(proceed)
    else proceed()
  }

  // This page's own address changes already asked (or keep the edit); anything else (Back,
  // Forward, a link, the command palette) is held while an edit has unsaved changes.
  const ownNavigation = useRef(false)
  const navigateOwn = useCallback((run: () => void) => {
    ownNavigation.current = true
    try {
      run()
    } finally {
      ownNavigation.current = false
    }
  }, [])
  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) =>
      editHold !== 'none' &&
      !ownNavigation.current &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
    [editHold]
  )
  const blocker = useBlocker(shouldBlock)
  // A save in flight cannot be abandoned; the held navigation is simply refused.
  useEffect(() => {
    if (blocker.state === 'blocked' && editHold === 'saving') blocker.reset()
  }, [blocker, editHold])
  const blockedLeave = blocker.state === 'blocked' && editHold !== 'saving'
  useEffect(() => {
    if (editHold === 'none') return
    const holdUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', holdUnload)
    return () => window.removeEventListener('beforeunload', holdUnload)
  }, [editHold])

  // Legacy and malformed addresses are rewritten once, without a history entry.
  useEffect(() => {
    const canonical = canonicalTransactionListSearch(searchParams, defaultPageSize)
    if (canonical !== null)
      navigateOwn(() => setSearchParams(new URLSearchParams(canonical), { replace: true }))
  }, [defaultPageSize, navigateOwn, searchParams, setSearchParams])

  // The router exposes a new address only after a re-render, so two changes in one batch (a
  // filter, then sort) would both start from the rendered address and the first would be
  // lost. Until the next render commits, build on the address this render already wrote.
  const writtenRef = useRef<{ from: string; to: string } | null>(null)
  useEffect(() => {
    writtenRef.current = null
  }, [searchParams])
  const latestParams = useCallback((): URLSearchParams => {
    const written = writtenRef.current
    return written && written.from === searchParams.toString()
      ? new URLSearchParams(written.to)
      : searchParams
  }, [searchParams])
  const writeParams = useCallback(
    (next: URLSearchParams, replace: boolean, flushSync = false) => {
      writtenRef.current = { from: searchParams.toString(), to: next.toString() }
      navigateOwn(() => setSearchParams(next, { replace, flushSync }))
    },
    [navigateOwn, searchParams, setSearchParams]
  )
  const go = useCallback<GoToLocation>(
    (update, options = {}) => {
      const latest = latestParams()
      const next = serializeTransactionListLocation(
        update(parseTransactionListLocation(latest, defaultPageSize)),
        latest,
        defaultPageSize
      )
      writeParams(new URLSearchParams(next), options.replace ?? false, options.flushSync)
    },
    [defaultPageSize, latestParams, writeParams]
  )
  /** The selection most recently asked for, even before the address change has rendered. */
  const latestSelected = useCallback(
    () => parseTransactionListLocation(latestParams(), defaultPageSize).selected,
    [defaultPageSize, latestParams]
  )

  const importRequested = searchParams.get('action') === 'import'
  const closeImport = (open: boolean) => {
    if (open) return
    setImportOpen(false)
    if (importRequested) {
      const next = new URLSearchParams(latestParams())
      next.delete('action')
      writeParams(next, true)
    }
  }

  const selectTab = (tab: TransactionsTab) => {
    if (tab === location.tab) return
    leaveAfterAsking(() => go((current) => ({ ...current, tab, selected: null })))
  }

  return (
    <div
      className={`page-content flex min-w-0 flex-col gap-2 sm:gap-3 ${location.tab === 'upcoming' ? UPCOMING_PAGE_HEIGHT : DOCKED_PAGE_HEIGHT}`}
    >
      <div className="flex min-w-0 items-center justify-between gap-1.5 sm:gap-2">
        <TransactionViewTabs
          label={t('tabs.label')}
          value={location.tab}
          labels={{ all: t('tabs.all'), upcoming: t('tabs.upcoming') }}
          onChange={selectTab}
        />
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <ActionDisclosure
            className="shrink-0"
            label={t('actions.more')}
            ariaLabel={t('actions.more')}
            trigger={<MoreHorizontal aria-hidden="true" />}
            align="end"
            triggerClassName="!h-11 !w-11 !min-h-11 !min-w-11 shrink-0 px-0 md:!h-9 md:!w-9 md:!min-h-9 md:!min-w-9"
            actions={[
              { label: t('actions.importFile'), onSelect: () => setImportOpen(true) },
              {
                label: t('actions.repeatingRules'),
                onSelect: () =>
                  leaveAfterAsking(() =>
                    navigateOwn(() => navigate('/transactions?tab=upcoming#repeating'))
                  ),
              },
              {
                label: t('actions.categories'),
                onSelect: () =>
                  leaveAfterAsking(() =>
                    navigateOwn(() => navigate('/settings?section=categories'))
                  ),
              },
            ]}
          />
          <Button
            className="!h-11 !min-h-11 px-3 md:!h-9 md:!min-h-9"
            aria-label={t('actions.newTransaction')}
            onClick={() => openTransactionDialog()}
          >
            <Plus size={15} aria-hidden="true" className="max-sm:hidden" />
            {t('actions.new')}
          </Button>
        </div>
      </div>

      {location.tab === 'upcoming' ? (
        <div
          id="transactions-upcoming-panel"
          role="tabpanel"
          aria-labelledby="transactions-upcoming-tab"
          className="min-w-0 xl:min-h-0 xl:flex-1"
        >
          <Upcoming />
        </div>
      ) : (
        // The All workspace (and its page query) exists only while its tab is shown.
        <AllTransactions
          location={location}
          go={go}
          onImport={() => setImportOpen(true)}
          confirmDiscard={askToDiscard}
          onEditHoldChange={setEditHold}
          discardSignal={discardSignal}
          latestSelected={latestSelected}
        />
      )}

      <StatementImportDialog open={importOpen || importRequested} onOpenChange={closeImport} />
      <ConfirmDialog
        open={pendingDiscard !== null || blockedLeave}
        onOpenChange={(open) => {
          if (open) return
          setPendingDiscard(null)
          if (blocker.state === 'blocked') blocker.reset()
        }}
        title={t('dialog.discardTitle')}
        description={t('detail.discardEditDescription')}
        confirmLabel={t('dialog.discard')}
        cancelLabel={tCommon('actions.cancel')}
        variant="destructive"
        onConfirm={() => {
          const proceed = pendingDiscard?.proceed
          setPendingDiscard(null)
          if (proceed) {
            proceed()
            return
          }
          // Leaving by Back, Forward or a link: the edit ends even when the page stays mounted.
          setDiscardSignal((value) => value + 1)
          if (blocker.state === 'blocked') blocker.proceed()
        }}
      />
    </div>
  )
}

function AllTransactions({
  location,
  go,
  onImport,
  confirmDiscard,
  onEditHoldChange,
  discardSignal,
  latestSelected,
}: {
  location: TransactionListLocation
  go: GoToLocation
  onImport: () => void
  confirmDiscard: ConfirmDiscard
  onEditHoldChange: (hold: EditHold) => void
  /** Bumped when unsaved edits were discarded to leave by Back, Forward or a link. */
  discardSignal: number
  latestSelected: () => string | null
}) {
  const { t } = useTranslation('transactions')
  const liveDocked = useMediaQuery(TRANSACTION_DOCK_QUERY)
  const { openTransactionDialog } = useUIStore()
  const { accounts, archivedAccounts, fetch: fetchAccounts } = useAccountStore()
  const { categories, fetch: fetchCategories } = useCategoryStore()
  const listHeadingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    void Promise.allSettled([fetchAccounts(), fetchCategories()])
  }, [fetchAccounts, fetchCategories])

  // Edit mode is local: it never enters the address, so Back and shared links show records only.
  const [edit, setEdit] = useState<EditSession | null>(null)
  const docked = edit?.docked ?? liveDocked
  /** Docked only because an edit began at 1920px or wider and the window has since narrowed. */
  const frozenDock = docked && !liveDocked
  const editHold: EditHold = edit?.saving ? 'saving' : edit?.dirty ? 'dirty' : 'none'
  useEffect(() => {
    onEditHoldChange(editHold)
    return () => onEditHoldChange('none')
  }, [editHold, onEditHoldChange])
  const markDirty = useCallback(
    (dirty: boolean) =>
      setEdit((current) => (current && current.dirty !== dirty ? { ...current, dirty } : current)),
    []
  )
  const markSaving = useCallback(
    (saving: boolean) =>
      setEdit((current) =>
        current && current.saving !== saving ? { ...current, saving } : current
      ),
    []
  )
  const [seenDiscardSignal, setSeenDiscardSignal] = useState(discardSignal)
  if (seenDiscardSignal !== discardSignal) {
    setSeenDiscardSignal(discardSignal)
    setEdit(null)
  }
  /**
   * Every change that would end edit mode goes through here: a save in flight holds it (as the
   * old modal did), and unsaved edits are asked about first.
   */
  const leaveEdit: ConfirmDiscard = (proceed) => {
    if (edit?.saving) return
    const discard = () => {
      setEdit(null)
      proceed()
    }
    if (edit?.dirty) confirmDiscard(discard)
    else discard()
  }

  const applyScope = (patch: TransactionScopePatch, options?: { replace?: boolean }) =>
    go((current) => withTransactionScope(current, patch), options)
  const scope = (patch: TransactionScopePatch, options?: { replace?: boolean }) =>
    leaveEdit(() => applyScope(patch, options))
  /** A chosen record renders at once, so the previous one's actions never stay clickable. */
  const select = (id: string, options?: { replace?: boolean }) =>
    go((current) => ({ ...current, selected: id }), { ...options, flushSync: true })
  const openRecord = (id: string) => {
    if (id === edit?.id) select(id)
    else leaveEdit(() => select(id))
  }
  const showRelated = ({
    description,
    account_id: account,
  }: {
    description: string
    account_id: string
  }) => scope({ search: description, account })

  // The draft follows the address whenever it changes (typing, Back, Clear) so Back restores it.
  const [searchDraft, setSearchDraft] = useState(location.search)
  const [addressSearch, setAddressSearch] = useState(location.search)
  if (addressSearch !== location.search) {
    setAddressSearch(location.search)
    setSearchDraft(location.search)
  }
  const deferredSearch = useDeferredValue(location.search)

  const scopeRequest = {
    search: deferredSearch,
    type: location.type,
    account: location.account,
    category: location.category,
    dateFrom: location.dateFrom,
    dateTo: location.dateTo,
    status: location.status,
    currency: location.currency,
    reviewReason: location.reviewReason ?? undefined,
  }
  const pageQuery = useTransactionPageQuery({
    ...scopeRequest,
    sort: location.sort,
    direction: location.direction,
    page: location.page,
    pageSize: location.pageSize,
  })
  usePageReady(pageQuery.hasResult || pageQuery.error !== null)
  // The figures answer this filter scope only once its read has settled (and the search typed is
  // the one read); until then the previous figures stay on screen, marked as updating.
  const totalsRefreshing = pageQuery.totalsLoading || deferredSearch !== searchDraft
  // Shown figures, page count and currency options that still answer the previous filter.
  const totalsBusy = pageQuery.hasResult && totalsRefreshing
  const settled = pageQuery.hasResult && !totalsRefreshing && !pageQuery.error
  const unfilteredTotal = location.reviewReason === null ? pageQuery.total : null
  const reviewCounts = settledReviewCounts(pageQuery.reviewCounts, { settled, unfilteredTotal })
  const heldReviewCounts = settledReviewCounts(pageQuery.reviewCounts, {
    settled: pageQuery.hasResult && !pageQuery.error,
    unfilteredTotal,
  })
  const totalPages = Math.max(1, Math.ceil(pageQuery.total / location.pageSize))

  // A page past the end (deleted rows, a shared link) settles on the last real page.
  useEffect(() => {
    if (!settled || location.page <= totalPages) return
    go((current) => ({ ...current, page: totalPages }), { replace: true })
  }, [go, location.page, settled, totalPages])

  const allAccounts = useMemo(
    () => [...accounts, ...archivedAccounts],
    [accounts, archivedAccounts]
  )
  const hasActiveFilters = countActiveTransactionFilters(location) > 0
  const shownId = location.selected ?? (docked ? (pageQuery.rows[0]?.id ?? null) : null)
  // Docked with no record chosen, the pane shows the first listed row, which is the previous
  // page's or filter's until the new rows arrive.
  const paneBusy = location.selected === null && pageQuery.hasResult && pageQuery.isLoading
  const totalsState: TransactionTotalsState = pageQuery.error
    ? 'unavailable'
    : pageQuery.hasResult
      ? 'ready'
      : 'loading'

  // Leaving a record by choice is navigation; a record that ended (deleted, missing) is not,
  // so Back never reopens it.
  const leaveSelection = () =>
    go((current) => ({ ...current, selected: null }), { flushSync: true })
  const endSelection = () => {
    setEdit(null)
    go((current) => ({ ...current, selected: null }), { replace: true, flushSync: true })
  }
  // The sheet keeps its last record through the closing animation and for focus return.
  const [sheetRecord, setSheetRecord] = useState(location.selected)
  if (location.selected !== null && location.selected !== sheetRecord) {
    setSheetRecord(location.selected)
  }
  // When the selected record changes some other way (Back, Forward, a link), its edit ends with
  // it. The check waits for the address to change, because it can update after the edit that
  // asked for it.
  const [editSelectedId, setEditSelectedId] = useState(location.selected)
  if (editSelectedId !== location.selected) {
    setEditSelectedId(location.selected)
    if (edit && edit.id !== location.selected) setEdit(null)
  }
  const editing = edit !== null && edit.id === shownId

  /**
   * Edit mode for a record, shown in the pane or sheet; the record is pinned in the address.
   * Only the record on screen can be edited: while a newer selection has not rendered yet, an
   * Edit click on the outgoing record is ignored rather than editing it and reselecting it.
   */
  const startEdit = (id: string) => {
    if (id === edit?.id || latestSelected() !== location.selected) return
    leaveEdit(() => {
      setEdit({ id, docked: liveDocked, dirty: false, saving: false })
      if (location.selected !== id) select(id, { replace: shownId === id })
    })
  }
  const detailEditProps = {
    editing,
    onEditingChange: (next: boolean) => (next && shownId ? startEdit(shownId) : setEdit(null)),
    onEditEscape: () => leaveEdit(() => {}),
    onDirtyChange: markDirty,
    onSavingChange: markSaving,
  }

  const emptyState = pageQuery.error ? (
    <ErrorState
      title={t('loadError.title')}
      description={pageQuery.error}
      onRetry={() => invalidateTransactionPage('review')}
      className="py-8"
    />
  ) : !pageQuery.hasResult ? (
    <div className="flex flex-col gap-2 p-3" aria-busy="true">
      <span className="sr-only" role="status">
        {t('list.loading')}
      </span>
      {Array.from({ length: 6 }, (_, index) => (
        <Skeleton key={index} className="h-12 w-full" />
      ))}
    </div>
  ) : !hasActiveFilters ? (
    <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
      <span className="native-inset text-muted-foreground mb-3 grid size-10 place-items-center">
        <ArrowLeftRight size={18} aria-hidden="true" />
      </span>
      <p className="text-base font-semibold">{t('empty.title')}</p>
      <p className="text-muted-foreground mt-1 max-w-sm text-sm">{t('empty.description')}</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <Button className="!h-11 md:!h-9" onClick={() => openTransactionDialog()}>
          <Plus size={16} aria-hidden="true" /> {t('addTransaction')}
        </Button>
        <Button variant="outline" className="!h-11 md:!h-9" onClick={onImport}>
          {t('actions.importFile')}
        </Button>
      </div>
    </div>
  ) : (
    <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
      <Search size={18} className="text-muted-foreground" aria-hidden="true" />
      <p className="mt-2 text-base font-semibold">{t('noMatching')}</p>
      <Button
        variant="ghost"
        className="mt-2 !h-11 md:!h-9"
        onClick={() => scope(CLEARED_TRANSACTION_FILTERS)}
      >
        {t('filters.clear')}
      </Button>
    </div>
  )

  return (
    <>
      <div
        id="transactions-all-panel"
        role="tabpanel"
        aria-labelledby="transactions-all-tab"
        className={
          !(docked && shownId)
            ? 'flex min-w-0 flex-col min-[1920px]:min-h-0 min-[1920px]:flex-1'
            : frozenDock
              ? // The list squeezes; the pane never pushes the page wider than the window.
                'grid min-w-0 grid-cols-[minmax(0,1fr)_min(clamp(420px,26vw,600px),60%)] gap-4'
              : 'grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(420px,26vw,600px)] grid-rows-[minmax(0,1fr)] gap-5'
        }
      >
        <div className="flex min-w-0 flex-col gap-2 min-[1920px]:min-h-0 min-[1920px]:flex-1 sm:gap-3">
          <TransactionFilters
            location={location}
            searchDraft={searchDraft}
            accounts={allAccounts}
            categories={categories}
            currencies={pageQuery.currencies}
            currenciesBusy={totalsBusy}
            reviewCounts={reviewCounts}
            onSearchChange={(search) =>
              leaveEdit(() => {
                setSearchDraft(search)
                applyScope({ search }, { replace: true })
              })
            }
            onScope={scope}
            onClear={() => scope(CLEARED_TRANSACTION_FILTERS)}
          />
          <TransactionKpi
            result={pageQuery}
            state={totalsState}
            refreshing={totalsBusy}
            request={scopeRequest}
            preset={transactionPeriodPreset(location)}
            // Review counts ignore the review reason: under another reason the pending count
            // would describe rows that are not shown.
            pending={
              location.reviewReason === null || location.reviewReason === 'pending'
                ? (heldReviewCounts?.pending ?? null)
                : null
            }
          />
          <ClassificationPointer
            count={heldReviewCounts?.unclassified ?? null}
            busy={!settled}
            active={location.reviewReason === 'unclassified'}
            onShow={() => scope({ reviewReason: 'unclassified' })}
            onClear={() => scope({ reviewReason: null })}
          />
          <ErrorBanner
            title={t('loadError.title')}
            message={pageQuery.rows.length > 0 ? pageQuery.error : null}
            onRetry={() => invalidateTransactionPage('review')}
          />
          <TransactionList
            rows={pageQuery.rows}
            busy={pageQuery.hasResult && pageQuery.isLoading}
            totalBusy={totalsBusy}
            total={pageQuery.total}
            page={location.page}
            pageSize={location.pageSize}
            sort={location.sort}
            direction={location.direction}
            selectedId={shownId}
            headingRef={listHeadingRef}
            emptyState={emptyState}
            onSelect={openRecord}
            onStep={docked ? (id) => leaveEdit(() => select(id, { replace: true })) : undefined}
            onEdit={startEdit}
            onSort={(sort, direction) => scope({ sort, direction })}
            onPage={(page) => leaveEdit(() => go((current) => ({ ...current, page })))}
            onPageSize={(pageSize) => scope({ pageSize })}
          />
        </div>

        {docked && shownId ? (
          <aside
            aria-labelledby="transaction-detail-heading"
            data-dock-frozen={frozenDock ? '' : undefined}
            className={
              frozenDock
                ? `native-panel sticky top-0 flex min-h-0 min-w-0 flex-col self-start overflow-hidden pt-5 ${FROZEN_DOCK_HEIGHT}`
                : // Pinned to the window's right and bottom edges: the bleed cancels the shell's
                  // padding there (lg:pb-8, 2xl:px-10, then px-12 from 160rem).
                  'native-pane -mr-10 -mb-8 flex h-auto flex-col overflow-hidden rounded-tl-xl border-t pt-5 min-[160rem]:-mr-12'
            }
          >
            <h2 id="transaction-detail-heading" className="sr-only">
              {t('detail.heading')}
            </h2>
            <div
              aria-busy={paneBusy || undefined}
              className="refresh-hold flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <TransactionDetail
                key={shownId}
                id={shownId}
                listed={pageQuery.rows.find((row) => row.id === shownId)}
                onClose={endSelection}
                onOpen={openRecord}
                onShowRelated={showRelated}
                {...detailEditProps}
              />
            </div>
          </aside>
        ) : null}
      </div>

      {!docked ? (
        <Sheet
          open={location.selected !== null}
          onOpenChange={(open) => {
            if (!open) leaveEdit(leaveSelection)
          }}
        >
          <SheetContent
            side="right"
            className="flex w-[calc(100vw-1rem)] flex-col gap-0 overflow-hidden p-0 pt-4 sm:max-w-xl sm:pt-5 [&_[data-detail-header]]:pr-10"
            onEscapeKeyDown={(event) => {
              // Escape leaves edit mode first (asking when there are unsaved changes); the next
              // one closes the sheet.
              if (!editing) return
              event.preventDefault()
              leaveEdit(() => {})
            }}
            onCloseAutoFocus={(event) => {
              // Return to the record's row when it is still listed, else to the list itself.
              const row = Array.from(
                document.querySelectorAll<HTMLElement>('[data-transaction-row]')
              ).find((element) => element.dataset.transactionRow === sheetRecord)
              const target = row ?? listHeadingRef.current
              if (!target) return
              event.preventDefault()
              target.focus()
            }}
          >
            <SheetHeader className="sr-only">
              <SheetTitle>{t('detail.heading')}</SheetTitle>
              <SheetDescription>{t('detail.description')}</SheetDescription>
            </SheetHeader>
            {sheetRecord ? (
              <TransactionDetail
                key={sheetRecord}
                id={sheetRecord}
                listed={pageQuery.rows.find((row) => row.id === sheetRecord)}
                onClose={endSelection}
                onOpen={openRecord}
                onShowRelated={showRelated}
                {...detailEditProps}
              />
            ) : null}
          </SheetContent>
        </Sheet>
      ) : null}
    </>
  )
}
