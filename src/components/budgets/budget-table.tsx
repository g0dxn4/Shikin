import { Info, PiggyBank, Plus } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DisplayBudget } from '@/components/budgets/use-budget-display'
import {
  periodToDatePace,
  budgetUsageStatusCounts,
  budgetUsageVisual,
  type BudgetPace,
  type BudgetUsageVisual,
} from '@/components/budgets/budget-visual-model'
import {
  budgetCategoryLabel,
  budgetMoney,
  budgetUsageLabel,
  categoryMarkColor,
  type BudgetTableSection,
} from '@/components/budgets/budget-table-model'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import { formatLocale } from '@/lib/format-locale'

/** Usage track: the fill caps at 100% (warning when over); the mark shows even pace for the dates. */
export function BudgetUsageBar({
  visual,
  pace,
  className,
}: {
  visual: BudgetUsageVisual
  pace: BudgetPace | null
  className?: string
}) {
  const showFill = visual.filled && visual.visualPercent !== null && visual.visualPercent > 0
  return (
    <span
      className={cn('bg-border relative block h-1.5 w-full min-w-0 rounded-full', className)}
      data-budget-usage-track=""
      data-budget-usage-track-filled={visual.filled ? 'true' : 'false'}
      data-budget-usage-track-visual-percent={visual.visualPercent ?? ''}
      data-budget-usage-track-tone={visual.tone}
      aria-hidden="true"
    >
      {showFill && visual.visualPercent !== null ? (
        <span
          data-budget-usage-track-fill=""
          className={cn(
            'absolute inset-y-0 left-0 rounded-full',
            visual.status === 'overBudget' ? 'bg-warning' : 'bg-chart-primary'
          )}
          style={{ width: `${visual.visualPercent}%` }}
        />
      ) : null}
      {pace ? (
        <span
          data-budget-pace-marker={Math.round(pace.fraction * 100)}
          className="bg-muted-foreground absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full"
          style={{ left: `${pace.fraction * 100}%` }}
        />
      ) : null}
    </span>
  )
}

/** Narrow: name and Left, then the bar. From @2xl: Spent; from @4xl: the plan's Budget too. */
const TABLE_COLUMNS =
  '[--table-columns:minmax(0,1fr)_max-content] @2xl:[--table-columns:minmax(0,1.1fr)_minmax(9rem,1.5fr)_9.5rem_10.5rem] @4xl:[--table-columns:minmax(0,1.1fr)_minmax(10rem,1.7fr)_9.5rem_9.5rem_10.5rem] @7xl:[--table-columns:minmax(0,1fr)_minmax(12rem,1.8fr)_11rem_11rem_12rem]'

function BudgetRow({
  budget,
  selected,
  onSelect,
}: {
  budget: DisplayBudget
  selected: boolean
  onSelect: (id: string) => void
}) {
  const { t, i18n } = useTranslation('budgets')
  const locale = formatLocale(i18n)
  const visual = budgetUsageVisual(budget)
  const currency = budget.currency
  const category = budgetCategoryLabel(t, budget)
  const history =
    budget.limitSource.kind === 'revision'
      ? t(
          budget.limitSource.provenance === 'upgrade_baseline'
            ? 'pane.assumedShort'
            : 'pane.recordedShort'
        )
      : null
  const historyId = useId()
  const over = typeof budget.remaining === 'number' && budget.remaining < 0
  return (
    <li data-budget-plan={budget.id}>
      <button
        type="button"
        className="native-row w-full gap-y-1.5 text-left"
        data-budget-row={budget.id}
        data-budget-status={visual.status}
        aria-current={selected ? 'true' : undefined}
        aria-label={budgetUsageLabel(t, budget, locale)}
        aria-describedby={history ? historyId : undefined}
        onClick={() => onSelect(budget.id)}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: categoryMarkColor(budget.categoryColor) }}
            aria-hidden="true"
          />
          <span
            data-budget-plan-name=""
            className="min-w-0 truncate text-sm font-medium"
            title={`${budget.name} · ${category}`}
          >
            {budget.name}
          </span>
          {!budget.is_active ? (
            <span className="bg-surface-recessed text-muted-foreground ring-border shrink-0 rounded-md px-1.5 text-xs font-medium ring-1 ring-inset">
              {t('table.inactive')}
            </span>
          ) : null}
        </span>
        <span className="order-last col-span-2 flex min-w-0 items-center gap-3 @2xl:order-none @2xl:col-span-1">
          {history ? (
            <span id={historyId} className="text-muted-foreground text-xs">
              {history}
            </span>
          ) : null}
          <BudgetUsageBar visual={visual} pace={periodToDatePace(budget)} className="flex-1" />
          <span className="text-muted-foreground w-12 shrink-0 text-right text-xs tabular-nums">
            {visual.filled && visual.percent !== null ? `${visual.percent}%` : '—'}
          </span>
        </span>
        <span className="hidden text-right text-sm font-medium whitespace-nowrap tabular-nums @2xl:block">
          {budgetMoney(budget.spent, currency, locale)}
        </span>
        <span className="text-muted-foreground hidden text-right text-sm whitespace-nowrap tabular-nums @4xl:block">
          {budgetMoney(budget.limitCentavos, currency, locale)}
        </span>
        <span
          className={cn(
            'text-right text-sm font-medium whitespace-nowrap tabular-nums',
            over && 'text-warning'
          )}
        >
          {over
            ? t('table.over', {
                amount: formatMoney(Math.abs(budget.remaining!), currency, locale),
              })
            : budgetMoney(budget.remaining, currency, locale)}
        </span>
      </button>
    </li>
  )
}

