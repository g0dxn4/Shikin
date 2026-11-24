import { useTranslation } from 'react-i18next'
import { formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import type { SummaryComposition } from './overview-summary-visual'
import { SummaryPanelLoading, SummarySupportPanel } from './summary-support'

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
      subtitle={composition ? `${asOf} · ${composition.currency}` : asOf}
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
        <dl>
          <BalanceRow
            label={t('overview.summaryAssets')}
            value={formatMoney(composition.totalAssets, composition.currency, locale)}
          />
          {Object.entries(composition.assetGroups).map(([group, amount]) =>
            amount > 0 ? (
              <BalanceRow
                key={group}
                label={t(`summarySupport.balance.groups.${group}`)}
                value={formatMoney(amount, composition.currency, locale)}
                detail
              />
            ) : null
          )}
          <BalanceRow
            label={t('summarySupport.balance.liabilities')}
            value={formatMoney(composition.liabilities, composition.currency, locale)}
          />
          {Object.entries(composition.liabilityGroups).map(([group, amount]) =>
            amount > 0 ? (
              <BalanceRow
                key={group}
                label={t(`summarySupport.balance.debtGroups.${group}`)}
                value={formatMoney(amount, composition.currency, locale)}
                detail
              />
            ) : null
          )}
        </dl>
      )}
    </SummarySupportPanel>
  )
}

function BalanceRow({ label, value, detail }: { label: string; value: string; detail?: boolean }) {
  return (
    <div className="border-border flex min-h-8 min-w-0 items-baseline justify-between gap-2 border-b py-1.5 last:border-b-0">
      <dt
        className={cn(
          'min-w-0 text-sm wrap-anywhere',
          detail ? 'text-muted-foreground pl-2' : 'font-semibold'
        )}
      >
        {label}
      </dt>
      <dd className="max-w-[55%] min-w-0 text-right text-sm font-medium wrap-anywhere tabular-nums">
        {value}
      </dd>
    </div>
  )
}
