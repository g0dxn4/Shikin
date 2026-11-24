import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import type { SummaryComposition, SummaryCompositionSegment } from './overview-summary-visual'
import { SummaryPanelLoading, SummarySupportPanel } from './summary-support'

const ASSET_GROUPS = [
  'cashAndBank',
  'investments',
  'cardCredit',
  'other',
] as const satisfies readonly (keyof SummaryComposition['assetGroups'])[]

export function OverviewBalanceSheet({
  composition,
  date,
  pending,
  unavailableMessage,
}: {
  composition: SummaryComposition | null
  date: string
  pending: boolean
  unavailableMessage?: string
}) {
  const { t, i18n } = useTranslation('dashboard')
  const locale = i18n.resolvedLanguage ?? i18n.language
  const asOf = t('overview.asOf', { date })

  return (
    <SummarySupportPanel
      headingId="overview-balance-sheet-heading"
      title={t('summarySupport.balance.title')}
      subtitle={asOf}
      metric={
        composition ? formatMoney(composition.netWorth, composition.currency, locale) : undefined
      }
      metricDetail={composition ? `${t('overview.netWorth')} · ${composition.currency}` : undefined}
      link={{ to: '/net-worth', label: t('summarySupport.balance.details') }}
    >
      {pending ? (
        <SummaryPanelLoading label={t('summarySupport.balance.loading')} />
      ) : !composition ? (
        <p className="text-warning text-sm" role="status">
          {unavailableMessage ?? t('overview.summaryCompositionUnproven')}
        </p>
      ) : composition.totalAssets === 0 && composition.liabilities === 0 ? (
        <p className="text-muted-foreground text-sm">{t('summarySupport.balance.empty')}</p>
      ) : (
        <ul className="min-w-0">
          {ASSET_GROUPS.map((group) => {
            const { amount, rows } = composition.assetGroups[group]
            return amount > 0 ? (
              <BalanceGroup
                key={group}
                label={t(`summarySupport.balance.groups.${group}`)}
                amount={amount}
                rows={rows}
                currency={composition.currency}
                locale={locale}
                asOf={asOf}
              />
            ) : null
          })}
          {composition.liabilities > 0 ? (
            <BalanceGroup
              label={t('summarySupport.balance.liabilities')}
              amount={-composition.liabilities}
              rows={composition.liabilityRows}
              currency={composition.currency}
              locale={locale}
              asOf={asOf}
            />
          ) : null}
        </ul>
      )}
    </SummarySupportPanel>
  )
}

function BalanceGroup({
  label,
  amount,
  rows,
  currency,
  locale,
  asOf,
}: {
  label: string
  amount: number
  rows: SummaryCompositionSegment[]
  currency: string
  locale: string
  asOf: string
}) {
  return (
    <li className="border-border min-w-0 border-b last:border-b-0">
      <Sheet>
        <SheetTrigger asChild>
          <button
            type="button"
            className="hover:bg-muted focus-visible:ring-ring flex min-h-11 w-full min-w-0 flex-wrap items-baseline gap-x-2 rounded-sm px-1 py-1 text-left text-sm focus-visible:ring-2 focus-visible:outline-none sm:min-h-9"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium wrap-anywhere">
              <ChevronRight
                aria-hidden="true"
                size={13}
                className="text-muted-foreground shrink-0"
              />
              {label}
            </span>{' '}
            <span
              className={cn(
                'ml-auto text-right font-medium whitespace-nowrap tabular-nums',
                amount < 0 && 'text-destructive'
              )}
            >
              {formatMoney(amount, currency, locale)}
            </span>
          </button>
        </SheetTrigger>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetTitle className="pr-8">{label}</SheetTitle>
          <SheetDescription className="mt-1">
            {asOf} · {currency}
          </SheetDescription>
          <BalanceGroupRows rows={rows} currency={currency} locale={locale} debt={amount < 0} />
        </SheetContent>
      </Sheet>
    </li>
  )
}

function BalanceGroupRows({
  rows,
  currency,
  locale,
  debt,
}: {
  rows: SummaryCompositionSegment[]
  currency: string
  locale: string
  debt: boolean
}) {
  const { t } = useTranslation('dashboard')

  return (
    <ul className="mt-4">
      {rows.map((row) => (
        <li className="border-border border-b" key={row.id}>
          <Link
            to={
              row.kind === 'holdings'
                ? '/investments'
                : `/accounts?account=${encodeURIComponent(row.id)}`
            }
            className="hover:bg-muted focus-visible:ring-ring flex min-h-11 flex-wrap items-baseline gap-x-3 rounded-sm px-1 py-2 text-sm focus-visible:ring-2 focus-visible:outline-none"
          >
            <span className="min-w-0 wrap-anywhere">
              {row.kind === 'holdings' ? t('overview.summaryHoldings') : row.name}
            </span>{' '}
            <span className="ml-auto whitespace-nowrap tabular-nums">
              {formatMoney(debt && row.amount > 0 ? -row.amount : row.amount, currency, locale)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
