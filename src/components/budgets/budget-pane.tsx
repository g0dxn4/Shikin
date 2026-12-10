import { AlertTriangle, Pencil, Trash2 } from 'lucide-react'
import { useId, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts'
import type { ScopedReferences } from '@/lib/scoped-report-read'
import type { DisplayBudget } from '@/components/budgets/use-budget-display'
import { Disclosure, ScopedActualResult, ScopeSummary } from '@/components/budgets/scoped-result'
import {
  budgetPace,
  budgetUsageVisual,
  largestBudgetContributors,
} from '@/components/budgets/budget-visual-model'
import { BudgetUsageBar } from '@/components/budgets/budget-table'
import {
  budgetMoney,
  budgetUsageLabel,
  formatBudgetDateRange,
} from '@/components/budgets/budget-table-model'
import { useBudgetMonthlySpending } from '@/components/budgets/use-budget-monthly-spending'
import { usePageReady } from '@/hooks/use-page-ready'
import type { BudgetMonthlySpendingRead } from '@/lib/budget-dated-read'
import { formatCompactChartMoney } from '@/components/dashboard/chart-money'
import { MoneyChartTable } from '@/components/insights/money-chart-table'
import { Button } from '@/components/ui/button'
import { SafeChart } from '@/components/ui/safe-chart'
import { Skeleton } from '@/components/ui/skeleton'
import {
  CHART_AXIS_COLOR,
  CHART_GRID_COLOR,
  CHART_ITEM_STYLE,
  CHART_LABEL_STYLE,
  CHART_TOOLTIP_STYLE,
} from '@/lib/constants'
import { formatMoney } from '@/lib/money'
import { axisLabelWidth, readAxisFontSize } from '@/lib/type-scale'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/stores/ui-store'
import { dateTimeFormat, formatLocale } from '@/lib/format-locale'

const CHIP = 'inline-flex items-center rounded-md px-1.5 text-xs font-medium whitespace-nowrap'
const WARNING_CHIP = cn(CHIP, 'bg-warning/10 text-warning')
const NEUTRAL_CHIP = cn(
  CHIP,
  'bg-surface-recessed text-muted-foreground ring-border ring-1 ring-inset'
)

function divideRounded(numerator: bigint, denominator: bigint): number {
  return Number((numerator + denominator / 2n) / denominator)
}

/** A rounded top for the axis: 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10ⁿ. */
function niceCeiling(value: number): number {
  if (value <= 0) return 100
  const magnitude = 10 ** Math.floor(Math.log10(value))
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((f) => f * magnitude >= value) ?? 10
  return Math.round(step * magnitude)
}

function monthLabel(month: string, locale: string, withYear = false): string {
  return dateTimeFormat(locale, {
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  }).format(new Date(`${month}T00:00:00Z`))
}

function BudgetMonthlyChart({
  budget,
  data,
}: {
  budget: DisplayBudget
  data: BudgetMonthlySpendingRead
}) {
  const { t, i18n } = useTranslation('budgets')
  const locale = formatLocale(i18n)
  const tableId = useId()
  const currency = data.currency
  // A monthly plan's limit applies to every calendar month; other periods have no monthly line.
  const limit =
    budget.period === 'monthly' && Number.isSafeInteger(budget.amount) ? budget.amount : null
  const rows = data.months.map((entry, index) => ({
    key: entry.month,
    label: monthLabel(entry.month, locale),
    value: entry.spentCentavos,
    current: index === data.months.length - 1,
    over: limit !== null && entry.spentCentavos !== null && entry.spentCentavos > limit,
  }))
  const known = rows.flatMap((row) => (row.value === null ? [] : [row.value]))
  if (known.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('pane.monthlyUnknown')}</p>
  }
  const top = niceCeiling(Math.max(...known, limit ?? 0))
  const ticks = [0, top / 2, top]
  const tickLabels = ticks.map((tick) => formatCompactChartMoney(tick, currency, locale))
  const summary = rows
    .map((row) => `${row.label}: ${budgetMoney(row.value, currency, locale)}`)
    .join(', ')

  return (
    <>
      <div
        className="h-40 min-w-0"
        role="img"
        aria-label={`${t('pane.monthly')}. ${summary}`}
        aria-describedby={tableId}
      >
        <SafeChart>
          <BarChart
            data={rows}
            margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
            barCategoryGap="28%"
          >
            <CartesianGrid stroke={CHART_GRID_COLOR} vertical={false} />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              tick={{ fill: CHART_AXIS_COLOR }}
              interval={0}
            />
            <YAxis
              domain={[0, top]}
              ticks={ticks}
              tickLine={false}
              axisLine={false}
              width={axisLabelWidth(tickLabels, readAxisFontSize()) + 8}
              tick={{ fill: CHART_AXIS_COLOR }}
              tickFormatter={(value) => formatCompactChartMoney(Number(value), currency, locale)}
            />
            <Tooltip
              cursor={{ fill: 'var(--color-row-selected)' }}
              contentStyle={CHART_TOOLTIP_STYLE}
              labelStyle={CHART_LABEL_STYLE}
              itemStyle={CHART_ITEM_STYLE}
              formatter={(value) => [
                budgetMoney(Number(value), currency, locale),
                t('table.spent'),
              ]}
            />
            {limit !== null ? (
              <ReferenceLine
                y={limit}
                stroke="var(--color-muted-foreground)"
                strokeDasharray="4 4"
                ifOverflow="extendDomain"
              />
            ) : null}
            <Bar dataKey="value" radius={[3, 3, 0, 0]} isAnimationActive={false}>
              {rows.map((row) => (
                <Cell
                  key={row.key}
                  fill={
                    row.over
                      ? 'var(--color-warning)'
                      : row.current
                        ? 'var(--color-chart-primary)'
                        : 'color-mix(in oklab, var(--color-chart-primary) 45%, transparent)'
                  }
                />
              ))}
            </Bar>
          </BarChart>
        </SafeChart>
      </div>
      <MoneyChartTable
        id={tableId}
        caption={t('pane.monthly')}
        columns={[t('pane.month'), t('table.spent')]}
        rows={rows.map((row) => ({
          key: row.key,
          cells: [monthLabel(row.key, locale, true), budgetMoney(row.value, currency, locale)],
        }))}
      />
      {known.length < rows.length ? (
        <p className="text-muted-foreground mt-2 text-xs">{t('pane.monthlyIncomplete')}</p>
      ) : null}
    </>
  )
}

