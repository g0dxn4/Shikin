import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { formatMoney } from '@/lib/money'
import { buildTransactionsHref } from '@/lib/transaction-query-href'
import type { CategoryBreakdownItem } from '@/lib/dashboard-analytics'
import { SummaryPanelLoading, SummarySupportPanel } from './summary-support'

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
  unavailable = false,
  unavailableMessage,
}: OverviewCategoriesProps) {
  const { t, i18n } = useTranslation('dashboard')
  const [showAll, setShowAll] = useState(false)
  const locale = i18n.resolvedLanguage ?? i18n.language
  const sorted = useMemo(() => [...items].sort((a, b) => b.amount - a.amount), [items])
  const visible = showAll ? sorted : sorted.slice(0, PREVIEW_COUNT)
  const remaining =
    visible.length < items.length ? total - visible.reduce((sum, item) => sum + item.amount, 0) : 0

  return (
    <SummarySupportPanel
      headingId="overview-categories-heading"
      title={t('summarySupport.outflows.title')}
      subtitle={
        !unavailable && !loading && displayCurrency
          ? t('summarySupport.outflows.coverage', { month: monthLabel, currency: displayCurrency })
          : monthLabel
      }
      link={{ to: '/reports', label: t('summarySupport.outflows.details') }}
    >
      {loading ? (
        <SummaryPanelLoading label={t('analytics.loadingSplits')} />
      ) : unavailable ? (
        <p className="text-warning text-sm" role="status">
          {unavailableMessage ?? t('analytics.noEligibleData')}
        </p>
      ) : total <= 0 || items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('analytics.noEligibleData')}</p>
      ) : (
        <>
          <p className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="text-muted-foreground text-xs font-medium">
              {t('summarySupport.outflows.spent')}
            </span>
            <strong className="min-w-0 text-base font-semibold wrap-anywhere tabular-nums">
              {formatMoney(total, displayCurrency, locale)}
            </strong>
          </p>
          <div className="@container/outflows min-w-0">
            <div className="grid min-w-0 items-center gap-2 @min-[16rem]/outflows:grid-cols-[3.5rem_minmax(0,1fr)] @min-[22rem]/outflows:grid-cols-[5rem_minmax(0,1fr)]">
              <CategoryRing
                items={visible}
                remaining={remaining}
                total={total}
                label={t('summarySupport.outflows.chart')}
              />
              <ul className="min-w-0">
                {visible.map((item) => (
                  <li key={item.categoryId} className="border-border border-b last:border-b-0">
                    <Link
                      to={buildTransactionsHref({
                        type: 'expense',
                        categoryId: item.categoryId,
                        dateFrom,
                        dateTo,
                      })}
                      className="hover:bg-muted focus-visible:ring-ring flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md px-1 py-1 text-sm focus-visible:ring-2 focus-visible:outline-none sm:min-h-8"
                    >
                      <CategoryLegendLabel color={item.color}>
                        {item.deleted
                          ? t('analytics.deletedCategory')
                          : item.categoryId === 'uncategorized'
                            ? t('analytics.uncategorized')
                            : item.name}
                      </CategoryLegendLabel>
                      <CategoryLegendAmount
                        value={formatMoney(item.amount, displayCurrency, locale)}
                      />
                    </Link>
                  </li>
                ))}
                {remaining > 0 ? (
                  <li className="text-muted-foreground flex min-h-8 min-w-0 items-center justify-between gap-2 px-1 py-1 text-sm">
                    <CategoryLegendLabel color={REMAINING_COLOR}>
                      {t('summarySupport.outflows.remaining')}
                    </CategoryLegendLabel>
                    <CategoryLegendAmount value={formatMoney(remaining, displayCurrency, locale)} />
                  </li>
                ) : null}
              </ul>
            </div>
          </div>
          {items.length > PREVIEW_COUNT ? (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2">
              <span className="text-muted-foreground text-xs">
                {t('summarySupport.outflows.preview', {
                  shown: visible.length,
                  total: items.length,
                })}
              </span>
              <button
                type="button"
                className="text-accent focus-visible:ring-ring min-h-11 rounded-sm text-xs font-semibold underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none sm:min-h-8"
                aria-expanded={showAll}
                onClick={() => setShowAll((value) => !value)}
              >
                {showAll ? t('overview.showFewerCategories') : t('overview.showAllCategories')}
              </button>
            </div>
          ) : null}
        </>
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
  return (
    <svg
      viewBox="0 0 100 100"
      role="img"
      aria-label={label}
      className="size-12 -rotate-90 @min-[16rem]/outflows:size-14 @min-[22rem]/outflows:size-20"
      fill="none"
      strokeWidth={13}
    >
      {items.map((item) => {
        const share = (item.amount / total) * 100
        const offset = -position
        position += share
        return (
          <circle
            key={item.categoryId}
            cx={50}
            cy={50}
            r={42}
            pathLength={100}
            stroke={item.color ?? 'var(--color-chart-3)'}
            strokeDasharray={`${share} 100`}
            strokeDashoffset={offset}
          />
        )
      })}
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
    <span className="max-w-[58%] min-w-0 text-right font-medium wrap-anywhere tabular-nums">
      {value}
    </span>
  )
}
