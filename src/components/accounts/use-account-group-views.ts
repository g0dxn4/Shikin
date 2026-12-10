import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  accountGroupValues,
  type AccountGroupKind,
  type AccountGroupValue,
} from '@/components/accounts/account-groups'
import type { KpiFigure } from '@/components/charts/kpi-chart-model'
import { useInvestmentStore } from '@/stores/investment-store'
import type { Account } from '@/types/database'

export interface AccountGroupView {
  /** The group's worth per currency, a first-load placeholder, or "—" with the reason. */
  readonly figure: KpiFigure
  /** "includes holdings · 1 holding without an account"; null when the group holds none. */
  readonly holdingsNote: string | null
  /** The group's worth counts holdings, so recorded balances alone are not its history. */
  readonly holdsHoldings: boolean
}

/**
 * One valuation per account group for the KPI tabs and the table's group totals, so the two
 * never disagree. Re-reads keep the last holdings on screen; only the first read shows the
 * placeholder.
 */
export function useAccountGroupViews(
  accounts: readonly Account[]
): Record<AccountGroupKind, AccountGroupView> {
  const { t, i18n } = useTranslation('accounts')
  const investments = useInvestmentStore((state) => state.investments)
  const valuationInputs = useInvestmentStore((state) => state.valuationInputs)
  const loaded = useInvestmentStore((state) => state.loaded)
  return useMemo(() => {
    const values = accountGroupValues(
      accounts,
      valuationInputs ?? (loaded ? 'unreadable' : 'loading')
    )
    const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' })
    const reasonText = (value: Extract<AccountGroupValue, { status: 'unavailable' }>) => {
      switch (value.reason) {
        case 'price_missing':
          return t('kpi.priceMissing', {
            holdings: list.format(
              value.holdingIds.map(
                (id) => investments.find((holding) => holding.id === id)?.symbol ?? id
              )
            ),
          })
        case 'ownership_unresolved':
          return t('kpi.ownershipUnresolved', {
            accounts: list.format(
              value.accountIds.map(
                (id) => accounts.find((account) => account.id === id)?.name ?? id
              )
            ),
          })
        case 'holdings_unreadable':
          return t('kpi.holdingsUnreadable')
        case 'invalid':
          return t('kpi.totalUnavailable')
      }
    }
    const view = (kind: AccountGroupKind): AccountGroupView => {
      const value = values[kind]
      if (value.status === 'loading') {
        return { figure: { status: 'loading' }, holdingsNote: null, holdsHoldings: false }
      }
      if (value.status === 'unavailable') {
        return {
          figure: { status: 'unavailable', reason: reasonText(value) },
          holdingsNote: null,
          holdsHoldings:
            value.reason === 'price_missing' || value.reason === 'ownership_unresolved',
        }
      }
      const notes = [
        value.holdingCount > 0 ? t('groups.includesHoldings') : null,
        value.unlinkedHoldingCount > 0
          ? t('groups.unlinkedHoldings', { count: value.unlinkedHoldingCount })
          : null,
      ].filter(Boolean)
      return {
        figure: { status: 'amounts', amounts: value.amounts },
        holdingsNote: notes.length > 0 ? notes.join(' · ') : null,
        holdsHoldings: value.holdingCount > 0,
      }
    }
    return { bank: view('bank'), investments: view('investments'), cards: view('cards') }
  }, [accounts, investments, valuationInputs, loaded, t, i18n.language])
}