function Fact({ label, value, tone }: { label: string; value: ReactNode; tone?: 'warning' }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd
        className={cn(
          'mt-0.5 text-sm font-medium whitespace-nowrap tabular-nums',
          tone === 'warning' && 'text-warning'
        )}
      >
        {value}
      </dd>
    </div>
  )
}

/**
 * The selected plan: its reading, facts, monthly usage and largest contributors. Every figure
 * is this one plan in its own currency; nothing here sums plans.
 */
export function BudgetPane({
  budget,
  references,
  title,
  onEdit,
  onDelete,
}: {
  budget: DisplayBudget
  references: ScopedReferences
  /** The plan name as a heading: an h2 when docked, the sheet title otherwise. */
  title: ReactNode
  onEdit: () => void
  onDelete: () => void
}) {
  const { t, i18n } = useTranslation('budgets')
  const { t: tCommon } = useTranslation('common')
  const locale = formatLocale(i18n)
  const openTransactionDialog = useUIStore((state) => state.openTransactionDialog)
  const paneId = useId()
  const visual = budgetUsageVisual(budget)
  const pace = budgetPace(budget)
  const currency = budget.currency
  const largest = useMemo(() => largestBudgetContributors(budget.result), [budget.result])
  const describe = useMemo(() => largest.rows.map((row) => row.transactionId), [largest])
  const monthly = useBudgetMonthlySpending(budget, describe)
  const descriptions = monthly.status === 'ready' ? monthly.data.descriptions : null
  // A newly opened Budgets page waits for the pane's read too, so its list arrives with names.
  usePageReady(monthly.status !== 'loading')

  const remaining = budget.remaining
  const over = typeof remaining === 'number' && remaining < 0
  const comparable = budget.comparison?.limitComparable === true && budget.limitCentavos !== null
  const reportWindow = budget.result?.window
  const metadata = [
    t(`periods.${budget.period}`),
    budget.result?.basis ? t(`scoped.${budget.result.basis}`) : null,
    currency,
    reportWindow?.start && reportWindow.end ? `${reportWindow.start} – ${reportWindow.end}` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const hero =
    comparable && typeof remaining === 'number'
      ? {
          value: formatMoney(Math.abs(remaining), currency, locale),
          suffix: t(over ? 'pane.overOf' : 'pane.leftOf', {
            amount: formatMoney(budget.limitCentavos!, currency, locale),
          }),
        }
      : typeof budget.spent === 'number'
        ? { value: formatMoney(budget.spent, currency, locale), suffix: t('pane.spentOnly') }
        : { value: '—', suffix: t('visual.unavailable') }

  const spent = typeof budget.spent === 'number' ? budget.spent : null
  const dailyAverage =
    spent !== null && pace ? divideRounded(BigInt(spent), BigInt(pace.elapsedDays)) : null
  const projected =
    spent !== null && pace && pace.daysLeft > 0
      ? divideRounded(BigInt(spent) * BigInt(pace.totalDays), BigInt(pace.elapsedDays))
      : null
  const abovePace =
    !over && spent !== null && pace !== null && visual.filled && spent > pace.paceCentavos
  const usageLabel = budgetUsageLabel(t, budget, locale)
  const progress = visual.filled
    ? {
        role: 'progressbar' as const,
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        'aria-valuenow': visual.visualPercent ?? 0,
        'aria-valuetext': `${visual.percent}%`,
      }
    : { role: 'img' as const }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-budget-pane={budget.id}>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-4 sm:px-6">
        {title}
        <p
          data-budget-plan-meta=""
          className="text-muted-foreground mt-1 text-xs [overflow-wrap:anywhere]"
        >
          <span className="sr-only">{t('visual.metadataLabel')}: </span>
          {metadata}
        </p>

        <p className="mt-5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-hero tabular-nums">{hero.value}</span>
          <span className={cn('text-sm', over ? 'text-warning' : 'text-muted-foreground')}>
            {hero.suffix}
          </span>
        </p>

        <div
          {...progress}
          aria-label={usageLabel}
          data-budget-usage-filled={visual.filled ? 'true' : 'false'}
          data-budget-usage-percent={visual.percent ?? ''}
          data-budget-usage-visual-percent={visual.visualPercent ?? ''}
          data-budget-usage-tone={visual.tone}
          className="mt-4"
        >
          <BudgetUsageBar visual={visual} pace={pace} className="h-2" />
        </div>
        <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-xs">
          <span className="text-muted-foreground tabular-nums" data-budget-status={visual.status}>
            {visual.filled && visual.percent !== null
              ? t('pane.used', { percent: visual.percent })
              : t('visual.unavailable')}
          </span>
          <span className="flex flex-wrap gap-1.5">
            {over && visual.filled ? (
              <span className={WARNING_CHIP}>
                {t('visual.overAmount', {
                  amount: formatMoney(Math.abs(remaining!), currency, locale),
                })}
              </span>
            ) : null}
            {abovePace ? <span className={WARNING_CHIP}>{t('pane.abovePace')}</span> : null}
            {!budget.is_active ? <span className={NEUTRAL_CHIP}>{t('table.inactive')}</span> : null}
          </span>
        </div>

        {!budget.is_active ? (
          <p className="text-muted-foreground mt-3 text-xs">{t('scoped.inactive')}</p>
        ) : null}
        {budget.comparison?.limitComparable === false ? (
          <p className="native-callout mt-3" data-tone="warning">
            <AlertTriangle aria-hidden="true" />
            <span>{t('scoped.notComparable')}</span>
          </p>
        ) : null}
        {budget.result && !budget.result.budgetUsage.complete ? (
          <p className="native-callout mt-3" data-tone="warning">
            <AlertTriangle aria-hidden="true" />
            <span>{t('scoped.incomplete')}</span>
          </p>
        ) : null}

        <dl
          data-budget-amounts=""
          className="border-border mt-5 grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-4"
        >
          <Fact label={t('table.spent')} value={budgetMoney(budget.spent, currency, locale)} />
          <Fact
            label={t('table.limit')}
            value={budgetMoney(budget.limitCentavos, currency, locale)}
          />
          <Fact
            label={t('table.left')}
            value={
              over
                ? t('table.over', { amount: formatMoney(Math.abs(remaining!), currency, locale) })
                : budgetMoney(remaining, currency, locale)
            }
            tone={over ? 'warning' : undefined}
          />
          <Fact
            label={t('pane.dailyAverage')}
            value={budgetMoney(dailyAverage, currency, locale)}
          />
          {projected !== null && budget.comparison?.planPeriodEnd ? (
            <Fact
              label={t('pane.projected', {
                date: formatBudgetDateRange(
                  budget.comparison.planPeriodEnd,
                  budget.comparison.planPeriodEnd,
                  locale
                ),
              })}
              value={formatMoney(projected, currency, locale)}
              tone={
                budget.limitCentavos !== null && projected > budget.limitCentavos
                  ? 'warning'
                  : undefined
              }
            />
          ) : null}
          <div className="col-span-2 min-w-0">
            <dt className="text-muted-foreground text-xs">{t('pane.scope')}</dt>
            <dd className="mt-0.5">
              {budget.result ? (
                <ScopeSummary
                  result={budget.result}
                  accounts={references.accounts}
                  categories={references.categories}
                />
              ) : (
                <span className="text-sm">{budget.categoryName || t('scoped.allCategories')}</span>
              )}
            </dd>
          </div>
        </dl>

        <section className="border-border mt-5 border-t pt-4" aria-labelledby={`${paneId}-monthly`}>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 id={`${paneId}-monthly`} className="text-sm font-semibold">
              {t('pane.monthly')}
            </h3>
            {budget.period === 'monthly' ? (
              <span className="text-muted-foreground text-xs">
                {t('pane.monthlyLimit', { amount: budgetMoney(budget.amount, currency, locale) })}
              </span>
            ) : null}
          </div>
          {monthly.status === 'loading' ? (
            <div role="status" aria-busy="true">
              <span className="sr-only">{t('pane.monthlyLoading')}</span>
              <Skeleton className="h-40 w-full" />
            </div>
          ) : monthly.status === 'error' ? (
            <p className="native-callout" data-tone="destructive" role="alert">
              <AlertTriangle aria-hidden="true" />
              <span>{t('pane.monthlyError', { message: monthly.message })}</span>
            </p>
          ) : (
            <BudgetMonthlyChart budget={budget} data={monthly.data} />
          )}
        </section>

        <section className="border-border mt-5 border-t pt-4" aria-labelledby={`${paneId}-largest`}>
          <h3 id={`${paneId}-largest`} className="text-sm font-semibold">
            {t('pane.largest')}
          </h3>
          {largest.rows.length === 0 ? (
            <p className="text-muted-foreground mt-2 text-sm">{t('pane.largestEmpty')}</p>
          ) : (
            <ul className="mt-1" aria-busy={monthly.status === 'loading' || undefined}>
              {largest.rows.map((row) => (
                <li key={row.transactionId} className="border-border border-t first:border-t-0">
                  <button
                    type="button"
                    className="hover:bg-row-selected focus-visible:ring-ring -mx-2 grid min-h-11 w-[calc(100%+1rem)] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2 text-left focus-visible:ring-2 focus-visible:outline-none"
                    onClick={() => openTransactionDialog(row.transactionId)}
                  >
                    <span className="min-w-0">
                      {descriptions ? (
                        <span className="block truncate text-sm">
                          {descriptions[row.transactionId] ?? t('pane.untitled')}
                        </span>
                      ) : monthly.status === 'loading' ? (
                        // Same line box as the name; never a made-up name while it is read.
                        <span
                          aria-hidden="true"
                          className="skeleton my-1 block h-4 w-40 max-w-full"
                        />
                      ) : (
                        <span className="text-muted-foreground block text-sm">—</span>
                      )}
                      {row.date ? (
                        <span className="text-muted-foreground block text-xs">
                          {formatBudgetDateRange(row.date, row.date, locale)}
                        </span>
                      ) : null}
                    </span>
                    <span className="text-sm font-medium whitespace-nowrap tabular-nums">
                      {formatMoney(row.centavos, currency, locale)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {largest.unvalued > 0 ? (
            <p className="text-muted-foreground mt-2 text-xs">
              {t('pane.largestUnvalued', { count: largest.unvalued })}
            </p>
          ) : null}
        </section>

        <Disclosure
          className="mt-5"
          summary={
            <>
              {t('visual.details')}
              <span className="sr-only"> {budget.name}</span>
            </>
          }
        >
          <div className="min-w-0 space-y-3">
            {visual.filled && visual.percent !== null && visual.percent > 100 ? (
              <p className="text-muted-foreground text-xs leading-relaxed">{t('visual.capped')}</p>
            ) : null}
            {budget.result ? (
              <ScopedActualResult
                key={JSON.stringify(budget.result.window ?? null)}
                compact
                result={budget.result}
                accounts={references.accounts}
                categories={references.categories}
              />
            ) : null}
          </div>
        </Disclosure>
      </div>

      <div className="border-border flex shrink-0 flex-wrap gap-2 border-t px-5 py-3 sm:px-6">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 sm:min-h-9"
          onClick={onEdit}
          aria-label={`${tCommon('actions.edit')} ${budget.name}`}
        >
          <Pencil size={16} aria-hidden="true" />
          {tCommon('actions.edit')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="text-destructive hover:text-destructive min-h-11 sm:min-h-9"
          onClick={onDelete}
          aria-label={`${tCommon('actions.delete')} ${budget.name}`}
        >
          <Trash2 size={16} aria-hidden="true" />
          {tCommon('actions.delete')}
        </Button>
      </div>
    </div>
  )
}
