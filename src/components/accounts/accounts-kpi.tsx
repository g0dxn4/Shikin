import dayjs from 'dayjs'
import { useTranslation } from 'react-i18next'
import { KpiChart, type KpiTab } from '@/components/charts/kpi-chart'
import type { KpiSeries } from '@/components/charts/kpi-chart-model'
import {
  ACCOUNT_GROUPS,
  accountGroupSeries,
  groupAccountsByKind,
  type AccountGroupKind,
} from '@/components/accounts/account-groups'
import {
  ACCOUNT_HISTORY_RANGES,
  type AccountHistoryRange,
} from '@/components/accounts/account-history-batch'
import type { AccountHistoryBatch } from '@/components/accounts/use-account-history-batch'
import type { AccountGroupView } from '@/components/accounts/use-account-group-views'
import { useCurrencyStore } from '@/stores/currency-store'
import type { Account } from '@/types/database'

interface AccountsKpiProps {
  /** Open accounts only; archived balances are not part of a group total. */
  accounts: readonly Account[]
  /** Each group's worth, shared with the table's group totals. */
  views: Record<AccountGroupKind, AccountGroupView>
  history: AccountHistoryBatch
  range: AccountHistoryRange
  onRangeChange: (range: AccountHistoryRange) => void
}

const INCOMPLETE_REASONS = ['coverage', 'invalid', 'overflow'] as const

/** A missing opening balance, an unreadable record and an inexact total each say what happened. */
const INCOMPLETE_KEYS = {
  coverage: { long: 'kpi.historyIncomplete', short: 'kpi.historyIncompleteShort' },
  invalid: { long: 'kpi.historyInvalid', short: 'kpi.historyInvalidShort' },
  overflow: { long: 'kpi.historyOverflow', short: 'kpi.historyOverflowShort' },
} as const

/**
 * One tab per account group with what it is worth per native currency (holdings included, as in
 * Net worth) and its recorded account balance history. Groups and currencies are never added
 * together or converted.
 */
export function AccountsKpi({ accounts, views, history, range, onRangeChange }: AccountsKpiProps) {
  const { t } = useTranslation('accounts')
  const mainCurrency = useCurrencyStore((state) => state.mainCurrency)
  const today = dayjs().format('YYYY-MM-DD')
  const groups = groupAccountsByKind(accounts)

  const shown = ACCOUNT_GROUPS.filter(
    (kind) => groups[kind].length > 0 || views[kind].holdsHoldings
  )
  const tabs: KpiTab[] = shown.map((kind) => {
    const members = groups[kind]
    const view = views[kind]
    const label = t(`groups.${kind}`)
    const plotted = accountGroupSeries(members, history, today)
    // One sentence per reason, each naming its currencies.
    const incompleteText = (form: 'long' | 'short') =>
      INCOMPLETE_REASONS.map((reason) => {
        if (plotted.status !== 'ready') return ''
        const currencies = plotted.incomplete
          .filter((entry) => entry.reason === reason)
          .map((entry) => entry.currency)
        if (currencies.length === 0) return ''
        return t(INCOMPLETE_KEYS[reason][form], { currencies: currencies.join(', ') })
      })
        .filter(Boolean)
        .join(form === 'short' ? ' · ' : ' ')
    let state: KpiSeries['state'] = { status: 'ready' }
    if (plotted.status === 'loading') state = { status: 'loading' }
    else if (plotted.status === 'unavailable') {
      state = { status: 'unavailable', reason: t('kpi.historyUnavailable') }
    } else if (plotted.byCurrency.length === 0 && plotted.incomplete.length > 0) {
      state = { status: 'incomplete', reason: incompleteText('long') }
    }
    const partlyIncomplete =
      plotted.status === 'ready' && plotted.byCurrency.length > 0 && plotted.incomplete.length > 0
    const count = t('groups.count', { count: members.length })
    return {
      id: kind,
      label,
      figure: view.figure,
      detail: [count, view.holdingsNote, partlyIncomplete ? incompleteText('short') : null]
        .filter(Boolean)
        .join(' · '),
      series: {
        shape: 'balance',
        unit: 'money',
        state,
        window: plotted.status === 'ready' ? plotted.window : undefined,
        byCurrency: plotted.status === 'ready' ? plotted.byCurrency : [],
        // The plot is recorded balances only; with holdings counted, it is not the figure's history.
        caption: t(view.holdsHoldings ? 'kpi.captionWithoutHoldings' : 'kpi.caption', {
          group: label,
        }),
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
