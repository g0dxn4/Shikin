import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertTriangle, ChevronRight, EllipsisVertical, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorBanner } from '@/components/ui/error-banner'
import { ActionDisclosure } from '@/components/ui/action-disclosure'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ShowMorePagination } from '@/components/shared/show-more-pagination'
import { InvestmentDialog } from '@/components/investments/investment-dialog'
import {
  buildCompleteAllocation,
  sortHoldingsByValue,
  summarizeHoldings,
  type AllocationSegment,
  type HoldingsSummary,
} from '@/components/investments/investment-presentation'
import { useFirstLoad } from '@/hooks/use-first-load'
import { useInvestmentStore, type InvestmentWithPrice } from '@/stores/investment-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { fetchAllCurrentPrices, type PriceIdentitySelection } from '@/lib/price-service'
import { publishInvestmentPriceRefresh } from '@/lib/investment-price-publication'
import { isInvestmentPriceStale } from '@/lib/price-scheduler'
import { formatNativeMoney } from '@/lib/money'
import { formatAmountText, formatAmountWithLabel } from '@/components/accounts/amount-label'
import { useAccountPaneHold } from '@/components/accounts/account-pane-hold'
import { getErrorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import type { Account } from '@/types/database'
import { dateTimeFormat, numberFormat, formatLocale } from '@/lib/format-locale'

/** One account's list is usually short; longer ones show this many at a time. */
const HOLDINGS_PAGE_SIZE = 24

function refreshSelection(holding: InvestmentWithPrice): PriceIdentitySelection | null {
  if (
    !holding.priceProvider ||
    holding.priceProvider === 'manual' ||
    !holding.priceInstrumentId ||
    !holding.currentPriceCurrency
  ) {
    return null
  }
  return {
    provider: holding.priceProvider,
    instrumentId: holding.priceInstrumentId,
    exchange: holding.priceExchange ?? '',
    quoteCurrency: holding.currentPriceCurrency,
  }
}

/** Holdings read state shared by the pane and the table footer. */
function useHoldingsRead() {
  const investments = useInvestmentStore((state) => state.investments)
  const isLoading = useInvestmentStore((state) => state.isLoading)
  const loaded = useInvestmentStore((state) => state.loaded)
  const fetchError = useInvestmentStore((state) => state.fetchError)
  const fetchHoldings = useInvestmentStore((state) => state.fetch)
  // Before the first read settles nothing is known, so a cold pane shows its placeholder.
  const firstLoad = useFirstLoad(isLoading || !loaded, investments.length > 0)
  return { investments, isLoading, firstLoad, fetchError, fetchHoldings }
}

/**
 * Add, edit and delete for holdings. Focus returns to the opener after add and edit; after a
 * delete the opener is gone, so it moves to `afterDelete`.
 */
function useHoldingDialogs({
  afterDelete,
  defaultAccountId,
  defaultCurrency,
}: {
  afterDelete: RefObject<HTMLElement | null>
  defaultAccountId?: string
  defaultCurrency?: string
}) {
  const { t } = useTranslation('investments')
  const { t: tCommon } = useTranslation('common')
  const remove = useInvestmentStore((state) => state.remove)
  const getById = useInvestmentStore((state) => state.getById)
  const [editor, setEditor] = useState<{ open: boolean; holding?: InvestmentWithPrice }>({
    open: false,
  })
  const [deleteTarget, setDeleteTarget] = useState<InvestmentWithPrice | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const refocus = useRef(false)
  useAccountPaneHold(editor.open || deleteTarget !== null)

  useEffect(() => {
    if (deleteTarget || !refocus.current) return
    refocus.current = false
    // Runs after the dialog's own focus restoration, which finds its opener removed.
    const timer = window.setTimeout(() => afterDelete.current?.focus())
    return () => window.clearTimeout(timer)
  }, [afterDelete, deleteTarget])

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setIsDeleting(true)
    try {
      await remove(deleteTarget.id)
      toast.success(t('toast.deleted'))
      refocus.current = true
      setDeleteTarget(null)
    } catch (error) {
      toast.error(getErrorMessage(error, t('toast.error')))
    } finally {
      setIsDeleting(false)
    }
  }

  const editing = editor.holding ? (getById(editor.holding.id) ?? editor.holding) : undefined

  return {
    openAdd: () => setEditor({ open: true }),
    openEdit: (holding: InvestmentWithPrice) => setEditor({ open: true, holding }),
    requestDelete: setDeleteTarget,
    dialogs: (
      <>
        <InvestmentDialog
          open={editor.open}
          onOpenChange={(open) => setEditor((current) => ({ ...current, open }))}
          investment={editing}
          defaultAccountId={defaultAccountId}
          defaultCurrency={defaultCurrency}
        />
        <ConfirmDialog
          open={deleteTarget !== null}
          onOpenChange={(open) => {
            if (!open && !isDeleting) setDeleteTarget(null)
          }}
          title={t('deleteInvestment')}
          description={t('deleteConfirm', { symbol: deleteTarget?.symbol ?? '' })}
          confirmLabel={tCommon('actions.delete')}
          cancelLabel={tCommon('actions.cancel')}
          variant="destructive"
          isLoading={isDeleting}
          onConfirm={() => void confirmDelete()}
        />
      </>
    ),
  }
}

