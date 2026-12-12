import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import { Landmark, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorBanner } from '@/components/ui/error-banner'
import { ErrorState } from '@/components/ui/error-state'
import { NativePanel, PageToolbar } from '@/components/ui/native-layout'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { AccountDetail } from '@/components/accounts/account-detail'
import { UnlinkedHoldingsButton } from '@/components/accounts/account-holdings'
import { AccountTable, type AccountTableGroup } from '@/components/accounts/account-list'
import { AccountPaneHoldContext } from '@/components/accounts/account-pane-hold'
import { AccountsKpi } from '@/components/accounts/accounts-kpi'
import { accountRowId } from '@/components/accounts/account-visuals'
import {
  ACCOUNT_GROUPS,
  groupAccountsByKind,
  latestRecord,
} from '@/components/accounts/account-groups'
import type { AccountHistoryRange } from '@/components/accounts/account-history-batch'
import { useAccountHistoryBatch } from '@/components/accounts/use-account-history-batch'
import { useAccountGroupViews } from '@/components/accounts/use-account-group-views'
import { useUIStore } from '@/stores/ui-store'
import { useAccountStore } from '@/stores/account-store'
import { useInvestmentStore } from '@/stores/investment-store'
import { getErrorMessage } from '@/lib/errors'
import { isTauri } from '@/lib/runtime'
import { cn } from '@/lib/utils'
import type { Account } from '@/types/database'

const ConfirmDialog = lazy(() =>
  import('@/components/shared/confirm-dialog').then((m) => ({
    default: m.ConfirmDialog,
  }))
)

const ACCOUNT_FILTERS = ['all', 'assets', 'debts'] as const
type AccountFilter = (typeof ACCOUNT_FILTERS)[number]

/** The pane docks beside the table on wide windows, like the Transactions pane. */
const ACCOUNT_DOCK_QUERY = '(min-width: 1920px)'
/** The window minus the shell's top bar and padding (plus the title bar in the desktop app). */
const DOCKED_PAGE_HEIGHT = isTauri
  ? 'min-[1920px]:h-[calc(100dvh-6.25rem)]'
  : 'min-[1920px]:h-[calc(100dvh-3.75rem)]'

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

