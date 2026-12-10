import { Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { KpiChart, type KpiTab } from '@/components/charts/kpi-chart'
import type { KpiFigure, KpiSeries } from '@/components/charts/kpi-chart-model'
import type { BudgetKpiModel, BudgetKpiValue } from '@/components/budgets/budget-kpi-model'
import { formatMoney } from '@/lib/money'
import { formatBudgetDateRange } from '@/components/budgets/budget-table-model'
import { formatLocale } from '@/lib/format-locale'

const DAY_MS = 86_400_000

export function BudgetKpi({
  model,
  mainCurrency,
}: {
  model: BudgetKpiModel
  mainCurrency: string | null
}) {
  const { t, i18n } = useTranslation('budgets')
  const locale = formatLocale(i18n)

  const figure = (value: BudgetKpiValue): KpiFigure =>
    value.status === 'amounts'
      ? value.amounts.length === 0
        ? { status: 'none' }
        : value
      : value.status === 'incomplete'
        ? { status: 'incomplete', reason: t('kpi.incomplete') }
        : {
            status: 'unavailable',
            reason: t(value.reason === 'separate' ? 'kpi.separateReason' : 'kpi.notComparable'),
          }

  const hasGuide = model.series.byCurrency.some((entry) => entry.guide?.length)
  const series: KpiSeries = {
    shape: 'cumulative',
    unit: 'money',
    state:
      model.series.status === 'ready'
        ? { status: 'ready' }
        : model.series.status === 'incomplete'
          ? { status: 'incomplete', reason: t('kpi.incomplete') }
          : { status: 'unavailable', reason: t('kpi.separateReason') },
    window: model.series.window,
    byCurrency: model.series.byCurrency,
    caption: t(hasGuide ? 'kpi.captionPace' : 'kpi.caption'),
    emptyText: t('kpi.empty'),
  }

  const window = model.series.window
  const range = window ? formatBudgetDateRange(window.start, window.end, locale) : null
  const single = model.limits?.length === 1 ? model.limits[0] : null
  const spentDetail = [
    single
      ? t('kpi.ofBudgeted', { amount: formatMoney(single.centavos, single.currency, locale) })
      : null,
    range,
  ]
    .filter(Boolean)
    .join(' · ')

  const daysLeft =
    window && model.planPeriodEnd
      ? Math.round(
          (Date.parse(`${model.planPeriodEnd}T00:00:00Z`) - Date.parse(`${window.end}T00:00:00Z`)) /
            DAY_MS
        )
      : null

  const over = model.over
  const overDetail =
    over.status === 'incomplete'
      ? null
      : over.n === 0
        ? t('kpi.withinLimits')
        : [
            ...over.plans.slice(0, 2).map((plan) =>
              t('kpi.overItem', {
                name: plan.name,
                amount: formatMoney(Math.abs(plan.remaining!), plan.currency, locale),
              })
            ),
            over.n > 2 ? t('kpi.more', { count: over.n - 2 }) : null,
          ]
            .filter(Boolean)
            .join(' · ')

  const tabs: KpiTab[] = [
    {
      id: 'spent',
      label: t('kpi.spent'),
      figure: figure(model.spent),
      detail: spentDetail || undefined,
      series,
    },
    ...(model.left
      ? [
          {
            id: 'left',
            label: t('kpi.left'),
            figure: figure(model.left),
            detail:
              daysLeft !== null && daysLeft > 0
                ? t('kpi.daysLeft', { count: daysLeft })
                : undefined,
            series,
          },
        ]
      : []),
    {
      id: 'over',
      label: t('kpi.over'),
      figure:
        over.status === 'incomplete'
          ? { status: 'incomplete', reason: t('kpi.overUnknown') }
          : { status: 'count', n: over.n, text: t('kpi.overUnit', { count: over.n }) },
      detail: overDetail ?? undefined,
      series,
    },
  ]

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <KpiChart label={t('kpi.label')} tabs={tabs} preferredCurrency={mainCurrency} />
      {model.separate.length > 0 ? (
        <p className="native-callout text-muted-foreground px-1" data-tone="neutral" role="note">
          <Info aria-hidden="true" />
          <span>{t('kpi.separate', { currencies: model.separate.join(', ') })}</span>
        </p>
      ) : null}
    </div>
  )
}
