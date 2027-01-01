import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Target, Plus, ArrowRight } from 'lucide-react'
import dayjs from 'dayjs'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorBanner } from '@/components/ui/error-banner'
import { ErrorState } from '@/components/ui/error-state'
import { NativePanel } from '@/components/ui/native-layout'
import { useFirstLoad } from '@/hooks/use-first-load'
import { useCivilDay } from '@/hooks/use-civil-day'
import { useHeldValue } from '@/hooks/use-held-value'
import { useUIStore } from '@/stores/ui-store'
import { useAccountStore } from '@/stores/account-store'
import { useInvestmentStore } from '@/stores/investment-store'
import { useTransactionStore } from '@/stores/transaction-store'
import { useGoalStore } from '@/stores/goal-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { useNetWorthStore } from '@/stores/net-worth-store'
import type { TransactionWithDetails } from '@/stores/transaction-store'
import { formatMoney } from '@/lib/money'
import { AssistiveCurrencyCode } from '@/components/transactions/assistive-currency-code'
import { getErrorMessage } from '@/lib/errors'
import { buildDashboardAnalytics, type ConversionState } from '@/lib/dashboard-analytics'
import { currencyAuthorityKey } from '@/stores/currency-authority'
import { OverviewBalanceSheet } from '@/components/dashboard/overview-balance-sheet'
import { useDashboardSplits } from '@/components/dashboard/use-dashboard-splits'
import { usePageReady } from '@/hooks/use-page-ready'
import { useUpcomingSchedule } from '@/hooks/use-upcoming-schedule'
import { useRevealTogether } from '@/hooks/use-reveal-together'
import { SpendingAnalytics } from '@/components/dashboard/spending-analytics'
import { OverviewNetWorth } from '@/components/dashboard/overview-net-worth'
import type { NetWorthPeriod } from '@/components/dashboard/overview-account-comparison-helpers'
import type { OverviewCashFlow } from '@/components/dashboard/overview-kpi'
import { OverviewCategories } from '@/components/dashboard/overview-categories'
import { OverviewUpcoming } from '@/components/dashboard/overview-upcoming'
import { upcomingPreviewEnd } from '@/components/dashboard/upcoming-preview'
import { SummarySupportGrid } from '@/components/dashboard/summary-support'
import { GoalIcon } from '@/components/goals/goal-icon'
import { formatLocale } from '@/lib/format-locale'
import { formatCivilMonthDay } from '@/components/reports/civil-date'
import { storedTransactionDate } from '@/lib/transaction-dates'

function describeIncompleteNetWorth(reasons: Array<string | false | undefined>, fallback: string) {
  const parts = reasons.filter((reason): reason is string => Boolean(reason))
  return parts.length > 0 ? parts.join(' ') : fallback
}

function describeIncompleteConversion(
  conversion: ConversionState,
  labels: {
    mainRequired: string
    invalidData: string
    invalidAllocations: string
    ambiguousRepayments: string
    missingRates: (currencies: string) => string
    unavailable: string
  }
): string {
  if (conversion.kind !== 'incomplete') return ''
  if (conversion.reason === 'main_currency_unconfigured') return labels.mainRequired
  if (conversion.reason === 'invalid_currency_data') return labels.invalidData
  if (conversion.reason === 'invalid_category_allocations') return labels.invalidAllocations
  if (conversion.reason === 'ambiguous_repayment') return labels.ambiguousRepayments
  if (conversion.missingCurrencies.length > 0) {
    return labels.missingRates(conversion.missingCurrencies.join(', '))
  }
  return labels.unavailable
}

