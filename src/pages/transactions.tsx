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
import { useNavigate, useSearchParams } from 'react-router'
import { ArrowLeftRight, MoreHorizontal, Plus, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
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
import {
  ClassificationPointer,
  TRANSACTION_DOCK_QUERY,
  TransactionList,
  TransactionTotals,
} from '@/components/transactions/transaction-list'
import { TransactionDetail } from '@/components/transactions/transaction-detail'
import { StatementImportDialog } from '@/components/transactions/statement-import-dialog'
import { Upcoming } from '@/components/transactions/upcoming'
import { useUIStore } from '@/stores/ui-store'
import { useAccountStore } from '@/stores/account-store'
import { useCategoryStore } from '@/stores/category-store'
import { useTransactionPageQuery } from '@/hooks/use-transaction-page-query'
import { invalidateTransactionPage } from '@/lib/transaction-query-events'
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

/** Every address change is derived from the latest location, never from a captured render. */
type GoToLocation = (
  update: (current: TransactionListLocation) => TransactionListLocation,
  options?: { replace?: boolean }
) => void

export function Transactions() {
  const { t } = useTranslation('transactions')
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

  // Legacy and malformed addresses are rewritten once, without a history entry.
  useEffect(() => {
    const canonical = canonicalTransactionListSearch(searchParams, defaultPageSize)
    if (canonical !== null) setSearchParams(new URLSearchParams(canonical), { replace: true })
  }, [defaultPageSize, searchParams, setSearchParams])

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
    (next: URLSearchParams, replace: boolean) => {
      writtenRef.current = { from: searchParams.toString(), to: next.toString() }
      setSearchParams(next, { replace })
    },
    [searchParams, setSearchParams]
  )
  const go = useCallback<GoToLocation>(
    (update, options = {}) => {
      const latest = latestParams()
      const next = serializeTransactionListLocation(
        update(parseTransactionListLocation(latest, defaultPageSize)),
        latest,
        defaultPageSize
      )
      writeParams(new URLSearchParams(next), options.replace ?? false)
    },
    [defaultPageSize, latestParams, writeParams]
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
    go((current) => ({ ...current, tab, selected: null }))
  }

  return (
    <div className="page-content animate-fade-in-up flex min-w-0 flex-col gap-2 min-[1920px]:h-[calc(100dvh-6.5rem)] sm:gap-3">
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
                onSelect: () => navigate('/transactions?tab=upcoming#repeating'),
              },
              { label: t('actions.categories'), onSelect: () => navigate('/categories') },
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
          className="min-w-0 min-[1920px]:min-h-0 min-[1920px]:flex-1"
        >
          <Upcoming />
        </div>
      ) : (
        // The All workspace (and its page query) exists only while its tab is shown.
        <AllTransactions location={location} go={go} onImport={() => setImportOpen(true)} />
      )}

      <StatementImportDialog open={importOpen || importRequested} onOpenChange={closeImport} />
    </div>
  )
}

