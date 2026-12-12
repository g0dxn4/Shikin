import { useBudgetDisplay } from '@/components/budgets/use-budget-display'
import { useFirstLoad } from '@/hooks/use-first-load'
import { usePageReady } from '@/hooks/use-page-ready'
import { cn } from '@/lib/utils'
import { useCurrencyStore } from '@/stores/currency-store'
import { currencyAuthorityKey } from '@/stores/currency-authority'
import { useSearchParams } from 'react-router'
import type { ReportWindowInput } from '@shikin/finance-core'
import { WindowControls } from '@/components/budgets/scoped-controls'
import {
  TRANSACTION_PAGE_INVALIDATION_EVENT,
  invalidateTransactionPage,
} from '@/lib/transaction-query-events'
import {
  useCallback,
  useEffect,
  useState,
  useMemo,
  useSyncExternalStore,
  lazy,
  Suspense,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ErrorBanner } from '@/components/ui/error-banner'
import { ErrorState } from '@/components/ui/error-state'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { ShowMorePagination } from '@/components/shared/show-more-pagination'
import { useUIStore } from '@/stores/ui-store'
import { useBudgetStore } from '@/stores/budget-store'
import { getErrorMessage } from '@/lib/errors'
import { isTauri } from '@/lib/runtime'
import { CategorySpendingPanel } from '@/components/budgets/category-spending-panel'
import { budgetKpiModel } from '@/components/budgets/budget-kpi-model'
import { BudgetKpi } from '@/components/budgets/budget-kpi'
import { BudgetPane } from '@/components/budgets/budget-pane'
import {
  BudgetTable,
  BudgetTableEmpty,
  BudgetTableSkeleton,
} from '@/components/budgets/budget-table'
import { budgetTableSections } from '@/components/budgets/budget-table-model'
import { BudgetViewTabs } from '@/components/budgets/budget-view-tabs'
import {
  budgetsPanelProps,
  budgetsTabFrom,
  type BudgetsTab,
} from '@/components/budgets/budget-tabs-model'
import { GoalScope, GoalsView } from '@/components/goals/goals-view'

const ConfirmDialog = lazy(() =>
  import('@/components/shared/confirm-dialog').then((m) => ({
    default: m.ConfirmDialog,
  }))
)

const BUDGETS_PAGE_SIZE = 20
const EMPTY_REFERENCES = { accounts: [], categories: [] }
/** From this width the selected plan is docked beside the list; narrower, it opens in a sheet. */
const BUDGET_DOCK_QUERY = '(min-width: 1920px)'
/**
 * Docked, the page fills the viewport down to the shell's bottom padding, below the desktop
 * title bar when there is one, so the list column and the pane end together.
 */
const DOCKED_PAGE_HEIGHT = isTauri
  ? 'min-[1920px]:h-[calc(100dvh-6.25rem)]'
  : 'min-[1920px]:h-[calc(100dvh-3.75rem)]'
/** Goals: from `xl` the page fills the window so the featured goal and the list share both edges. */
const GOALS_PAGE_HEIGHT = isTauri ? 'xl:h-[calc(100dvh-6.25rem)]' : 'xl:h-[calc(100dvh-3.75rem)]'
const TOOLBAR_BUTTON = 'min-h-11 md:h-9 md:min-h-9'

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
 * Budgets with a Goals tab. The URL holds the tab (`?tab=goals`), so Back and Forward switch it.
 * The toolbar row and its tablist stay mounted across tabs, so keyboard focus survives a switch;
 * only the tab's own controls and actions change.
 */