export function Dashboard() {
  const { t, i18n } = useTranslation('dashboard')
  const { t: tTx } = useTranslation('transactions')
  const { t: tAnalytics } = useTranslation('analytics')
  const { openTransactionDialog } = useUIStore()
  const {
    accounts,
    isLoading: accountsLoading,
    fetchError: accountsFetchError,
    fetch: fetchAccounts,
  } = useAccountStore()
  const { investments } = useInvestmentStore()
  const {
    transactions,
    isLoading: txLoading,
    fetchError: transactionsFetchError,
    fetch: fetchTransactions,
  } = useTransactionStore()
  const { goals, fetchError: goalsFetchError, fetch: fetchGoals } = useGoalStore()
  const {
    error: currencyError,
    isLoading: currencyLoading,
    mainCurrency,
    manualRates,
    loadRates,
  } = useCurrencyStore()
  const {
    history,
    historyComplete,
    historyAuthorityKey,
    historyCurrency,
    historyRequestedPeriod,
    historyLoading,
    historyError,
    historyMissingCurrencies,
    isLoading: netWorthLoading,
    netWorth,
    totalsComplete: netWorthComplete,
    preferredCurrency: netWorthCurrency,
    currentAuthorityKey: netWorthValuationAuthorityKey,
    missingCurrencies: netWorthMissingCurrencies,
    incompleteHoldingIds: netWorthIncompleteHoldingIds,
    unresolvedAccountIds: netWorthUnresolvedAccountIds,
    totalAssets,
    totalLiabilities,
    totalInvestments,
    assetBreakdown,
    liabilityBreakdown,
    loadHistory,
    calculateCurrent,
  } = useNetWorthStore()
  const [historyPeriod, setHistoryPeriod] = useState<NetWorthPeriod>('6m')
  const [netWorthCalculation, setNetWorthCalculation] = useState<{
    authorityKey: string | null
    accounts: typeof accounts | null
    investments: typeof investments | null
    error: string | null
  }>({ authorityKey: null, accounts: null, investments: null, error: null })
  // The page's "now" is its calendar day: it moves at midnight instead of staying on the day of mount.
  const civilDay = useCivilDay()
  const now = useMemo(() => dayjs(civilDay), [civilDay])
  const locale = formatLocale(i18n)
  const valuationDate = now.toDate().toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
  const monthLabel = now.toDate().toLocaleDateString(locale, { month: 'long', year: 'numeric' })
  const authorityKey = useMemo(
    () => currencyAuthorityKey({ mainCurrency, manualRates }),
    [mainCurrency, manualRates]
  )
  const splitDateRange = useMemo(
    () => ({
      start: now.subtract(11, 'month').startOf('month').format('YYYY-MM-DD'),
      end: now.format('YYYY-MM-DD'),
    }),
    [now]
  )
  // The pace looks back up to 24 prior months, so card payment evidence reaches that far.
  const repaymentDateRange = useMemo(
    () => ({
      start: now.subtract(24, 'month').startOf('month').format('YYYY-MM-DD'),
      end: now.format('YYYY-MM-DD'),
    }),
    [now]
  )
  const {
    splits: dashboardSplits,
    linkedPaymentIds,
    ambiguousPaymentIds,
    isLoading: splitsLoading,
    refreshing: splitsRefreshing,
    error: splitsFetchError,
    linkedPaymentsError,
    retry: retrySplits,
  } = useDashboardSplits(splitDateRange, repaymentDateRange)
  // Card payments linked to a statement are own-account transfers: until they are known, no
  // income, spending, pace or category figure can be trusted. The first read is part of the
  // page skeleton; a failed read is a source error.
  const cashFlowSourceError = transactionsFetchError ?? linkedPaymentsError
  const linkedPaymentsPending = linkedPaymentIds === null && !linkedPaymentsError

  useEffect(() => {
    void fetchAccounts().catch(() => {})
    void fetchTransactions().catch(() => {})
    void loadRates().catch(() => {})
  }, [fetchAccounts, fetchTransactions, loadRates])

  useEffect(() => {
    void fetchGoals().catch(() => {})
  }, [authorityKey, fetchGoals])

  useEffect(() => {
    let active = true
    void calculateCurrent()
      .then(() => {
        if (active) {
          setNetWorthCalculation({ authorityKey, accounts, investments, error: null })
        }
      })
      .catch((error) => {
        if (active) {
          setNetWorthCalculation({
            authorityKey,
            accounts,
            investments,
            error: getErrorMessage(error),
          })
        }
      })
    return () => {
      active = false
    }
  }, [accounts, authorityKey, calculateCurrent, investments])

  useEffect(() => {
    void loadHistory(historyPeriod).catch(() => {})
  }, [authorityKey, historyPeriod, loadHistory])

  // Coming up starts in the same pass as the reads above, so the page reveals with it.
  const today = now.format('YYYY-MM-DD')
  const upcoming = useUpcomingSchedule(today, upcomingPreviewEnd(today))

  const analytics = useMemo(
    () =>
      buildDashboardAnalytics({
        transactions,
        splits: dashboardSplits,
        preferredCurrency: mainCurrency,
        rates: manualRates,
        now,
        linkedPaymentIds: linkedPaymentIds ?? undefined,
        ambiguousPaymentIds,
      }),
    [
      transactions,
      dashboardSplits,
      mainCurrency,
      manualRates,
      now,
      linkedPaymentIds,
      ambiguousPaymentIds,
    ]
  )

  const currentMonth = analytics.trend.months.find((m) => m.isCurrent)
  const monthlyIncome = currentMonth?.income ?? 0
  const monthlyExpenses = currentMonth?.expenses ?? 0
  const cashFlowDisplayable =
    !cashFlowSourceError && analytics.cashFlowConversion.kind === 'complete'
  const cashFlowDisplayCurrency = analytics.cashFlowConversion.currency
  const conversionLabels = {
    mainRequired: t('currency.mainRequired'),
    invalidData: t('currency.invalidEvidence'),
    invalidAllocations: t('analytics.invalidCategoryAllocations'),
    ambiguousRepayments: t('currency.ambiguousRepayments'),
    missingRates: (currencies: string) => t('currency.missingDatedRates', { currencies }),
    unavailable: t('currency.derivedUnavailable'),
  }
  const cashFlowUnavailableLabel = cashFlowDisplayable
    ? undefined
    : cashFlowSourceError
      ? t('currency.sourceUnavailable')
      : describeIncompleteConversion(analytics.cashFlowConversion, conversionLabels)
  const trendComplete =
    analytics.trend.conversion.kind === 'complete' &&
    analytics.trend.conversion.currency === cashFlowDisplayCurrency
  const cashFlow: OverviewCashFlow = {
    current: cashFlowDisplayable
      ? { currency: cashFlowDisplayCurrency, income: monthlyIncome, expenses: monthlyExpenses }
      : null,
    unavailableReason:
      cashFlowUnavailableLabel ??
      (trendComplete
        ? undefined
        : describeIncompleteConversion(analytics.trend.conversion, conversionLabels)),
    months: analytics.trend.months,
    monthsComplete: cashFlowDisplayable && trendComplete,
    today,
  }
  const monthStart = now.startOf('month').format('YYYY-MM-DD')
  const monthEnd = now.format('YYYY-MM-DD')
  const categoryTotal = analytics.categories.currentMonthBreakdown.reduce(
    (sum, item) => sum + item.amount,
    0
  )
  // Outflows covers this month only: a gap in an older month never hides it.
  const categoryUnavailableMessage = splitsFetchError
    ? t('analytics.categoriesUnavailable')
    : cashFlowSourceError
      ? t('currency.sourceUnavailable')
      : describeIncompleteConversion(analytics.categories.currentMonthConversion, conversionLabels)
  const recentTransactions = useMemo(() => transactions.slice(0, 8), [transactions])
  const dashboardErrors = [
    accountsFetchError ? t('errors.accounts', { message: accountsFetchError }) : null,
    transactionsFetchError && recentTransactions.length > 0
      ? t('errors.transactions', { message: transactionsFetchError })
      : null,
    goalsFetchError ? t('errors.goals', { message: goalsFetchError }) : null,
    splitsFetchError ? t('errors.splits', { message: splitsFetchError }) : null,
    linkedPaymentsError ? t('errors.cardPaymentLinks', { message: linkedPaymentsError }) : null,
    currencyError ? t('errors.rates', { message: currencyError }) : null,
  ]

  const hasTransactionsLoadError = !!transactionsFetchError && recentTransactions.length === 0
  // The main currency is part of the first read: without it every figure would briefly claim the
  // ledger has no main currency configured.
  const isLoading = accountsLoading || txLoading || linkedPaymentsPending || currencyLoading
  // The placeholder covers only the first load; later re-reads keep the page on screen, marked busy.
  // Every figure depends on the card payment links, which this page reads itself: Home has data at
  // hand when it opens with them (a return visit) and the stores hold an earlier read, even if a
  // re-read is already in flight because something changed elsewhere.
  const [dataAtHand] = useState(
    () =>
      linkedPaymentIds !== null &&
      (!accountsLoading || accounts.length > 0) &&
      (!txLoading || transactions.length > 0) &&
      (!currencyLoading || mainCurrency !== null)
  )
  const firstLoad = useFirstLoad(isLoading, dataAtHand)
  // Figures held from an earlier read (a return visit, or a change made elsewhere) stay marked busy
  // until the fresh transactions, rates, splits and card payment links land.
  const cashFlowRefreshing = txLoading || currencyLoading || splitsRefreshing
  const netWorthCalculationCurrent =
    netWorthCalculation.authorityKey === authorityKey &&
    netWorthCalculation.accounts === accounts &&
    netWorthCalculation.investments === investments
  const currentNetWorthPending =
    mainCurrency !== null && (!netWorthCalculationCurrent || netWorthLoading)
  const netWorthValued =
    mainCurrency !== null &&
    netWorthCurrency === mainCurrency &&
    netWorthComplete &&
    netWorth !== null
  // A return visit shows the last complete valuation under the same currency authority, marked as
  // updating, until its own first valuation settles. Later recalculations withhold the figure.
  const valuedThisVisit = netWorthCalculation.accounts !== null
  const currentNetWorthComplete =
    netWorthValued &&
    (currentNetWorthPending
      ? !valuedThisVisit && netWorthValuationAuthorityKey === authorityKey
      : !netWorthCalculation.error)
  const currentNetWorthUnavailableMessage = !mainCurrency
    ? t('currency.mainRequired')
    : ((netWorthCalculationCurrent ? netWorthCalculation.error : null) ??
      (!netWorthComplete
        ? describeIncompleteNetWorth(
            [
              netWorthMissingCurrencies.length > 0 &&
                t('currency.missingRates', {
                  currencies: netWorthMissingCurrencies.join(', '),
                }),
              netWorthIncompleteHoldingIds.length > 0 &&
                tAnalytics('netWorth.incompleteHoldings', {
                  count: netWorthIncompleteHoldingIds.length,
                }),
              netWorthUnresolvedAccountIds.length > 0 &&
                tAnalytics('netWorth.unresolvedOwnership', {
                  count: netWorthUnresolvedAccountIds.length,
                }),
            ],
            tAnalytics('netWorth.unavailable')
          )
        : currentNetWorthPending
          ? t('currency.recalculating')
          : undefined))
  const historyDisplayable =
    historyComplete &&
    mainCurrency !== null &&
    historyAuthorityKey === authorityKey &&
    historyCurrency === mainCurrency &&
    historyRequestedPeriod === historyPeriod
  // The selected range changes before loadHistory settles. The previous range's series stays,
  // marked as updating, only while it is in the same currency and authority.
  const historyPending =
    mainCurrency !== null && (historyLoading || historyRequestedPeriod !== historyPeriod)
  const heldHistory = useHeldValue(
    history,
    historyDisplayable && !historyPending,
    `${authorityKey}|${mainCurrency}`
  )
  const historyRefreshing = historyPending && heldHistory !== undefined
  const displayableHistory = historyDisplayable && !historyPending ? history : (heldHistory ?? [])
  const lastHistoryDate = displayableHistory[displayableHistory.length - 1]?.date ?? null

  // After a first load, Home waits briefly for its slower sections so the screen arrives composed;
  // the placeholder keeps every section's final frame meanwhile.
  const revealed = useRevealTogether(
    firstLoad,
    currentNetWorthPending || historyPending || splitsLoading || upcoming.loading
  )
  usePageReady(revealed)

  if (!revealed) {
    return <DashboardSkeleton />
  }

  return (
    <div className="page-content" aria-busy={isLoading || undefined}>
      <ErrorBanner
        title={t('errors.title')}
        messages={dashboardErrors}
        onRetry={() => {
          retrySplits()
          void Promise.allSettled([fetchAccounts(), fetchTransactions(), fetchGoals(), loadRates()])
        }}
      />

      <OverviewNetWorth
        currentComplete={currentNetWorthComplete}
        currentAmount={currentNetWorthComplete ? netWorth : null}
        currentCurrency={netWorthCurrency}
        currentPending={currentNetWorthPending}
        unavailableMessage={currentNetWorthUnavailableMessage}
        cashFlow={cashFlow}
        cashFlowRefreshing={cashFlowRefreshing}
        monthlySummaryLabel={t('summarySupport.outflows.period', { month: monthLabel })}
        currentAsOfLabel={t('overview.currentValuationAsOf', { date: valuationDate })}
        historyAsOfLabel={t('overview.historyValuationThrough', {
          date: dayjs(lastHistoryDate ?? now)
            .toDate()
            .toLocaleDateString(locale, {
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            }),
        })}
        history={displayableHistory}
        historyComplete={historyDisplayable || historyRefreshing}
        historyPending={historyPending && !historyRefreshing}
        historyRefreshing={historyRefreshing}
        historyUnavailableMessage={
          !mainCurrency
            ? t('currency.mainRequired')
            : historyLoading
              ? t('currency.recalculating')
              : historyError
                ? historyError
                : historyMissingCurrencies.length > 0
                  ? t('currency.missingDatedRates', {
                      currencies: historyMissingCurrencies.join(', '),
                    })
                  : t('currency.historyUnavailable')
        }
        period={historyPeriod}
        onPeriodChange={setHistoryPeriod}
        historyCurrency={historyRefreshing ? mainCurrency : historyCurrency}
        emptyHistoryMessage={
          displayableHistory.length === 1
            ? tAnalytics('netWorth.firstSnapshot')
            : tAnalytics('netWorth.noHistory')
        }
        accounts={accounts}
        preferredCurrency={mainCurrency}
        totalAssets={totalAssets ?? null}
        totalLiabilities={totalLiabilities ?? null}
        totalInvestments={totalInvestments ?? null}
        accountAssets={assetBreakdown}
        accountLiabilities={liabilityBreakdown}
        summarySupport={(composition) => (
          <SummarySupportGrid>
            <OverviewCategories
              items={analytics.categories.currentMonthBreakdown}
              total={categoryTotal}
              displayCurrency={analytics.categories.conversion.currency}
              monthLabel={t('summarySupport.outflows.period', { month: monthLabel })}
              dateFrom={monthStart}
              dateTo={monthEnd}
              loading={splitsLoading}
              refreshing={cashFlowRefreshing}
              unavailable={Boolean(categoryUnavailableMessage)}
              unavailableMessage={categoryUnavailableMessage}
            />
            <OverviewBalanceSheet
              composition={composition}
              date={valuationDate}
              pending={currentNetWorthPending}
              unavailableMessage={currentNetWorthUnavailableMessage}
            />
            <OverviewUpcoming today={today} schedule={upcoming} />
          </SummarySupportGrid>
        )}
      />

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)] xl:items-stretch">
        <NativePanel className="flex min-h-0 flex-col p-4 sm:p-5">
          <SpendingAnalytics
            analytics={analytics}
            isLoading={splitsLoading}
            refreshing={cashFlowRefreshing}
            dataError={cashFlowSourceError}
            categoriesError={splitsFetchError}
          />
        </NativePanel>

        <NativePanel className="flex min-h-0 flex-col p-5">
          <div className="mb-4 flex shrink-0 items-center justify-between gap-3">
            <h2 className="text-base font-semibold">{t('recentActivity')}</h2>
            <Link
              to="/transactions"
              className="text-muted-foreground hover:text-foreground text-xs font-semibold"
            >
              {t('openActivity')}
            </Link>
          </div>
          {recentTransactions.length === 0 ? (
            hasTransactionsLoadError ? (
              <ErrorState
                title={t('errors.recentTransactions')}
                description={transactionsFetchError}
                className="flex-1 py-8"
                onRetry={() => {
                  void fetchTransactions().catch(() => {})
                }}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
                <p className="text-muted-foreground text-sm">{tTx('empty.description')}</p>
                <Button className="mt-3" size="sm" onClick={() => openTransactionDialog()}>
                  <Plus size={14} />
                  {tTx('addTransaction')}
                </Button>
              </div>
            )
          ) : (
            <div
              aria-busy={cashFlowRefreshing || undefined}
              className="divide-border refresh-hold min-h-0 divide-y"
            >
              {recentTransactions.map((tx) => (
                <RecentTransactionRow key={tx.id} transaction={tx} locale={locale} compact />
              ))}
            </div>
          )}
        </NativePanel>
      </div>

      {goals.length > 0 && (
        <NativePanel className="p-4 sm:p-5" aria-labelledby="overview-goals-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              id="overview-goals-heading"
              className="flex items-center gap-2 text-base font-semibold"
            >
              <Target size={16} className="text-accent shrink-0" aria-hidden="true" />
              {t('dashboard.title', { ns: 'goals', defaultValue: 'Savings Goals' })}
            </h2>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/budgets?tab=goals">
                {t('dashboard.viewAll', { ns: 'goals', defaultValue: 'View All' })}
                <ArrowRight size={14} />
              </Link>
            </Button>
          </div>
          <div className="border-border mt-4 grid grid-cols-1 divide-y border-t sm:grid-cols-3 sm:divide-y-0">
            {goals.slice(0, 3).map((goal) => {
              const progressColor =
                goal.progress >= 75
                  ? 'var(--color-success)'
                  : goal.progress >= 40
                    ? 'var(--color-warning)'
                    : 'var(--color-destructive)'
              return (
                <div
                  key={goal.id}
                  className="min-w-0 py-4 sm:border-l sm:px-4 sm:py-2 sm:first:border-l-0 sm:first:pl-0"
                >
                  <div className="mb-2 flex items-center gap-2">
                    <GoalIcon icon={goal.icon} size={16} className="shrink-0" />
                    <h3 className="min-w-0 text-sm font-semibold break-words">{goal.name}</h3>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="relative h-12 w-12 shrink-0">
                      <svg className="h-12 w-12 -rotate-90" viewBox="0 0 40 40" aria-hidden="true">
                        <circle
                          cx="20"
                          cy="20"
                          r="16"
                          fill="none"
                          stroke="var(--color-border)"
                          strokeWidth="4"
                        />
                        <circle
                          cx="20"
                          cy="20"
                          r="16"
                          fill="none"
                          stroke={progressColor}
                          strokeWidth="4"
                          strokeLinecap="round"
                          strokeDasharray={`${(goal.progress / 100) * 100.53} 100.53`}
                        />
                      </svg>
                      <span className="text-foreground absolute inset-0 flex items-center justify-center text-xs font-semibold tabular-nums">
                        {goal.progress}%
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-foreground text-sm font-medium break-all tabular-nums">
                        {formatMoney(goal.current_amount, goal.currency, locale)}
                      </p>
                      <p className="text-muted-foreground text-xs break-all tabular-nums">
                        {t('goals.of', { defaultValue: 'of' })}{' '}
                        {formatMoney(goal.target_amount, goal.currency, locale)}
                      </p>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </NativePanel>
      )}
    </div>
  )
}

function DashboardSkeleton() {
  return (
    <div className="page-content">
      <Skeleton className="h-10 w-40" />
      <Skeleton className="h-72 w-full" />
      <SummarySupportGrid>
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full @xl:col-span-2 @4xl:col-span-1" />
      </SummarySupportGrid>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    </div>
  )
}

function RecentTransactionRow({
  transaction: tx,
  locale,
  compact = false,
}: {
  transaction: TransactionWithDetails
  locale: string
  compact?: boolean
}) {
  const recentAmount = formatMoney(tx.amount, tx.currency, locale)
  return (
    <div className={cn('flex items-center gap-3', compact ? 'px-0 py-3' : 'px-4 py-3')}>
      {!compact &&
        (tx.category_color ? (
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: tx.category_color }}
          />
        ) : (
          <span className="bg-muted-foreground/30 h-2.5 w-2.5 shrink-0 rounded-full" />
        ))}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{tx.description}</p>
        <div className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-2 text-xs">
          {tx.category_name && <span className="truncate">{tx.category_name}</span>}
          {tx.account_name && (
            <Badge variant="secondary" className="min-w-0 truncate text-xs">
              {tx.account_name}
            </Badge>
          )}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <span
          data-amount-type={tx.type}
          className={cn(
            'text-sm font-medium whitespace-nowrap tabular-nums',
            tx.type === 'income' ? 'text-income' : 'text-foreground'
          )}
        >
          {tx.type === 'income' ? '+' : '−'}
          {recentAmount}
          <AssistiveCurrencyCode formatted={recentAmount} currency={tx.currency} />
        </span>
        <p className="text-muted-foreground text-xs tabular-nums">
          {formatCivilMonthDay(storedTransactionDate(tx.date), locale)}
        </p>
      </div>
    </div>
  )
}
