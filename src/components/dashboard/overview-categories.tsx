import { useMemo, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { formatMoney } from '@/lib/money'
import { buildTransactionsHref, isRealCategoryId } from '@/lib/transaction-query-href'
import type { CategoryBreakdownItem } from '@/lib/dashboard-analytics'
import { SummaryPanelLoading, SummarySupportPanel } from './summary-support'
import { numberFormat, formatLocale } from '@/lib/format-locale'

const PREVIEW_COUNT = 4
const REMAINING_COLOR = 'var(--color-muted-foreground)'

interface OverviewCategoriesProps {
  items: CategoryBreakdownItem[]
  total: number
  displayCurrency: string
  monthLabel: string
  dateFrom: string
  dateTo: string
  loading?: boolean
  /** The figures shown come from an earlier read while a fresh one is in flight. */
  refreshing?: boolean
  unavailable?: boolean
  unavailableMessage?: string
}

export function OverviewCategories({
  items,
  total,
  displayCurrency,
  monthLabel,
  dateFrom,
  dateTo,
  loading = false,
  refreshing = false,
  unavailable = false,
  unavailableMessage,
}: OverviewCategoriesProps) {
  const { t, i18n } = useTranslation('dashboard')
  const locale = formatLocale(i18n)
  const sorted = useMemo(() => [...items].sort((a, b) => b.amount - a.amount), [items])
  const hasMore = sorted.length > PREVIEW_COUNT
  const visible = hasMore ? sorted.slice(0, PREVIEW_COUNT - 1) : sorted
  const remaining = hasMore ? total - visible.reduce((sum, item) => sum + item.amount, 0) : 0
  const complete = !unavailable && !loading && Boolean(displayCurrency)
  const hasExpenses = complete && total > 0 && items.length > 0

  return (
    <SummarySupportPanel
      headingId="overview-categories-heading"
      title={t('summarySupport.outflows.title')}
      subtitle={monthLabel}
      metric={hasExpenses ? formatMoney(total, displayCurrency, locale) : undefined}
      metricDetail={
        hasExpenses ? t('summarySupport.outflows.spent', { currency: displayCurrency }) : undefined
      }
      link={{ to: '/reports', label: t('summarySupport.outflows.details') }}
      busy={loading}
      refreshing={refreshing && !loading}
      footerAction={
        hasExpenses ? (
          <Sheet>
            <SheetTrigger asChild>
              <button
                type="button"
                className="text-accent focus-visible:ring-ring min-h-11 rounded-sm text-xs font-semibold underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none sm:min-h-8"
              >
                {t('overview.showAllCategories')}
              </button>
            </SheetTrigger>
            <SheetContent className="w-full overflow-y-auto sm:max-w-md">
              <SheetTitle className="pr-8">{t('summarySupport.outflows.chart')}</SheetTitle>
              <SheetDescription className="mt-1">
                {t('summarySupport.outflows.coverage', {
                  month: monthLabel,
                  currency: displayCurrency,
                })}
              </SheetDescription>
              <div className="mt-4">
                <CategoryLegend
                  items={sorted}
                  currency={displayCurrency}
                  locale={locale}
                  dateFrom={dateFrom}
                  dateTo={dateTo}
                  showShare
                />
              </div>
            </SheetContent>
          </Sheet>
        ) : null
      }
    >
      {loading ? (
        <SummaryPanelLoading label={t('analytics.loadingSplits')} />
      ) : unavailable ? (
        <p className="text-warning text-sm" role="status">
          {unavailableMessage ?? t('analytics.noEligibleData')}
        </p>
      ) : !hasExpenses ? (
        <p className="text-muted-foreground text-sm">{t('analytics.noEligibleData')}</p>
      ) : (
        <div className="@container/outflows min-w-0">
          <div className="grid min-w-0 items-center gap-2 @min-[17rem]/outflows:grid-cols-[3.5rem_minmax(0,1fr)] @min-[22rem]/outflows:grid-cols-[5rem_minmax(0,1fr)]">
            <CategoryRing
              items={visible}
              remaining={remaining}
              total={total}
              label={t('summarySupport.outflows.chart')}
            />
            <CategoryLegend
              items={visible}
              currency={displayCurrency}
              locale={locale}
              dateFrom={dateFrom}
              dateTo={dateTo}
            >
              {remaining > 0 ? (
                <li className="text-muted-foreground flex min-h-9 min-w-0 flex-wrap items-baseline gap-x-2 px-1 py-2 text-sm">
                  <CategoryLegendLabel color={REMAINING_COLOR}>
                    {t('summarySupport.outflows.remaining')}
                  </CategoryLegendLabel>
                  <CategoryLegendAmount value={formatMoney(remaining, displayCurrency, locale)} />
                </li>
              ) : null}
            </CategoryLegend>
          </div>
        </div>
      )}
    </SummarySupportPanel>
  )
}

function CategoryRing({
  items,
  remaining,
  total,
  label,
}: {
  items: CategoryBreakdownItem[]
  remaining: number
  total: number
  label: string
}) {
  let position = 0
  const circles = []
  for (const item of items) {
    const share = (item.amount / total) * 100
    circles.push(
      <circle
        key={item.categoryId}
        cx={50}
        cy={50}
        r={42}
        pathLength={100}
        stroke={item.color ?? 'var(--color-chart-3)'}
        strokeDasharray={`${share} 100`}
        strokeDashoffset={-position}
      />
    )
    position += share
  }
  return (
    <svg
      viewBox="0 0 100 100"
      role="img"
      aria-label={label}
      className="size-12 -rotate-90 @min-[17rem]/outflows:size-14 @min-[22rem]/outflows:size-20"
      fill="none"
      strokeWidth={13}
    >
      {circles}
      {remaining > 0 ? (
        <circle
          cx={50}
          cy={50}
          r={42}
          pathLength={100}
          stroke={REMAINING_COLOR}
          strokeDasharray={`${(remaining / total) * 100} 100`}
          strokeDashoffset={-position}
        />
      ) : null}
    </svg>
  )
}

function CategoryLegend({
  items,
  currency,
  locale,
  dateFrom,
  dateTo,
  showShare = false,
  children,
}: {
  items: CategoryBreakdownItem[]
  currency: string
  locale: string
  dateFrom: string
  dateTo: string
  showShare?: boolean
  children?: ReactNode
}) {
  const percentage = showShare
    ? numberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
    : null

  return (
    <ul className="min-w-0">
      {items.map((item) => (
        <CategoryLegendRow
          key={item.categoryId}
          item={item}
          value={formatMoney(item.amount, currency, locale)}
          share={percentage?.format(item.percent / 100)}
          dateFrom={dateFrom}
          dateTo={dateTo}
        />
      ))}
      {children}
    </ul>
  )
}

function CategoryLegendRow({
  item,
  value,
  share,
  dateFrom,
  dateTo,
}: {
  item: CategoryBreakdownItem
  value: string
  share?: string
  dateFrom: string
  dateTo: string
}) {
  const { t } = useTranslation('dashboard')
  const rowClass =
    'flex min-h-11 min-w-0 flex-wrap items-baseline gap-x-2 rounded-sm px-1 py-2 text-sm sm:min-h-9'
  const content = (
    <>
      <CategoryLegendLabel color={item.color}>
        {item.deleted
          ? t('analytics.deletedCategory')
          : item.categoryId === 'uncategorized'
            ? t('analytics.uncategorized')
            : item.name}
      </CategoryLegendLabel>{' '}
      <CategoryLegendAmount value={value} />
      {share ? (
        <span className="text-muted-foreground text-xs whitespace-nowrap"> · {share}</span>
      ) : null}
    </>
  )
  return (
    <li className="border-border border-b last:border-b-0">
      {isRealCategoryId(item.categoryId) ? (
        <Link
          to={buildTransactionsHref({
            type: 'expense',
            categoryId: item.categoryId,
            dateFrom,
            dateTo,
          })}
          className={`${rowClass} hover:bg-muted focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none`}
        >
          {content}
        </Link>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </li>
  )
}

function CategoryLegendLabel({ color, children }: { color: string | null; children: string }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 wrap-anywhere">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: color ?? 'var(--color-chart-3)' }}
      />
      <span className="min-w-0">{children}</span>
    </span>
  )
}

function CategoryLegendAmount({ value }: { value: string }) {
  return (
    <span className="ml-auto text-right font-medium whitespace-nowrap tabular-nums">{value}</span>
  )
}