function AllTransactions({
  location,
  go,
  onImport,
}: {
  location: TransactionListLocation
  go: GoToLocation
  onImport: () => void
}) {
  const { t } = useTranslation('transactions')
  const docked = useMediaQuery(TRANSACTION_DOCK_QUERY)
  const { openTransactionDialog } = useUIStore()
  const { accounts, archivedAccounts, fetch: fetchAccounts } = useAccountStore()
  const { categories, fetch: fetchCategories } = useCategoryStore()
  const listHeadingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    void Promise.allSettled([fetchAccounts(), fetchCategories()])
  }, [fetchAccounts, fetchCategories])

  const scope = (patch: TransactionScopePatch, options?: { replace?: boolean }) =>
    go((current) => withTransactionScope(current, patch), options)
  const openRecord = (id: string) => go((current) => ({ ...current, selected: id }))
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

  const pageQuery = useTransactionPageQuery({
    search: deferredSearch,
    type: location.type,
    account: location.account,
    category: location.category,
    dateFrom: location.dateFrom,
    dateTo: location.dateTo,
    status: location.status,
    currency: location.currency,
    reviewReason: location.reviewReason ?? undefined,
    sort: location.sort,
    direction: location.direction,
    page: location.page,
    pageSize: location.pageSize,
  })
  const settled = !pageQuery.isLoading && !pageQuery.error && deferredSearch === searchDraft
  const reviewCounts = settledReviewCounts(pageQuery.reviewCounts, {
    settled,
    unfilteredTotal: location.reviewReason === null ? pageQuery.total : null,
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
  const totalsState = pageQuery.error ? 'unavailable' : settled ? 'ready' : 'loading'

  // Leaving a record by choice is navigation; a record that ended (deleted, missing) is not,
  // so Back never reopens it.
  const leaveSelection = () => go((current) => ({ ...current, selected: null }))
  const endSelection = () => go((current) => ({ ...current, selected: null }), { replace: true })
  // The sheet keeps its last record through the closing animation and for focus return.
  const [sheetRecord, setSheetRecord] = useState(location.selected)
  if (location.selected !== null && location.selected !== sheetRecord) {
    setSheetRecord(location.selected)
  }

  const emptyState =
    pageQuery.isLoading && pageQuery.rows.length === 0 ? (
      <div className="flex flex-col gap-2 p-3" aria-busy="true">
        <span className="sr-only" role="status">
          {t('list.loading')}
        </span>
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-12 w-full" />
        ))}
      </div>
    ) : pageQuery.error ? (
      <ErrorState
        title={t('loadError.title')}
        description={pageQuery.error}
        onRetry={() => invalidateTransactionPage('review')}
        className="py-8"
      />
    ) : !hasActiveFilters ? (
      <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
        <span className="bg-muted text-muted-foreground mb-3 grid h-10 w-10 place-items-center rounded-lg">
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
          docked && shownId
            ? 'grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(420px,26vw,600px)] gap-4'
            : 'flex min-w-0 flex-col min-[1920px]:min-h-0 min-[1920px]:flex-1'
        }
      >
        <div className="flex min-w-0 flex-col gap-2 min-[1920px]:min-h-0 min-[1920px]:flex-1 sm:gap-3">
          <TransactionFilters
            location={location}
            searchDraft={searchDraft}
            accounts={allAccounts}
            categories={categories}
            currencies={pageQuery.currencies}
            reviewCounts={reviewCounts}
            onSearchChange={(search) => {
              setSearchDraft(search)
              scope({ search }, { replace: true })
            }}
            onScope={scope}
            onClear={() => scope(CLEARED_TRANSACTION_FILTERS)}
          />
          <TransactionTotals result={pageQuery} state={totalsState} />
          <ClassificationPointer
            count={reviewCounts?.unclassified ?? null}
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
            total={pageQuery.total}
            page={location.page}
            pageSize={location.pageSize}
            sort={location.sort}
            direction={location.direction}
            selectedId={shownId}
            headingRef={listHeadingRef}
            emptyState={emptyState}
            onSelect={openRecord}
            onStep={
              docked
                ? (id) => go((current) => ({ ...current, selected: id }), { replace: true })
                : undefined
            }
            onEdit={(id) => openTransactionDialog(id)}
            onSort={(sort, direction) => scope({ sort, direction })}
            onPage={(page) => go((current) => ({ ...current, page }))}
            onPageSize={(pageSize) => scope({ pageSize })}
          />
        </div>

        {docked && shownId ? (
          <aside
            aria-labelledby="transaction-detail-heading"
            className="native-panel max-h-full min-h-0 min-w-0 self-start overflow-y-auto overscroll-contain p-5"
          >
            <h2
              id="transaction-detail-heading"
              className="text-muted-foreground mb-3 text-xs font-medium tracking-wide uppercase"
            >
              {t('detail.heading')}
            </h2>
            <TransactionDetail
              key={shownId}
              id={shownId}
              onClose={endSelection}
              onOpen={openRecord}
              onShowRelated={showRelated}
            />
          </aside>
        ) : null}
      </div>

      {!docked ? (
        <Sheet
          open={location.selected !== null}
          onOpenChange={(open) => {
            if (!open) leaveSelection()
          }}
        >
          <SheetContent
            side="right"
            className="flex w-[calc(100vw-1rem)] flex-col gap-0 overflow-y-auto p-4 sm:max-w-xl sm:p-6"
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
            <SheetHeader className="mb-3 pr-8">
              <SheetTitle className="text-base">{t('detail.heading')}</SheetTitle>
              <SheetDescription className="sr-only">{t('detail.description')}</SheetDescription>
            </SheetHeader>
            {sheetRecord ? (
              <TransactionDetail
                key={sheetRecord}
                id={sheetRecord}
                onClose={endSelection}
                onOpen={openRecord}
                onShowRelated={showRelated}
              />
            ) : null}
          </SheetContent>
        </Sheet>
      ) : null}
    </>
  )
}