/** The selected account's holdings: ownership, totals, allocation and the list. */
export function AccountHoldings({
  account,
  archived,
  onEditAccount,
}: {
  account: Account
  archived: boolean
  onEditAccount: () => void
}) {
  const { t } = useTranslation('investments')
  const { t: tCommon } = useTranslation('common')
  const id = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const mainCurrency = useCurrencyStore((state) => state.mainCurrency)
  const setRefreshFailures = useInvestmentStore((state) => state.setRefreshFailures)
  const { investments, isLoading, firstLoad, fetchError, fetchHoldings } = useHoldingsRead()
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [visibleCount, setVisibleCount] = useState(HOLDINGS_PAGE_SIZE)
  const { openAdd, openEdit, requestDelete, dialogs } = useHoldingDialogs({
    afterDelete: headingRef,
    defaultAccountId: account.id,
    defaultCurrency: account.currency,
  })

  const holdings = useMemo(
    () => sortHoldingsByValue(investments.filter((holding) => holding.account_id === account.id)),
    [account.id, investments]
  )
  const summary = useMemo(() => summarizeHoldings(holdings, mainCurrency), [holdings, mainCurrency])
  const refreshable = useMemo(
    () =>
      holdings.flatMap((holding) => {
        const selection = refreshSelection(holding)
        return selection ? [[holding, selection] as const] : []
      }),
    [holdings]
  )

  // Portfolio accounts always carry the section; any other account only once it holds something.
  if (account.type !== 'investment' && account.type !== 'crypto' && holdings.length === 0) {
    return null
  }

  const retry = () => void fetchHoldings().catch(() => {})
  const loadFailed = Boolean(fetchError) && investments.length === 0
  const canChange = !archived

  const refreshPrices = async () => {
    setIsRefreshing(true)
    const refreshedIds = refreshable.map(([holding]) => holding.id)
    try {
      const result = await fetchAllCurrentPrices(
        refreshable.map(([holding]) => holding),
        new Map(refreshable.map(([holding, selection]) => [holding.id, selection]))
      )
      // Only this account's holdings were asked; other holdings keep their earlier failures.
      const merge = (failures: Record<string, string>) => {
        const next = { ...useInvestmentStore.getState().refreshFailures }
        for (const refreshed of refreshedIds) delete next[refreshed]
        setRefreshFailures({ ...next, ...failures })
      }
      if (await publishInvestmentPriceRefresh(result, merge, fetchHoldings)) {
        toast.success(t('toast.pricesUpdated'))
      } else {
        toast.info(t('toast.noPrices'))
      }
    } catch (error) {
      toast.error(getErrorMessage(error, t('toast.refreshError')))
    } finally {
      setIsRefreshing(false)
    }
  }

  const visible = holdings.slice(0, visibleCount)

  return (
    <section
      aria-labelledby={`${id}-title`}
      aria-busy={isLoading || isRefreshing}
      data-testid="account-holdings"
      className="border-border mt-5 min-w-0 border-t pt-4"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-baseline gap-x-2">
          <h3
            ref={headingRef}
            id={`${id}-title`}
            tabIndex={-1}
            className="text-base font-semibold outline-none"
          >
            {t('holdings.title')}
          </h3>
          {!firstLoad && holdings.length > 0 ? (
            <span className="text-muted-foreground text-sm tabular-nums">
              {t('holdings.count', { count: holdings.length })}
            </span>
          ) : null}
        </div>
        {canChange && !firstLoad && !loadFailed ? (
          <div className="flex flex-wrap items-center gap-1">
            {refreshable.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-11 md:min-h-9"
                disabled={isRefreshing}
                onClick={() => void refreshPrices()}
              >
                <RefreshCw aria-hidden="true" className={cn(isRefreshing && 'animate-spin')} />
                {isRefreshing ? t('summary.refreshing') : t('summary.refresh')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 md:min-h-9"
              onClick={openAdd}
            >
              <Plus aria-hidden="true" />
              {t('addInvestment')}
            </Button>
          </div>
        ) : null}
      </div>

      {firstLoad ? (
        <HoldingsPlaceholder label={t('holdings.loading')} />
      ) : loadFailed ? (
        <ErrorBanner
          className="mt-3"
          title={t('holdings.error')}
          message={fetchError}
          retryLabel={t('holdings.retry')}
          onRetry={retry}
        />
      ) : (
        <>
          <ErrorBanner
            className="mt-3"
            title={t('holdings.error')}
            message={fetchError}
            retryLabel={t('holdings.retry')}
            onRetry={retry}
          />
          <OwnershipNote
            account={account}
            archived={archived}
            hasHoldings={holdings.length > 0}
            onEditAccount={onEditAccount}
          />
          {holdings.length === 0 ? (
            <p className="text-muted-foreground mt-2 text-sm">{t('holdings.empty')}</p>
          ) : (
            <>
              <SummaryFacts summary={summary} />
              <Allocation summary={summary} />
              <HoldingRows
                holdings={visible}
                mainCurrency={mainCurrency}
                onEdit={openEdit}
                onDelete={requestDelete}
              />
              <ShowMorePagination
                shown={visible.length}
                total={holdings.length}
                summaryLabel={tCommon('pagination.summary', {
                  shown: visible.length,
                  total: holdings.length,
                })}
                showMoreLabel={tCommon('pagination.showMore', {
                  count: Math.min(HOLDINGS_PAGE_SIZE, holdings.length - visible.length),
                })}
                onShowMore={() => setVisibleCount((count) => count + HOLDINGS_PAGE_SIZE)}
                className="border-border border-t pt-3"
              />
            </>
          )}
        </>
      )}
      {dialogs}
    </section>
  )
}

function HoldingsPlaceholder({ label }: { label: string }) {
  return (
    <div role="status" className="mt-3">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-4 w-28" />
      <Skeleton className="mt-2 h-8 w-44 max-w-full" />
      {Array.from({ length: 3 }).map((_, index) => (
        <div key={index} className="border-border mt-3 flex justify-between gap-4 border-t pt-3">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-3 w-40 max-w-full" />
          </div>
          <Skeleton className="h-4 w-20 shrink-0" />
        </div>
      ))}
    </div>
  )
}

function OwnershipNote({
  account,
  archived,
  hasHoldings,
  onEditAccount,
}: {
  account: Account
  archived: boolean
  hasHoldings: boolean
  onEditAccount: () => void
}) {
  const { t } = useTranslation('investments')
  if (archived) {
    return <p className="text-muted-foreground mt-2 text-sm">{t('ownership.archived')}</p>
  }
  if (account.valuation_mode === 'unresolved' && hasHoldings) {
    return (
      <div className="native-callout mt-3 flex-wrap" data-tone="warning" role="status">
        <AlertTriangle aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-56">{t('ownership.unresolved')}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11 md:min-h-9"
          onClick={onEditAccount}
        >
          {t('ownership.editAccount')}
        </Button>
      </div>
    )
  }
  if (account.valuation_mode === 'cash_plus_holdings') {
    return <p className="text-muted-foreground mt-2 text-sm">{t('ownership.cashPlusHoldings')}</p>
  }
  if (account.valuation_mode === 'portfolio_snapshot') {
    return <p className="text-muted-foreground mt-2 text-sm">{t('ownership.portfolioSnapshot')}</p>
  }
  return null
}

function SummaryFacts({ summary }: { summary: HoldingsSummary }) {
  const { t, i18n } = useTranslation('investments')
  const locale = formatLocale(i18n)
  const main = summary.mainCurrency
  const money = (amount: number) => formatNativeMoney(amount, main, locale, 'separate')
  const gain = summary.totalGainLoss
  const total =
    summary.totalMarketValue !== null && main
      ? formatAmountWithLabel(summary.totalMarketValue, main, locale)
      : null
  // The converted total alone is enough when every holding is already in the main currency.
  const showNative =
    !summary.totalsComplete ||
    summary.byCurrency.some((entry) => entry.currency !== summary.mainCurrency)

  return (
    <div className="mt-3 min-w-0">
      <p className="text-muted-foreground text-sm">{t('summary.marketValue')}</p>
      {total ? (
        <p className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span
            data-holdings-total=""
            className="font-figure text-2xl tracking-[-0.02em] whitespace-nowrap tabular-nums"
          >
            {total.amount}
          </span>
          <span className="text-muted-foreground text-sm whitespace-nowrap">{total.label}</span>
        </p>
      ) : (
        <>
          <p className="font-figure mt-0.5 text-2xl" aria-hidden="true">
            —
          </p>
          <p className="text-muted-foreground text-sm">
            {main
              ? t('currencyWarning.totalsUnavailable', { currency: main })
              : t('currencyWarning.setupRequired')}
          </p>
        </>
      )}

      {showNative && summary.byCurrency.length > 0 ? (
        <div className="mt-3 min-w-0">
          <p className="text-muted-foreground text-sm">{t('summary.byCurrency')}</p>
          <ul className="mt-0.5 min-w-0" data-testid="holdings-by-currency">
            {summary.byCurrency.map((entry) => {
              const native =
                entry.marketValue === null
                  ? { amount: '—', label: entry.currency }
                  : formatAmountWithLabel(entry.marketValue, entry.currency, locale)
              return (
                <li
                  key={entry.currency}
                  className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 font-medium tabular-nums"
                >
                  <span className="whitespace-nowrap">{native.amount}</span>
                  <span className="text-muted-foreground text-sm font-normal whitespace-nowrap">
                    {native.label}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      <dl className="mt-3 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-x-4 gap-y-3">
        <div className="min-w-0">
          <dt className="text-muted-foreground text-sm">{t('summary.gainLoss')}</dt>
          <dd
            data-holdings-gain=""
            className={cn(
              'mt-0.5 font-medium tabular-nums',
              gain !== null && gain > 0 && 'text-income'
            )}
          >
            {gain === null || !main ? (
              '—'
            ) : (
              <>
                <span className="whitespace-nowrap">
                  {gain > 0 ? '+' : ''}
                  {money(gain)}
                </span>
                {summary.totalGainLossPercent !== null ? (
                  <span className="ms-1.5 text-sm font-normal whitespace-nowrap">
                    ({formatPercentChange(summary.totalGainLossPercent, locale)})
                  </span>
                ) : null}
              </>
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground text-sm">{t('summary.costBasis')}</dt>
          <dd className="mt-0.5 font-medium whitespace-nowrap tabular-nums">
            {summary.totalCostBasis === null || !main ? '—' : money(summary.totalCostBasis)}
          </dd>
        </div>
      </dl>
    </div>
  )
}

function Allocation({ summary }: { summary: HoldingsSummary }) {
  const { t, i18n } = useTranslation('investments')
  const locale = formatLocale(i18n)
  const tableId = useId()
  const allocation = useMemo(
    () =>
      buildCompleteAllocation({
        byType: summary.byType,
        currency: summary.mainCurrency,
        totalsComplete: summary.totalsComplete,
        totalMarketValue: summary.totalMarketValue,
      }),
    [summary]
  )
  if (!allocation || allocation.segments.length < 2) return null
  const money = (amount: number) =>
    formatNativeMoney(amount, allocation.currency, locale, 'separate')

  return (
    <div className="mt-4 flex min-w-0 items-center gap-4" data-testid="allocation-panel">
      <div
        role="img"
        aria-label={`${t('chart.allocation')} · ${allocation.currency}`}
        aria-describedby={tableId}
        className="size-16 shrink-0"
      >
        <AllocationRing segments={allocation.segments} />
      </div>
      <ul className="grid min-w-0 flex-1 gap-1 text-sm" aria-hidden="true">
        {allocation.segments.map((segment) => (
          <li key={segment.type} className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span
              className="size-2 shrink-0 rounded-sm"
              style={{ backgroundColor: segment.color }}
            />
            <span className="min-w-0">{t(`types.${segment.type}` as 'types.stock')}</span>
            <span className="ms-auto font-medium whitespace-nowrap tabular-nums">
              {money(segment.amountCentavos)}
            </span>
          </li>
        ))}
      </ul>
      <table id={tableId} className="sr-only">
        <caption>
          {t('chart.allocation')} {allocation.currency}
        </caption>
        <tbody>
          {allocation.segments.map((segment) => (
            <tr key={segment.type}>
              <th scope="row">{t(`types.${segment.type}` as 'types.stock')}</th>
              <td>{formatAmountText(segment.amountCentavos, allocation.currency, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AllocationRing({ segments }: { segments: readonly AllocationSegment[] }) {
  const radius = 15.5
  const circumference = 2 * Math.PI * radius
  // Each arc starts where the segments before it end.
  const starts = segments.map((_, index) =>
    segments.slice(0, index).reduce((sum, segment) => sum + segment.fraction * circumference, 0)
  )
  return (
    <svg viewBox="0 0 36 36" className="h-full w-full -rotate-90" aria-hidden="true">
      <circle cx="18" cy="18" r={radius} fill="none" stroke="var(--color-border)" strokeWidth="4" />
      {segments.map((segment, index) => {
        const length = segment.fraction * circumference
        return (
          <circle
            key={segment.type}
            cx="18"
            cy="18"
            r={radius}
            fill="none"
            stroke={segment.color}
            strokeWidth="4"
            strokeDasharray={`${length} ${circumference - length}`}
            strokeDashoffset={-starts[index]}
          />
        )
      })}
    </svg>
  )
}

function HoldingRows({
  holdings,
  mainCurrency,
  onEdit,
  onDelete,
}: {
  holdings: readonly InvestmentWithPrice[]
  mainCurrency: string | null
  onEdit: (holding: InvestmentWithPrice) => void
  onDelete: (holding: InvestmentWithPrice) => void
}) {
  const refreshFailures = useInvestmentStore((state) => state.refreshFailures)
  return (
    <ul role="list" className="@container mt-4 min-w-0">
      {holdings.map((holding) => (
        <HoldingRow
          key={holding.id}
          holding={holding}
          mainCurrency={mainCurrency}
          refreshFailure={refreshFailures[holding.id]}
          onEdit={() => onEdit(holding)}
          onDelete={() => onDelete(holding)}
        />
      ))}
    </ul>
  )
}

function HoldingRow({
  holding,
  mainCurrency,
  refreshFailure,
  onEdit,
  onDelete,
}: {
  holding: InvestmentWithPrice
  mainCurrency: string | null
  refreshFailure: string | undefined
  onEdit: () => void
  onDelete: () => void
}) {
  const { t, i18n } = useTranslation('investments')
  const locale = formatLocale(i18n)
  const id = useId()
  const valueCurrency = holding.currentPriceCurrency
  const hasCurrentConversion = mainCurrency === holding.valuationTargetCurrency
  // Prefer the gain in the value's own currency; unlike currencies are compared in the main one.
  const nativeGain =
    holding.marketValue !== null &&
    holding.costBasis !== null &&
    valueCurrency !== null &&
    holding.currency.toUpperCase() === valueCurrency
      ? {
          amount: holding.marketValue - holding.costBasis,
          currency: valueCurrency,
          percent:
            holding.costBasis === 0
              ? null
              : ((holding.marketValue - holding.costBasis) / Math.abs(holding.costBasis)) * 100,
        }
      : null
  const rowGain =
    nativeGain ??
    (holding.gainLoss !== null && mainCurrency && hasCurrentConversion
      ? { amount: holding.gainLoss, currency: mainCurrency, percent: holding.gainLossPercent }
      : null)
  const gainInMain = rowGain !== null && rowGain.currency !== valueCurrency
  const hasPrice = holding.currentPriceDecimal !== null && valueCurrency !== null
  const status: string | null = !hasPrice
    ? t('holdings.noPrice')
    : refreshFailure
      ? t('holdings.refreshFailed')
      : isInvestmentPriceStale(
            holding.lastPriceDate,
            holding.type === 'crypto' ? 'crypto' : 'stock'
          )
        ? t('holdings.stale')
        : mainCurrency && (!hasCurrentConversion || holding.convertedMarketValue === null)
          ? t('holdings.unconverted', { currency: mainCurrency })
          : null
  const statusDetail = refreshFailure ?? (holding.valuationReasons.join(', ') || undefined)
  const quoteDate =
    holding.lastPriceDate && /^\d{4}-\d{2}-\d{2}$/.test(holding.lastPriceDate)
      ? dateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
          new Date(`${holding.lastPriceDate}T00:00:00Z`)
        )
      : null
  const value =
    holding.marketValue !== null && valueCurrency
      ? formatAmountWithLabel(holding.marketValue, valueCurrency, locale)
      : null
  const gain = rowGain ? formatAmountWithLabel(rowGain.amount, rowGain.currency, locale) : null
  const gainInMainReason =
    gainInMain && mainCurrency
      ? t('holdings.gainInMain', {
          currency: mainCurrency,
          cost: holding.currency,
          price: valueCurrency ?? '—',
        })
      : undefined

  return (
    <li
      data-testid="holding-row"
      aria-labelledby={`${id}-symbol`}
      className="border-border grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 border-t py-3 @sm:grid-cols-[minmax(0,1fr)_auto_auto]"
    >
      <div className="min-w-0">
        <p className="flex min-w-0 items-baseline gap-x-2">
          <span id={`${id}-symbol`} className="shrink-0 font-medium">
            {holding.symbol}
          </span>
          <span className="text-muted-foreground min-w-0 truncate text-sm" title={holding.name}>
            {holding.name}
          </span>
        </p>
        <p className="text-muted-foreground text-xs wrap-anywhere tabular-nums">
          {t('holdings.quote', {
            quantity: holding.quantityDecimal,
            price: hasPrice ? `${valueCurrency} ${holding.currentPriceDecimal}` : '—',
          })}
          {quoteDate && holding.lastPriceDate ? (
            <>
              {' · '}
              <time dateTime={holding.lastPriceDate}>{quoteDate}</time>
            </>
          ) : null}
        </p>
        {status ? (
          <p
            className="text-warning mt-0.5 flex min-w-0 items-start gap-1 text-xs font-medium"
            title={statusDetail}
          >
            <AlertTriangle size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span className="min-w-0">{status}</span>
          </p>
        ) : null}
      </div>

      <div className="col-start-1 row-start-2 min-w-0 tabular-nums @sm:col-start-2 @sm:row-start-1 @sm:max-w-44 @sm:text-right">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 @sm:justify-end">
          <span data-holding-value="" className="font-semibold whitespace-nowrap">
            {value?.amount ?? '—'}
          </span>
          {value ? (
            <span className="text-muted-foreground text-xs whitespace-nowrap">{value.label}</span>
          ) : null}
        </p>
        {rowGain && gain ? (
          <p
            data-holding-gain=""
            data-gain-currency={rowGain.currency}
            title={gainInMainReason}
            className={cn('text-sm', rowGain.amount > 0 && 'text-income')}
          >
            <span className="whitespace-nowrap">
              {rowGain.amount > 0 ? '+' : ''}
              {gain.amount}
              {gain.named || gainInMain ? ` ${gain.label}` : null}
            </span>
            {rowGain.percent !== null ? (
              <>
                {' '}
                <span className="text-xs whitespace-nowrap">
                  ({formatPercentChange(rowGain.percent, locale)})
                </span>
              </>
            ) : null}
            {gainInMainReason ? <span className="sr-only">{` (${gainInMainReason})`}</span> : null}
          </p>
        ) : null}
      </div>

      <ActionDisclosure
        label={t('holdings.more')}
        ariaLabel={`${t('holdings.more')} — ${holding.symbol}`}
        trigger={<EllipsisVertical aria-hidden="true" />}
        actions={[
          { label: t('holdings.edit'), onSelect: onEdit },
          { label: t('holdings.delete'), onSelect: onDelete, destructive: true },
        ]}
        className="col-start-2 row-start-1 -my-1 @sm:col-start-3"
        triggerClassName="min-h-11 min-w-11 border-transparent px-2 shadow-none md:min-h-9 md:min-w-9"
      />
    </li>
  )
}

/** A signed change as a locale percentage, e.g. "+5.09%" (Spanish writes it the same way). */
function formatPercentChange(percent: number, locale: string) {
  return numberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: 'exceptZero',
  }).format(percent / 100)
}

/** Table-footer entry to holdings that belong to no listed account; hidden when there are none. */
export function UnlinkedHoldingsButton({
  accountIds,
}: {
  /** Every known account, active and archived. */
  accountIds: ReadonlySet<string>
}) {
  const { t } = useTranslation('investments')
  const { investments, firstLoad } = useHoldingsRead()
  const mainCurrency = useCurrencyStore((state) => state.mainCurrency)
  const [open, setOpen] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const unlinked = useMemo(
    () =>
      sortHoldingsByValue(
        investments.filter(
          (holding) => holding.account_id === null || !accountIds.has(holding.account_id)
        )
      ),
    [accountIds, investments]
  )
  const { openEdit, requestDelete, dialogs } = useHoldingDialogs({ afterDelete: titleRef })

  if (firstLoad || (unlinked.length === 0 && !open)) return null

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="min-h-11 md:min-h-9"
        onClick={() => setOpen(true)}
      >
        {t('unlinked.button')}
        <span className="tabular-nums">({unlinked.length})</span>
        <ChevronRight aria-hidden="true" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
              {t('unlinked.title')}
            </DialogTitle>
            <DialogDescription>{t('unlinked.description')}</DialogDescription>
          </DialogHeader>
          {unlinked.length > 0 ? (
            <HoldingRows
              holdings={unlinked}
              mainCurrency={mainCurrency}
              onEdit={openEdit}
              onDelete={requestDelete}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {dialogs}
    </>
  )
}