export function Accounts() {
  const { t } = useTranslation('accounts')
  const { t: tCommon } = useTranslation('common')
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { openAccountDialog } = useUIStore()
  const {
    accounts,
    archivedAccounts,
    isLoading,
    fetchError,
    fetch,
    remove,
    archive,
    unarchive,
    setPrimary,
  } = useAccountStore()
  const fetchInvestments = useInvestmentStore((state) => state.fetch)
  const liveDocked = useMediaQuery(ACCOUNT_DOCK_QUERY)
  /**
   * While a dialog opened from the pane is open, the layout it opened in (docked pane or sheet)
   * stays put, so a resize across the breakpoint never remounts the dialog and loses its draft.
   */
  const [paneHold, setPaneHold] = useState<{ docked: boolean; dialogs: number } | null>(null)
  const docked = paneHold?.docked ?? liveDocked
  /** Docked only because a pane dialog opened at 1920px or wider and the window has narrowed. */
  const frozenDock = docked && !liveDocked
  const holdPane = useCallback(() => {
    const dockedNow = window.matchMedia?.(ACCOUNT_DOCK_QUERY).matches ?? false
    setPaneHold((current) =>
      current ? { ...current, dialogs: current.dialogs + 1 } : { docked: dockedNow, dialogs: 1 }
    )
    return () =>
      setPaneHold((current) =>
        current && current.dialogs > 1 ? { ...current, dialogs: current.dialogs - 1 } : null
      )
  }, [])

  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [archiveId, setArchiveId] = useState<string | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isArchiving, setIsArchiving] = useState(false)
  const [settingPrimaryId, setSettingPrimaryId] = useState<string | null>(null)
  const [filter, setFilter] = useState<AccountFilter>('all')
  const [showArchived, setShowArchived] = useState<boolean | null>(null)
  const [range, setRange] = useState<AccountHistoryRange>('6m')
  const [pendingInitialLink, setPendingInitialLink] = useState(() =>
    Boolean(searchParams.get('account')?.trim())
  )
  const detailRef = useRef<HTMLElement>(null)
  const landingRef = useRef<HTMLHeadingElement>(null)
  const focusedAccountId = useRef<string | null>(null)
  const requestedAccountId = searchParams.get('account')?.trim() || null

  useEffect(() => {
    let cancelled = false
    void fetch()
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setPendingInitialLink(false)
      })
    return () => {
      cancelled = true
    }
  }, [fetch])

  // Holdings feed the pane's Holdings section and the footer's unlinked-holdings entry.
  useEffect(() => {
    void fetchInvestments().catch(() => {})
  }, [fetchInvestments])

  const activeAccount = requestedAccountId
    ? accounts.find((account) => account.id === requestedAccountId)
    : undefined
  const archivedAccount =
    requestedAccountId && !activeAccount
      ? archivedAccounts.find((account) => account.id === requestedAccountId)
      : undefined
  const selectedAccount = activeAccount ?? archivedAccount
  const selectedId = selectedAccount?.id ?? null
  const fromAccountList = Boolean(location.state?.fromAccountList)

  const groups = useMemo(() => groupAccountsByKind(accounts), [accounts])
  const groupViews = useAccountGroupViews(accounts)
  const accountIds = useMemo(
    () => new Set([...accounts, ...archivedAccounts].map((account) => account.id)),
    [accounts, archivedAccounts]
  )
  // Docked with nothing chosen, the pane shows the primary account, else the first row.
  const defaultAccount = useMemo(
    () =>
      accounts.find((account) => account.is_primary === 1) ??
      ACCOUNT_GROUPS.map((kind) => groups[kind][0]).find(Boolean),
    [accounts, groups]
  )
  const shownAccount =
    selectedAccount ?? (docked && !requestedAccountId ? defaultAccount : undefined)
  const dockedAccountId = docked ? (shownAccount?.id ?? null) : null

  // One history read feeds the KPI, the table's last-recorded column and the pane chart.
  const historyAccounts = useMemo(
    () => (archivedAccount ? [...accounts, archivedAccount] : accounts),
    [accounts, archivedAccount]
  )
  const historyIds = useMemo(() => historyAccounts.map((account) => account.id), [historyAccounts])
  const history = useAccountHistoryBatch(
    historyIds,
    historyAccounts.map((account) => `${account.balance}:${account.updated_at}`).join('|'),
    historyAccounts.map((account) => `${account.id}:${account.currency}`).join('|'),
    range
  )
  const today = dayjs().format('YYYY-MM-DD')
  const lastRecorded = useMemo(() => {
    const dates = new Map<string, string>()
    if (history.windowStart === null) return dates
    for (const [id, points] of history.series) {
      const record = latestRecord(points, today)
      if (record) dates.set(id, record.date)
    }
    return dates
  }, [history.series, history.windowStart, today])
  const historySettled = history.status === 'ready'

  // The sheet keeps showing the last account while it animates closed.
  const [sheetAccountId, setSheetAccountId] = useState(selectedId)
  if (selectedId && selectedId !== sheetAccountId) setSheetAccountId(selectedId)
  const sheetAccount =
    accounts.find((account) => account.id === sheetAccountId) ??
    archivedAccounts.find((account) => account.id === sheetAccountId)

  // Docked: a linked account takes focus; a row chosen from the table keeps it on the row.
  useLayoutEffect(() => {
    if (!docked) {
      focusedAccountId.current = selectedId
      return
    }
    const previous = focusedAccountId.current
    if (selectedId === previous) return
    focusedAccountId.current = selectedId
    if (selectedId) {
      if (fromAccountList) return
      const detail = detailRef.current
      const main = detail?.closest('main')
      detail?.focus({ preventScroll: true })
      if (!main) return
      // The frame also focuses main when reaching this route from another page.
      const frame = window.requestAnimationFrame(() => {
        if (document.activeElement === main) detail?.focus({ preventScroll: true })
      })
      return () => window.cancelAnimationFrame(frame)
    }
    if (previous) {
      const target = document.getElementById(accountRowId(previous)) ?? landingRef.current
      target?.focus()
    }
  }, [docked, fromAccountList, selectedId])

  // A docked pane that gives way to no sheet (narrowed with nothing chosen, as when a held dialog
  // finally closes) takes the focus with it: return it to the account's row, else the heading.
  const previousDockedId = useRef(dockedAccountId)
  useLayoutEffect(() => {
    const previous = previousDockedId.current
    previousDockedId.current = dockedAccountId
    if (!previous || dockedAccountId || selectedId) return
    if (document.activeElement && document.activeElement !== document.body) return
    ;(document.getElementById(accountRowId(previous)) ?? landingRef.current)?.focus()
  }, [dockedAccountId, selectedId])

  const retry = () => void fetch().catch(() => {})
  const hasAccounts = accounts.length + archivedAccounts.length > 0
  const initialLoadError = hasAccounts ? null : fetchError
  const missingLink =
    requestedAccountId && !pendingInitialLink && !isLoading && !fetchError && !selectedId
  const waitingForLink = requestedAccountId && pendingInitialLink && !selectedId

  const closeSelection = () => {
    if (fromAccountList) {
      void navigate(-1)
      return
    }
    if (archivedAccount) setShowArchived(true)
    const remaining = new URLSearchParams(searchParams)
    remaining.delete('account')
    void navigate({ search: remaining.toString() }, { replace: true })
  }

  const archivedOpen = showArchived ?? (accounts.length === 0 || Boolean(archivedAccount))
  const tableGroups: AccountTableGroup[] = ACCOUNT_GROUPS.filter(
    (kind) =>
      groups[kind].length > 0 &&
      (filter === 'all' || (filter === 'debts' ? kind === 'cards' : kind !== 'cards'))
  ).map((kind) => ({
    key: kind,
    title: t(`groups.${kind}`),
    accounts: groups[kind],
    view: groupViews[kind],
  }))
  const filteredEmpty = accounts.length > 0 && tableGroups.length === 0
  if (archivedOpen && archivedAccounts.length > 0) {
    tableGroups.push({
      key: 'archived',
      title: t('archived.title'),
      accounts: archivedAccounts,
      archived: true,
    })
  }

  const handleDelete = async () => {
    if (!deleteId) return
    setIsDeleting(true)
    try {
      await remove(deleteId)
      toast.success(t('toast.deleted'))
      setDeleteId(null)
      if (deleteId === requestedAccountId) closeSelection()
    } catch (error) {
      toast.error(getErrorMessage(error, t('toast.error')))
    } finally {
      setIsDeleting(false)
    }
  }

  const handleArchive = async () => {
    if (!archiveId) return
    setIsArchiving(true)
    try {
      await archive(archiveId)
      toast.success(t('toast.archived'))
      setArchiveId(null)
    } catch (error) {
      toast.error(getErrorMessage(error, t('toast.error')))
    } finally {
      setIsArchiving(false)
    }
  }

  const handleRestore = async (id: string) => {
    try {
      await unarchive(id)
      toast.success(t('toast.restored'))
    } catch (error) {
      toast.error(getErrorMessage(error, t('toast.error')))
    }
  }

  const handleSetPrimary = async (id: string) => {
    setSettingPrimaryId(id)
    try {
      await setPrimary(id)
      toast.success(t('toast.primaryUpdated'))
    } catch (error) {
      toast.error(getErrorMessage(error, t('toast.error')))
    } finally {
      setSettingPrimaryId(null)
    }
  }

  const renderDetail = (account: Account) => {
    const archived = !accounts.some((active) => active.id === account.id)
    return (
      <AccountPaneHoldContext key={account.id} value={holdPane}>
        <AccountDetail
          account={account}
          archived={archived}
          history={history}
          lastRecorded={lastRecorded.get(account.id) ?? null}
          panelRef={detailRef}
          onEdit={() => openAccountDialog(account.id)}
          onSetPrimary={() => void handleSetPrimary(account.id)}
          isSettingPrimary={settingPrimaryId === account.id}
          onArchive={() => {
            if (archived) void handleRestore(account.id)
            else setArchiveId(account.id)
          }}
          onDelete={() => setDeleteId(account.id)}
        />
      </AccountPaneHoldContext>
    )
  }

  const addAccount = (
    <Button className="min-h-11 md:h-9 md:min-h-9" onClick={() => openAccountDialog()}>
      <Plus aria-hidden="true" />
      {t('addAccount')}
    </Button>
  )

  const dockedPane = docked && shownAccount ? shownAccount : null

  return (
    // Same toolbar row as Transactions (its tab track is 2.375rem from md, gap-2/sm:gap-3), so the
    // docked pane starts at the same height on every page.
    <div className={cn('page-content min-w-0 gap-2 sm:gap-3', DOCKED_PAGE_HEIGHT)}>
      <PageToolbar
        className="md:min-h-[2.375rem]"
        leading={
          <h2
            ref={landingRef}
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight outline-none"
          >
            {t('title')}
          </h2>
        }
        actions={addAccount}
      />

      <div
        className={
          !dockedPane
            ? 'flex min-w-0 flex-col min-[1920px]:min-h-0 min-[1920px]:flex-1'
            : frozenDock
              ? // The list squeezes; the pane never pushes the page wider than the window.
                'grid min-w-0 grid-cols-[minmax(0,1fr)_min(clamp(420px,26vw,600px),60%)] gap-4'
              : 'grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(420px,26vw,600px)] grid-rows-[minmax(0,1fr)] gap-5'
        }
      >
        <div className="flex min-w-0 flex-col gap-3 min-[1920px]:min-h-0 min-[1920px]:flex-1 min-[1920px]:overflow-y-auto min-[1920px]:overscroll-contain">
          <ErrorBanner
            title={t('load.refreshError')}
            message={initialLoadError ? null : fetchError}
            onRetry={retry}
          />

          {missingLink ? (
            <p className="native-callout" data-tone="warning" role="alert">
              {t('link.unknown')}
            </p>
          ) : null}

          {(isLoading && !hasAccounts) || waitingForLink ? (
            <AccountsSkeleton label={t('load.loading')} />
          ) : initialLoadError ? (
            <ErrorState title={t('load.error')} description={initialLoadError} onRetry={retry} />
          ) : !hasAccounts ? (
            <NativePanel className="flex flex-col overflow-hidden">
              <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <div className="bg-accent-muted mb-4 flex h-14 w-14 items-center justify-center rounded-xl">
                  <Landmark size={28} className="text-accent" aria-hidden="true" />
                </div>
                <h2 className="mb-2 text-lg font-semibold">{t('empty.title')}</h2>
                <p className="text-muted-foreground mb-4 max-w-sm text-sm">
                  {t('empty.description')}
                </p>
                {addAccount}
              </div>
              <div className="border-border flex justify-end border-t px-4 py-2 text-sm empty:hidden">
                <UnlinkedHoldingsButton accountIds={accountIds} />
              </div>
            </NativePanel>
          ) : (
            <>
              {accounts.length > 0 ? (
                <AccountsKpi
                  accounts={accounts}
                  views={groupViews}
                  history={history}
                  range={range}
                  onRangeChange={setRange}
                />
              ) : (
                <NativePanel className="px-4 py-5">
                  <h2 className="text-base font-semibold">{t('noActive.title')}</h2>
                  <p className="text-muted-foreground mt-1 text-sm">{t('noActive.description')}</p>
                </NativePanel>
              )}
              <AccountTable
                groups={tableGroups}
                selectedId={shownAccount?.id ?? null}
                lastRecorded={lastRecorded}
                historySettled={historySettled}
                className={dockedPane ? 'min-h-0 flex-1' : undefined}
                toolbar={
                  accounts.length > 0 ? (
                    <div
                      role="group"
                      aria-label={t('filters.label')}
                      className="native-segmented max-md:[&>button]:min-h-11"
                    >
                      {ACCOUNT_FILTERS.map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={filter === value}
                          onClick={() => setFilter(value)}
                        >
                          {t(`filters.${value}`)}
                        </button>
                      ))}
                    </div>
                  ) : null
                }
                footer={
                  <TableFooter
                    emptyFilter={filteredEmpty ? filter : null}
                    archivedCount={archivedAccounts.length}
                    archivedOpen={archivedOpen}
                    onToggleArchived={() => setShowArchived(!archivedOpen)}
                    accountIds={accountIds}
                  />
                }
              />
            </>
          )}
        </div>

        {dockedPane ? (
          // The shared docked pane: pinned to the window's right edge, level with the list column.
          <aside
            aria-label={t('pane.heading')}
            data-dock-frozen={frozenDock ? '' : undefined}
            className={
              frozenDock
                ? 'native-panel flex min-w-0 flex-col self-start overflow-hidden'
                : 'native-pane'
            }
          >
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-5">
              {renderDetail(dockedPane)}
            </div>
          </aside>
        ) : null}
      </div>

      {!docked ? (
        <Sheet
          open={Boolean(selectedAccount)}
          onOpenChange={(open) => {
            if (!open) closeSelection()
          }}
        >
          <SheetContent
            side="right"
            className="flex w-[calc(100vw-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              detailRef.current?.focus({ preventScroll: true })
            }}
            onCloseAutoFocus={(event) => {
              // Return to the account's row when it is still listed, else to the page heading.
              const target =
                (sheetAccountId ? document.getElementById(accountRowId(sheetAccountId)) : null) ??
                landingRef.current
              if (!target) return
              event.preventDefault()
              target.focus()
            }}
          >
            <SheetHeader className="shrink-0 px-4 pt-4 pr-12 pb-0 sm:px-5 sm:pt-5">
              <SheetTitle className="text-muted-foreground text-sm font-medium">
                {t('pane.heading')}
              </SheetTitle>
              <SheetDescription className="sr-only">{t('pane.description')}</SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {sheetAccount ? renderDetail(sheetAccount) : null}
            </div>
          </SheetContent>
        </Sheet>
      ) : null}

      <Suspense>
        <ConfirmDialog
          open={!!archiveId}
          onOpenChange={(open) => !open && setArchiveId(null)}
          title={t('archiveAccount')}
          description={t('archiveConfirm')}
          confirmLabel={t('archiveAccount')}
          cancelLabel={tCommon('actions.cancel')}
          isLoading={isArchiving}
          onConfirm={handleArchive}
        />
        <ConfirmDialog
          open={!!deleteId}
          onOpenChange={(open) => !open && setDeleteId(null)}
          title={t('deleteAccount')}
          description={t('deleteConfirm')}
          confirmLabel={tCommon('actions.delete')}
          cancelLabel={tCommon('actions.cancel')}
          variant="destructive"
          isLoading={isDeleting}
          onConfirm={handleDelete}
        />
      </Suspense>
    </div>
  )
}

