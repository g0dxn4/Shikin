import dayjs from 'dayjs'
import { useTranslation } from 'react-i18next'
import { KpiChart, type KpiTab } from '@/components/charts/kpi-chart'
import type { KpiFigure, KpiSeries } from '@/components/charts/kpi-chart-model'
import {
  ACCOUNT_GROUPS,
  accountGroupSeries,
  groupAccountsByKind,
  nativeGroupTotals,
} from '@/components/accounts/account-groups'
import {
  ACCOUNT_HISTORY_RANGES,
  type AccountHistoryRange,
} from '@/components/accounts/account-history-batch'
import type { AccountHistoryBatch } from '@/components/accounts/use-account-history-batch'
import { useCurrencyStore } from '@/stores/currency-store'
import type { Account } from '@/types/database'

interface AccountsKpiProps {
  /** Open accounts only; archived balances are not part of a group total. */
  accounts: readonly Account[]
  history: AccountHistoryBatch
  range: AccountHistoryRange
  onRangeChange: (range: AccountHistoryRange) => void
}

/**
 * One tab per account group with its current native totals and recorded balance history.
 * Groups and currencies are never added together or converted.
 */
export function AccountsKpi({ accounts, history, range, onRangeChange }: AccountsKpiProps) {
  const { t } = useTranslation('accounts')
  const mainCurrency = useCurrencyStore((state) => state.mainCurrency)
  const today = dayjs().format('YYYY-MM-DD')
  const groups = groupAccountsByKind(accounts)

  const tabs: KpiTab[] = ACCOUNT_GROUPS.filter((kind) => groups[kind].length > 0).map((kind) => {
    const members = groups[kind]
    const label = t(`groups.${kind}`)
    const totals = nativeGroupTotals(members)
    const figure: KpiFigure =
      totals === null
        ? { status: 'unavailable', reason: t('kpi.totalUnavailable') }
        : { status: 'amounts', amounts: totals }
    const plotted = accountGroupSeries(members, history, today)
    let state: KpiSeries['state'] = { status: 'ready' }
    if (plotted.status === 'loading') state = { status: 'loading' }
    else if (plotted.status === 'unavailable') {
      state = { status: 'unavailable', reason: t('kpi.historyUnavailable') }
    } else if (plotted.byCurrency.length === 0 && plotted.incomplete.length > 0) {
      state = {
        status: 'incomplete',
        reason: t('kpi.historyIncomplete', { currencies: plotted.incomplete.join(', ') }),
      }
    }
    const partlyIncomplete =
      plotted.status === 'ready' && plotted.byCurrency.length > 0 && plotted.incomplete.length > 0
    const count = t('groups.count', { count: members.length })
    return {
      id: kind,
      label,
      figure,
      detail: partlyIncomplete
        ? `${count} · ${t('kpi.historyIncompleteShort', { currencies: plotted.incomplete.join(', ') })}`
        : count,
      series: {
        shape: 'balance',
        unit: 'money',
        state,
        window: plotted.status === 'ready' ? plotted.window : undefined,
        byCurrency: plotted.status === 'ready' ? plotted.byCurrency : [],
        caption: t('kpi.caption', { group: label }),
        emptyText: t('kpi.empty'),
      },
    }
  })

  if (tabs.length === 0) return null

  return (
    <KpiChart
      label={t('kpi.label')}
      tabs={tabs}
      preferredCurrency={mainCurrency || null}
      range={{
        options: ACCOUNT_HISTORY_RANGES.map((value) => ({ value, label: t(`range.${value}`) })),
        value: range,
        onChange: onRangeChange,
        label: t('range.label'),
      }}
    />
  )
}
