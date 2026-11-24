import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ChevronRight, Landmark, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { FilterPills } from '@/components/ui/filter-pills'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorBanner } from '@/components/ui/error-banner'
import { ErrorState } from '@/components/ui/error-state'
import { AccountActivity } from '@/components/accounts/account-activity'
import { AccountDetail } from '@/components/accounts/account-detail'
import { MetricItem, MetricStrip, NativePanel, PageToolbar } from '@/components/ui/native-layout'
import { AccountGroup, AccountRows } from '@/components/accounts/account-list'
import { accountRowId, formatConverted } from '@/components/accounts/account-visuals'
import { buildLiquidComposition } from '@/components/accounts/account-composition'
import { LiquidCompositionPanel } from '@/components/accounts/liquid-composition-panel'
import { useUIStore } from '@/stores/ui-store'
import { useAccountStore } from '@/stores/account-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { getErrorMessage } from '@/lib/errors'
import { buildAccountsLiquidTotals } from '@/lib/accounts-group-converted-totals'
import { cn } from '@/lib/utils'
import type { Account } from '@/types/database'

const ConfirmDialog = lazy(() =>
  import('@/components/shared/confirm-dialog').then((m) => ({
    default: m.ConfirmDialog,
  }))
)

const ACCOUNT_FILTERS = ['all', 'assets', 'debts'] as const
type AccountFilter = (typeof ACCOUNT_FILTERS)[number]