function TableFooter({
  emptyFilter,
  archivedCount,
  archivedOpen,
  onToggleArchived,
  accountIds,
}: {
  /** The chosen filter when it leaves no active account rows. */
  emptyFilter: AccountFilter | null
  archivedCount: number
  archivedOpen: boolean
  onToggleArchived: () => void
  accountIds: ReadonlySet<string>
}) {
  const { t } = useTranslation('accounts')
  return (
    <>
      {emptyFilter ? (
        <div className="border-border border-t px-4 py-5" role="status">
          <p className="font-semibold">
            {t(emptyFilter === 'debts' ? 'filters.noDebts' : 'filters.noAssets')}
          </p>
          <p className="text-muted-foreground mt-1 text-sm">{t('filters.tryAnother')}</p>
        </div>
      ) : null}
      <div className="border-border text-muted-foreground flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-4 py-2 text-sm">
        {archivedCount > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 min-h-11 md:min-h-9"
            aria-expanded={archivedOpen}
            aria-controls={archivedOpen ? 'accounts-group-archived' : undefined}
            onClick={onToggleArchived}
          >
            {archivedOpen ? t('archived.hide') : t('archived.show')}
            <span className="tabular-nums">({archivedCount})</span>
          </Button>
        ) : (
          <span>{t('table.balancesNote')}</span>
        )}
        <UnlinkedHoldingsButton accountIds={accountIds} />
      </div>
    </>
  )
}

function AccountsSkeleton({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-3" role="status">
      <span className="sr-only">{label}</span>
      <NativePanel as="div" className="p-4">
        <div className="flex gap-6">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-24 max-w-full" />
              <Skeleton className="h-8 w-36 max-w-full" />
            </div>
          ))}
        </div>
        <Skeleton className="mt-4 h-40 w-full" />
      </NativePanel>
      <NativePanel as="div">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="native-row">
            <span className="flex items-center gap-3">
              <Skeleton className="size-8 shrink-0" />
              <Skeleton className="h-4 w-32 max-w-full" />
            </span>
          </div>
        ))}
      </NativePanel>
    </div>
  )
}