function BudgetSection({
  section,
  selectedId,
  onSelect,
}: {
  section: BudgetTableSection
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const { t, i18n } = useTranslation('budgets')
  const locale = formatLocale(i18n)
  const { group, plans } = section
  const headingId = useId()
  const single = group.plans.length === 1 ? group.plans[0] : null
  const spent =
    group.spentCentavos === null
      ? t('table.groupUnknown')
      : [
          t('table.groupSpent', {
            amount: formatMoney(group.spentCentavos, group.currency, locale),
          }),
          single?.limitCentavos !== null && single?.limitCentavos !== undefined
            ? t('table.groupOf', {
                amount: formatMoney(single.limitCentavos, group.currency, locale),
              })
            : null,
        ]
          .filter(Boolean)
          .join(' ')
  return (
    <div role="group" aria-labelledby={headingId}>
      <div className="native-day flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <h3 id={headingId} className="text-foreground text-xs font-semibold">
          {t('table.group', {
            currency: group.currency,
            period: t(`periods.${group.period}`),
            basis: t(`scoped.${group.basis}`),
          })}
        </h3>
        <p className="tabular-nums">
          {spent}
          {group.plans.length > 1 ? (
            <span> · {t('table.independent', { count: group.plans.length })}</span>
          ) : null}
        </p>
      </div>
      <ul>
        {plans.map((budget) => (
          <BudgetRow
            key={budget.id}
            budget={budget}
            selected={selectedId === budget.id}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </div>
  )
}

export function BudgetTable({
  plans,
  sections,
  selectedId,
  onSelect,
  footer,
}: {
  /** Every listed plan, for the counts. */
  plans: readonly DisplayBudget[]
  /** The visible rows, grouped. */
  sections: readonly BudgetTableSection[]
  selectedId: string | null
  onSelect: (id: string) => void
  footer?: ReactNode
}) {
  const { t } = useTranslation('budgets')
  const titleId = useId()
  const counts = budgetUsageStatusCounts(plans)
  const summary = [
    t('visual.count', { count: counts.total }),
    counts.over > 0 ? t('visual.overCount', { count: counts.over }) : null,
    counts.tight > 0 ? t('visual.tightCount', { count: counts.tight }) : null,
    counts.unavailable > 0 ? t('visual.unavailableCount', { count: counts.unavailable }) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <section aria-labelledby={titleId} className="native-panel @container min-w-0 overflow-hidden">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-3.5">
        <h2 id={titleId} className="text-base font-semibold">
          {t('table.title')}
        </h2>
        <p className="text-muted-foreground text-xs">{summary}</p>
      </div>
      <details className="group min-w-0 px-4 pb-2" data-budget-independence="">
        <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-md text-xs font-medium focus-visible:ring-2 focus-visible:outline-none sm:min-h-8 [&::-webkit-details-marker]:hidden">
          <Info size={14} className="shrink-0" aria-hidden="true" />
          <span>{t('visual.independent')}</span>
          <span className="sr-only">{t('visual.independenceInfo')}</span>
        </summary>
        <div className="text-muted-foreground max-w-prose space-y-1 pb-1 text-xs leading-snug">
          <p>{t('scoped.budgetScope')}</p>
          <p>{t('scoped.nonAdditive')}</p>
          <p>{t('scoped.historyDefinition')}</p>
        </div>
      </details>
      {plans.length === 0 ? (
        <p className="text-muted-foreground border-border border-t px-4 py-6 text-sm">
          {t('visual.noPeriodMatch')}
        </p>
      ) : (
        <div className={cn('min-w-0 pb-1', TABLE_COLUMNS)}>
          <div className="native-table-head hidden @2xl:grid" aria-hidden="true">
            <span>{t('table.budget')}</span>
            <span>{t('table.used')}</span>
            <span className="text-right">{t('table.spent')}</span>
            <span className="hidden text-right @4xl:block">{t('table.limit')}</span>
            <span className="text-right">{t('table.left')}</span>
          </div>
          {sections.map((section) => (
            <BudgetSection
              key={`${section.group.currency}-${section.group.period}-${section.group.basis}-${section.group.window.start}`}
              section={section}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
      {footer}
    </section>
  )
}

export function BudgetTableSkeleton() {
  const { t } = useTranslation('common')
  return (
    <div role="status" aria-busy="true" className="flex min-w-0 flex-col gap-3">
      <span className="sr-only">{t('status.loading')}</span>
      <div className="native-panel h-[clamp(240px,calc(15vh+120px),340px)] min-w-0 overflow-hidden">
        <Skeleton className="h-[5.5rem] w-full rounded-none" />
      </div>
      <div className="native-panel min-w-0 px-4 py-3">
        <Skeleton className="mb-3 h-5 w-32" />
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="border-border grid min-h-[var(--row-height)] grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_6rem] items-center gap-4 border-t"
          >
            <Skeleton className="h-4 w-36 max-w-full" />
            <Skeleton className="h-1.5 w-full" />
            <Skeleton className="h-4 w-full" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function BudgetTableEmpty({ onAdd }: { onAdd: () => void }) {
  const { t } = useTranslation('budgets')
  return (
    <section className="native-panel flex min-w-0 flex-col items-center justify-center px-4 py-16 text-center">
      <PiggyBank size={32} className="text-muted-foreground mb-4" aria-hidden="true" />
      <h2 className="mb-2 text-lg font-semibold">{t('empty.title')}</h2>
      <p className="text-muted-foreground mb-5 max-w-sm text-sm">{t('empty.description')}</p>
      <Button type="button" className="min-h-11" onClick={onAdd}>
        <Plus size={16} aria-hidden="true" />
        {t('addBudget')}
      </Button>
    </section>
  )
}