function isInvestmentLike(account: Pick<Account, 'type'>): boolean {
  return account.type === 'investment' || account.type === 'crypto'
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
  const convertToPreferred = useCurrencyStore((s) => s.convertCurrentToPreferred)
  const getTotalBalanceInPreferred = useCurrencyStore((s) => s.getTotalBalanceInPreferred)
  const preferredCurrency = useCurrencyStore((s) => s.preferredCurrency)
  const mainCurrency = useCurrencyStore((s) => s.mainCurrency)
  const manualRates = useCurrencyStore((s) => s.manualRates)

  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [archiveId, setArchiveId] = useState<string | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isArchiving, setIsArchiving] = useState(false)
  const [settingPrimaryId, setSettingPrimaryId] = useState<string | null>(null)
  const [filter, setFilter] = useState<AccountFilter>('all')
  const [showArchived, setShowArchived] = useState<boolean | null>(null)
  const [showInvestments, setShowInvestments] = useState<boolean | null>(null)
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

  const activeAccount = requestedAccountId
    ? accounts.find((account) => account.id === requestedAccountId)
    : undefined
  const archivedAccount =
    requestedAccountId && !activeAccount
      ? archivedAccounts.find((account) => account.id === requestedAccountId)
      : undefined
  const selectedAccount = activeAccount ?? archivedAccount
  const selectedId = selectedAccount?.id ?? null

  useLayoutEffect(() => {
    const previous = focusedAccountId.current
    if (selectedId === previous) return
    if (selectedId) {
      const detail = detailRef.current
      const main = detail?.closest('main')
      if (main) main.scrollTop = 0
      detail?.focus({ preventScroll: true })
      focusedAccountId.current = selectedId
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
      focusedAccountId.current = null
    }
  }, [selectedId])

  const retry = () => void fetch().catch(() => {})
  const hasAccounts = accounts.length + archivedAccounts.length > 0
  const initialLoadError = hasAccounts ? null : fetchError
  const missingLink =
    requestedAccountId && !pendingInitialLink && !isLoading && !fetchError && !selectedId
  const waitingForLink = requestedAccountId && pendingInitialLink && !selectedId

  const backToAccounts = () => {
    if (location.state?.fromAccountList) {
      void navigate(-1)
      return
    }
    if (selectedAccount && isInvestmentLike(selectedAccount)) setShowInvestments(true)
    else if (archivedAccount) setShowArchived(true)
    const remaining = new URLSearchParams(searchParams)
    remaining.delete('account')
    void navigate({ search: remaining.toString() }, { replace: true })
  }

  const groups = useMemo(() => {
    const liquid: Account[] = []
    const bank: Account[] = []
    const cards: Account[] = []
    const investments: Account[] = []
    const archivedLiquid: Account[] = []
    const archivedInvestments: Account[] = []
    for (const account of accounts) {
      if (isInvestmentLike(account)) investments.push(account)
      else {
        liquid.push(account)
        if (account.type === 'credit_card') cards.push(account)
        else bank.push(account)
      }
    }
    for (const account of archivedAccounts) {
      if (isInvestmentLike(account)) archivedInvestments.push(account)
      else archivedLiquid.push(account)
    }
    return { liquid, bank, cards, investments, archivedLiquid, archivedInvestments }
  }, [accounts, archivedAccounts])
  const pageTotals = useMemo(() => {
    // Currency actions are stable Zustand methods that read current store authority.
    void manualRates
    if (selectedId || groups.liquid.length === 0) return null
    return buildAccountsLiquidTotals({
      liquidAccounts: groups.liquid,
      convertToPreferred,
      getTotalBalanceInPreferred: (accounts) => getTotalBalanceInPreferred(accounts as Account[]),
      preferredCurrency,
      mainCurrency,
    })
  }, [
    groups.liquid,
    selectedId,
    convertToPreferred,
    getTotalBalanceInPreferred,
    preferredCurrency,
    mainCurrency,
    manualRates,
  ])
  const composition = useMemo(
    () =>
      pageTotals
        ? buildLiquidComposition({
            accounts: groups.liquid,
            convertToPreferred,
            authorityNet: pageTotals.net,
            groupedNet: pageTotals.groupedNet,
          })
        : null,
    [convertToPreferred, groups.liquid, pageTotals]
  )

  const showBank = filter !== 'debts' && groups.bank.length > 0
  const showCards = filter !== 'assets' && groups.cards.length > 0
  // Full-width groups keep very different list lengths from leaving a mostly empty column.
  const balancedGroups =
    showBank && showCards && Math.abs(groups.bank.length - groups.cards.length) <= 2
  const investmentCount = groups.investments.length + groups.archivedInvestments.length
  const showInvestmentGroup = filter !== 'debts' && investmentCount > 0
  const investmentsOpen =
    showInvestments ?? (groups.liquid.length === 0 && groups.archivedLiquid.length === 0)
  const archivedOpen = showArchived ?? groups.liquid.length === 0

  const handleDelete = async () => {
    if (!deleteId) return
    setIsDeleting(true)
    try {
      await remove(deleteId)
      toast.success(t('toast.deleted'))
      setDeleteId(null)
      if (deleteId === requestedAccountId) backToAccounts()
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

  const addAccount = (
    <Button className="min-h-11" onClick={() => openAccountDialog()}>
      <Plus aria-hidden="true" />
      {t('addAccount')}
    </Button>
  )

  return (
    <div className="page-content">
      {selectedAccount ? (
        <PageToolbar
          leading={
            <Button variant="ghost" className="min-h-11" onClick={backToAccounts}>
              <ArrowLeft aria-hidden="true" />
              {t('detail.back')}
            </Button>
          }
        />
      ) : (
        <PageToolbar
          leading={
            <h2
              ref={landingRef}
              tabIndex={-1}
              className="focus-visible:ring-ring rounded-sm text-2xl font-semibold tracking-tight outline-none focus-visible:ring-2"
            >
              {t('title')}
            </h2>
          }
          actions={addAccount}
        />
      )}

      <ErrorBanner
        title={t('load.refreshError')}
        message={initialLoadError ? null : fetchError}
        onRetry={retry}
      />

      {missingLink ? (
        <div className="border-border bg-muted/40 rounded-lg border px-4 py-3 text-sm" role="alert">
          {t('link.unknown')}
        </div>
      ) : null}

      {selectedAccount ? (
        <div
          key={selectedAccount.id}
          className="grid min-w-0 gap-4 lg:h-[calc(100dvh-10rem)] lg:min-h-80 lg:grid-cols-[minmax(20rem,2fr)_minmax(0,3fr)]"
        >
          <AccountDetail
            account={selectedAccount}
            archived={Boolean(archivedAccount)}
            panelRef={detailRef}
            onEdit={() => openAccountDialog(selectedAccount.id)}
            onSetPrimary={() => void handleSetPrimary(selectedAccount.id)}
            isSettingPrimary={settingPrimaryId === selectedAccount.id}
            onArchive={() => {
              if (archivedAccount) void handleRestore(archivedAccount.id)
              else setArchiveId(selectedAccount.id)
            }}
            onDelete={() => setDeleteId(selectedAccount.id)}
          />
          <AccountActivity account={selectedAccount.id} currency={selectedAccount.currency} />
        </div>
      ) : (isLoading && !hasAccounts) || waitingForLink ? (
        <AccountsSkeleton label={t('load.loading')} />
      ) : initialLoadError ? (
        <ErrorState title={t('load.error')} description={initialLoadError} onRetry={retry} />
      ) : !hasAccounts ? (
        <NativePanel className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="bg-accent-muted mb-4 flex h-14 w-14 items-center justify-center rounded-xl">
            <Landmark size={28} className="text-accent" />
          </div>
          <h2 className="mb-2 text-lg font-semibold">{t('empty.title')}</h2>
          <p className="text-muted-foreground mb-4 max-w-sm text-sm">{t('empty.description')}</p>
          {addAccount}
        </NativePanel>
      ) : (
        <>
          {pageTotals ? (
            <>
              <MetricStrip role="group" aria-label={t('metrics.scope')}>
                <MetricItem
                  label={t('metrics.net')}
                  value={formatConverted(pageTotals.net)}
                  detail={
                    pageTotals.net.complete
                      ? t('metrics.netDetail', { currency: pageTotals.net.preferredCurrency })
                      : t('currency.unavailable')
                  }
                />
                <MetricItem
                  label={t('metrics.assets')}
                  value={formatConverted(pageTotals.assets)}
                  detail={
                    pageTotals.assets.complete
                      ? t('metrics.assetsDetail', { currency: pageTotals.assets.preferredCurrency })
                      : t('currency.unavailable')
                  }
                />
                <MetricItem
                  label={t('metrics.liabilities')}
                  value={formatConverted(pageTotals.liabilities)}
                  detail={
                    pageTotals.liabilities.complete
                      ? pageTotals.liabilities.preferredCurrency
                      : t('currency.unavailable')
                  }
                />
                <MetricItem
                  label={t('metrics.count')}
                  value={String(pageTotals.accountCount)}
                  detail={t('metrics.active')}
                />
              </MetricStrip>
              {pageTotals.conversionIssue ? (
                <div
                  className="border-warning/30 bg-warning/10 rounded-lg border px-4 py-3 text-sm"
                  role="alert"
                >
                  <p className="text-warning font-semibold">{t('currency.unavailable')}</p>
                  <p className="text-muted-foreground mt-1">
                    {pageTotals.conversionIssue.reason === 'main_currency_unconfigured'
                      ? t('currency.setupRequired')
                      : pageTotals.conversionIssue.reason === 'invalid_currency_data'
                        ? t('currency.invalidData')
                        : t('currency.missingRates', {
                            currencies: pageTotals.conversionIssue.missingCurrencies.join(', '),
                          })}
                  </p>
                </div>
              ) : null}
            </>
          ) : null}

          {accounts.length > 0 ? (
            <section aria-labelledby="accounts-collection-heading" className="min-w-0 space-y-3">
              <h2 id="accounts-collection-heading" className="sr-only">
                {t('list.active')}
              </h2>
              <FilterPills
                ariaLabel={t('filters.label')}
                selected={filter}
                options={ACCOUNT_FILTERS.map((value) => ({ value, label: t(`filters.${value}`) }))}
                onChange={(value) => setFilter(value as AccountFilter)}
                className="border-border bg-surface w-fit flex-wrap gap-0.5 rounded-lg border p-0.5 [&>button]:min-h-11! md:[&>button]:min-h-9!"
              />
              {showBank || showCards ? (
                <div
                  className={cn(
                    'grid min-w-0 items-start gap-3',
                    balancedGroups && 'xl:grid-cols-2'
                  )}
                >
                  {showBank && pageTotals ? (
                    <AccountGroup
                      kind="bank"
                      accounts={groups.bank}
                      total={pageTotals.assets}
                      stacked={!balancedGroups}
                    />
                  ) : null}
                  {showCards && pageTotals ? (
                    <AccountGroup
                      kind="cards"
                      accounts={groups.cards}
                      total={pageTotals.liabilities}
                      stacked={!balancedGroups}
                    />
                  ) : null}
                </div>
              ) : null}
              {!showBank &&
              !showCards &&
              !(showInvestmentGroup && groups.investments.length > 0) ? (
                <NativePanel className="px-4 py-5" role="status">
                  <h3 className="text-sm font-semibold">
                    {t(filter === 'debts' ? 'filters.noDebts' : 'filters.noAssets')}
                  </h3>
                  <p className="text-muted-foreground mt-1 text-sm">{t('filters.tryAnother')}</p>
                </NativePanel>
              ) : null}
            </section>
          ) : (
            <NativePanel className="px-4 py-5">
              <h2 className="text-base font-semibold">{t('noActive.title')}</h2>
              <p className="text-muted-foreground mt-1 text-sm">{t('noActive.description')}</p>
            </NativePanel>
          )}

          {showInvestmentGroup ? (
            <AccountDisclosure
              id="investment-accounts"
              title={t('list.investmentsSeparate')}
              description={t('list.investmentsSeparateDescription', { count: investmentCount })}
              label={investmentsOpen ? t('list.investmentsHide') : t('list.investmentsShow')}
              open={investmentsOpen}
              onToggle={() => setShowInvestments(!investmentsOpen)}
            >
              {groups.investments.length > 0 ? (
                <AccountRows
                  accounts={groups.investments}
                  columns={groups.investments.length >= 4}
                />
              ) : null}
              {groups.archivedInvestments.length > 0 ? (
                <div
                  className={groups.investments.length > 0 ? 'border-border border-t' : undefined}
                >
                  <h3 className="text-muted-foreground px-4 pt-3 text-xs font-medium">
                    {t('list.investmentsArchived')}
                  </h3>
                  <AccountRows
                    accounts={groups.archivedInvestments}
                    archived
                    columns={groups.archivedInvestments.length >= 4}
                  />
                </div>
              ) : null}
            </AccountDisclosure>
          ) : null}
          {groups.archivedLiquid.length > 0 ? (
            <AccountDisclosure
              id="archived-accounts"
              title={t('archived.title')}
              description={`${t('groups.count', { count: groups.archivedLiquid.length })} · ${t('archived.description')}`}
              label={archivedOpen ? t('archived.hide') : t('archived.show')}
              open={archivedOpen}
              onToggle={() => setShowArchived(!archivedOpen)}
            >
              <AccountRows
                accounts={groups.archivedLiquid}
                archived
                columns={groups.archivedLiquid.length >= 4}
              />
            </AccountDisclosure>
          ) : null}
          {composition ? <LiquidCompositionPanel model={composition} t={t} /> : null}
        </>
      )}

      {!selectedAccount ? (
        <nav aria-label={t('related.label')} className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm" className="min-h-11">
            <Link to="/investments">
              {tCommon('nav.investments')}
              <ChevronRight aria-hidden="true" />
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm" className="min-h-11">
            <Link to="/receivables">
              {tCommon('nav.receivables')}
              <ChevronRight aria-hidden="true" />
            </Link>
          </Button>
        </nav>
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

function AccountDisclosure({
  id,
  title,
  description,
  label,
  open,
  onToggle,
  children,
}: {
  id: string
  title: string
  description: string
  label: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <NativePanel className="min-w-0" aria-labelledby={id}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="min-w-0">
          <h2 id={id} className="text-sm font-semibold">
            {title}
          </h2>
          <p className="text-muted-foreground mt-0.5 text-xs">{description}</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={`${id}-rows`}
        >
          {label}
        </Button>
      </div>
      <div id={`${id}-rows`} className="border-border border-t" hidden={!open}>
        {open ? children : null}
      </div>
    </NativePanel>
  )
}

function AccountsSkeleton({ label }: { label: string }) {
  return (
    <div className="space-y-3" role="status">
      <span className="sr-only">{label}</span>
      <div className="metric-strip">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="metric-item space-y-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-6 w-24 max-w-full" />
          </div>
        ))}
      </div>
      <NativePanel as="div" className="divide-border divide-y">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex min-h-14 items-center gap-3 px-4">
            <Skeleton className="size-9 shrink-0" />
            <Skeleton className="h-4 w-28 max-w-full" />
            <Skeleton className="ml-auto h-4 w-16 shrink-0" />
          </div>
        ))}
      </NativePanel>
    </div>
  )
}