export function Budgets() {
  const { t } = useTranslation('budgets')
  const { t: tGoals } = useTranslation('goals')
  const { openBudgetDialog, openGoalDialog } = useUIStore()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = budgetsTabFrom(searchParams)
  const [period, setPeriod] = useState('all')
  const [includeInactive, setIncludeInactive] = useState(false)

  const selectTab = (next: BudgetsTab) => {
    if (next === tab) return
    // A history entry per switch; a `?budget=` plan link belongs to the Budgets tab only.
    setSearchParams(next === 'goals' ? { tab: 'goals' } : {})
  }

  return (
    // Same toolbar row as Transactions (its tab track is 2.375rem from md, gap-2/sm:gap-3), so the
    // docked pane starts at the same height on every page.
    <div
      className={`page-content min-w-0 gap-2 sm:gap-3 ${tab === 'goals' ? GOALS_PAGE_HEIGHT : DOCKED_PAGE_HEIGHT}`}
    >
      {/* One wrapping row: below `sm` the tabs take a full line and the rest wraps after them;
          from `sm` everything shares the row and the actions keep to its end. */}
      <div className="page-toolbar flex min-h-10 min-w-0 flex-wrap items-center gap-2 md:min-h-[2.375rem]">
        <BudgetViewTabs
          label={t('tabs.label')}
          value={tab}
          labels={{ budgets: t('tabs.budgets'), goals: t('tabs.goals') }}
          onChange={selectTab}
        />
        {tab === 'goals' ? (
          <GoalScope />
        ) : (
          <>
            {/* The options name their period ("All periods", "Weekly"…); the label stays for
                assistive technology so the row fits beside the tabs in every language. */}
            <label className="flex max-w-full shrink-0 items-center">
              <span className="sr-only">{t('periodFilter')}</span>
              <select
                className="bg-background text-foreground border-input focus-visible:ring-ring min-h-11 max-w-full min-w-0 rounded-lg border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none md:min-h-9"
                value={period}
                onChange={(event) => setPeriod(event.target.value)}
              >
                {(['all', 'weekly', 'monthly', 'yearly'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(`periods.${value}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-h-11 max-w-full shrink-0 items-center gap-2 text-sm md:min-h-9">
              <input
                type="checkbox"
                className="accent-primary focus-visible:ring-ring size-4 focus-visible:ring-2 focus-visible:outline-none"
                checked={includeInactive}
                onChange={(event) => setIncludeInactive(event.target.checked)}
              />
              {t('scoped.includeInactive')}
            </label>
          </>
        )}
        <div className="ml-auto flex shrink-0 items-center justify-end gap-2">
          {tab === 'goals' ? (
            <Button className={TOOLBAR_BUTTON} onClick={() => openGoalDialog()}>
              <Plus size={16} aria-hidden="true" />
              {tGoals('addGoal')}
            </Button>
          ) : (
            <>
              {/* Below 1600px the refresh is an icon button; its name stays the full label. */}
              <Button
                variant="outline"
                className={`${TOOLBAR_BUTTON} max-[1599px]:w-11 max-[1599px]:px-0 md:max-[1599px]:w-9`}
                title={t('scoped.refresh')}
                onClick={() => invalidateTransactionPage('store-refresh')}
              >
                <RefreshCw size={16} aria-hidden="true" />
                <span className="max-[1599px]:sr-only">{t('scoped.refresh')}</span>
              </Button>
              <Button className={TOOLBAR_BUTTON} onClick={() => openBudgetDialog()}>
                <Plus size={16} aria-hidden="true" />
                {t('addBudget')}
              </Button>
            </>
          )}
        </div>
      </div>

      {tab === 'goals' ? (
        <GoalsView panel={budgetsPanelProps('goals')} />
      ) : (
        <BudgetPlans
          panel={budgetsPanelProps('budgets')}
          period={period}
          includeInactive={includeInactive}
        />
      )}
    </div>
  )
}

/** The Budgets tab: plan list, its KPI, and the selected plan docked beside it or in a sheet. */
function BudgetPlans({
  panel,
  period,
  includeInactive,
}: {
  panel: HTMLAttributes<HTMLDivElement>
  period: string
  includeInactive: boolean
}) {
  const { t } = useTranslation('budgets')
  const { t: tCommon } = useTranslation('common')
  const { openBudgetDialog } = useUIStore()
  const {
    budgets: storedBudgets,
    isLoading: storeLoading,
    fetchError,
    fetch,
    remove,
    options: loadedOptions,
    references: storedReferences,
  } = useBudgetStore()
  const references = storedReferences ?? EMPTY_REFERENCES
  const [searchParams] = useSearchParams()
  const budgetId = searchParams.get('budget') ?? undefined
  const [windowOptions, setWindowOptions] = useState<ReportWindowInput>({})
  const authority = useCurrencyStore(currencyAuthorityKey)
  const mainCurrency = useCurrencyStore((state) => state.mainCurrency)
  const options = useMemo(
    () => ({ ...windowOptions, includeInactive, budgetId }),
    [windowOptions, includeInactive, budgetId]
  )
  const requestKey = JSON.stringify([options, authority])
  const [ownedKey, setOwnedKey] = useState<string | null>(null)
  const isLoading =
    storeLoading ||
    ownedKey !== requestKey ||
    JSON.stringify(options) !== JSON.stringify(loadedOptions)
  // Plans already read (a revisit, or other options) stay on screen, marked as updating.
  const firstLoad = useFirstLoad(isLoading, storedBudgets.length > 0)
  usePageReady(!firstLoad)
  const refreshing = isLoading && !firstLoad
  const { budgets, error: displayError } = useBudgetDisplay(storedBudgets)
  const scopedBudgets = useMemo(
    () => (period === 'all' ? budgets : budgets.filter((budget) => budget.period === period)),
    [budgets, period]
  )
  const categoryActuals = useMemo(
    () =>
      budgets
        .filter((budget) => budget.is_active === 1 && budget.category_id !== null)
        .map((budget) => ({
          categoryId: budget.category_id!,
          name: budget.categoryName,
          currency: budget.currency,
        })),
    [budgets]
  )
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  // Changing the period filter starts the list from its first page again.
  const [paging, setPaging] = useState({ period, count: BUDGETS_PAGE_SIZE })
  if (paging.period !== period) setPaging({ period, count: BUDGETS_PAGE_SIZE })
  const visibleBudgetCount = paging.count
  // A `?budget=` link opens that plan; choosing another row replaces it.
  const [selection, setSelection] = useState({ link: budgetId, id: budgetId ?? null })
  if (selection.link !== budgetId) setSelection({ link: budgetId, id: budgetId ?? null })
  const docked = useMediaQuery(BUDGET_DOCK_QUERY)

  const hasInitialLoadError = !!fetchError && budgets.length === 0
  const asOf = budgets[0]?.result.window.asOf
  const showAsOf = (date?: string) => {
    const { timeZone, weekStartsOn } = windowOptions
    setWindowOptions({ timeZone, weekStartsOn, asOf: date })
  }

  const model = useMemo(
    () => budgetKpiModel(scopedBudgets, mainCurrency),
    [scopedBudgets, mainCurrency]
  )
  const sections = useMemo(
    () => budgetTableSections(model.groups, scopedBudgets),
    [model, scopedBudgets]
  )
  const orderedBudgets = useMemo(() => sections.flatMap((section) => section.plans), [sections])
  const visibleSections = useMemo(() => {
    const visible = new Set(orderedBudgets.slice(0, visibleBudgetCount).map((plan) => plan.id))
    return sections
      .map((section) => ({
        ...section,
        plans: section.plans.filter((plan) => visible.has(plan.id)),
      }))
      .filter((section) => section.plans.length > 0)
  }, [sections, orderedBudgets, visibleBudgetCount])
  const shownCount = Math.min(visibleBudgetCount, orderedBudgets.length)

  const chosen = scopedBudgets.find((budget) => budget.id === selection.id) ?? null
  // Docked, the pane always shows a plan: the chosen one, else the first listed.
  const selected = firstLoad ? null : (chosen ?? (docked ? (orderedBudgets[0] ?? null) : null))
  const select = (id: string | null) => setSelection((current) => ({ ...current, id }))

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void fetch(options)
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setOwnedKey(requestKey)
        })
    }
    refresh()
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
    return () => {
      cancelled = true
      window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
    }
  }, [fetch, options, requestKey])

  const handleDelete = async () => {
    if (!deleteId) return
    setIsDeleting(true)
    try {
      await remove(deleteId)
      toast.success(t('toast.deleted'))
      if (selection.id === deleteId) select(null)
      setDeleteId(null)
    } catch (error) {
      toast.error(getErrorMessage(error, t('toast.error')))
    } finally {
      setIsDeleting(false)
    }
  }

  // The pane's "left of" figures are the previous period's until the plans are read again.
  const pane = (title: ReactNode) =>
    selected ? (
      <div
        aria-busy={refreshing || undefined}
        className="refresh-hold flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <BudgetPane
          key={selected.id}
          budget={selected}
          references={references}
          title={title}
          onEdit={() => openBudgetDialog(selected.id)}
          onDelete={() => setDeleteId(selected.id)}
        />
      </div>
    ) : null

  const isDocked = docked && selected !== null

  return (
    <>
      <div
        {...panel}
        className={
          isDocked
            ? 'grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(420px,26vw,600px)] grid-rows-[minmax(0,1fr)] gap-5'
            : 'flex min-w-0 flex-col min-[1920px]:min-h-0 min-[1920px]:flex-1'
        }
      >
        <div className="flex min-w-0 flex-col gap-3 min-[1920px]:min-h-0 min-[1920px]:flex-1 min-[1920px]:overflow-y-auto min-[1920px]:overscroll-contain">
          <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
            <WindowControls
              budget
              className="border-t-0 open:basis-full"
              value={windowOptions}
              onChange={setWindowOptions}
            />
            {asOf && !windowOptions.start && !windowOptions.end ? (
              <Button
                variant="outline"
                size="sm"
                className="min-h-11 md:min-h-9 md:self-center"
                disabled={isLoading}
                onClick={() => {
                  const previous = new Date(`${asOf}T00:00:00Z`)
                  previous.setUTCDate(0)
                  showAsOf(previous.toISOString().slice(0, 10))
                }}
              >
                {t('scoped.previousMonth')}
              </Button>
            ) : null}
            {windowOptions.asOf || windowOptions.start || windowOptions.end ? (
              <div className="flex min-h-11 flex-wrap items-center gap-2">
                {windowOptions.asOf && !windowOptions.start && !windowOptions.end ? (
                  <span className="text-muted-foreground text-xs tabular-nums" aria-live="polite">
                    {t('scoped.asOf')} {windowOptions.asOf}
                  </span>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  className={TOOLBAR_BUTTON}
                  onClick={() => showAsOf()}
                >
                  {t('scoped.today')}
                </Button>
              </div>
            ) : null}
          </div>
          <ErrorBanner
            title={t('error.load')}
            message={displayError || (!hasInitialLoadError ? fetchError : null)}
            onRetry={() => {
              void fetch().catch(() => {})
            }}
          />

          {firstLoad ? (
            <BudgetTableSkeleton />
          ) : hasInitialLoadError ? (
            <ErrorState
              title={t('error.loadDetailed')}
              description={fetchError}
              onRetry={() => {
                void fetch().catch(() => {})
              }}
            />
          ) : budgets.length === 0 ? (
            <BudgetTableEmpty onAdd={() => openBudgetDialog()} />
          ) : (
            <div
              aria-busy={refreshing || undefined}
              className={cn(
                'refresh-hold flex min-w-0 flex-col gap-3',
                // The column's last module runs to its bottom, level with the docked pane.
                categoryActuals.length === 0 && 'min-[1920px]:flex-1 [&>section:last-child]:flex-1'
              )}
            >
              {scopedBudgets.length > 0 ? (
                <BudgetKpi model={model} mainCurrency={mainCurrency} />
              ) : null}
              <BudgetTable
                plans={scopedBudgets}
                sections={visibleSections}
                selectedId={selected?.id ?? null}
                onSelect={select}
                footer={
                  <ShowMorePagination
                    className="rounded-none border-x-0 border-b-0"
                    shown={shownCount}
                    total={orderedBudgets.length}
                    summaryLabel={tCommon('pagination.summary', {
                      shown: shownCount,
                      total: orderedBudgets.length,
                    })}
                    showMoreLabel={tCommon('pagination.showMore', {
                      count: Math.min(BUDGETS_PAGE_SIZE, orderedBudgets.length - shownCount),
                    })}
                    onShowMore={() =>
                      setPaging({ period, count: visibleBudgetCount + BUDGETS_PAGE_SIZE })
                    }
                  />
                }
              />
            </div>
          )}
          <div
            hidden={firstLoad || categoryActuals.length === 0}
            className="flex min-w-0 flex-col min-[1920px]:flex-1 [&>section]:flex-1"
          >
            <CategorySpendingPanel categories={categoryActuals} />
          </div>
        </div>

        {isDocked ? (
          // The shared docked pane: pinned to the window's right edge, level with the list column.
          <aside aria-label={t('pane.label')} className="native-pane">
            {pane(
              <h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{selected.name}</h2>
            )}
          </aside>
        ) : null}
      </div>

      {!docked ? (
        <Sheet open={selected !== null} onOpenChange={(open) => !open && select(null)}>
          <SheetContent
            side="right"
            className="flex w-[calc(100vw-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
          >
            <SheetHeader className="sr-only">
              <SheetDescription>{t('pane.description')}</SheetDescription>
            </SheetHeader>
            {pane(
              <SheetTitle className="pr-10 text-xl font-semibold [overflow-wrap:anywhere]">
                {selected?.name}
              </SheetTitle>
            )}
          </SheetContent>
        </Sheet>
      ) : null}

      <Suspense>
        <ConfirmDialog
          open={!!deleteId}
          onOpenChange={(open) => !open && setDeleteId(null)}
          title={t('deleteBudget')}
          description={t('deleteConfirm')}
          confirmLabel={t('deleteBudget')}
          cancelLabel={tCommon('actions.cancel')}
          variant="destructive"
          isLoading={isDeleting}
          onConfirm={handleDelete}
        />
      </Suspense>
    </>
  )
}
