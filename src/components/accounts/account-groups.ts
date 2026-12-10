import {
  calculateOwnershipValuation,
  type HoldingValuationInput,
  type OwnershipValuationResult,
} from '@shikin/finance-core/valuation'
import { accountGroupHistory } from '@/lib/account-group-history'
import { valuationAccountInput } from '@/lib/valuation-read'
import type { KpiAmount, KpiCurrencySeries } from '@/components/charts/kpi-chart-model'
import type { AccountHistoryBatch } from '@/components/accounts/use-account-history-batch'
import type { AccountHistoryPoint } from '@/components/accounts/account-history-batch'
import type { Account } from '@/types/database'

/** Table and KPI order. Groups are never added together: each has its own tab and totals. */
export const ACCOUNT_GROUPS = ['bank', 'investments', 'cards'] as const
export type AccountGroupKind = (typeof ACCOUNT_GROUPS)[number]

type GroupedAccount = Pick<Account, 'id' | 'type' | 'currency' | 'balance'>
type ValuedAccount = GroupedAccount & Pick<Account, 'name' | 'valuation_mode' | 'account_mode'>

export function accountGroupOf(account: Pick<Account, 'type'>): AccountGroupKind {
  if (account.type === 'credit_card') return 'cards'
  if (account.type === 'investment' || account.type === 'crypto') return 'investments'
  return 'bank'
}

export function groupAccountsByKind<T extends Pick<Account, 'type'>>(
  accounts: readonly T[]
): Record<AccountGroupKind, T[]> {
  const groups: Record<AccountGroupKind, T[]> = { bank: [], investments: [], cards: [] }
  for (const account of accounts) groups[accountGroupOf(account)].push(account)
  return groups
}

export type AccountGroupValue =
  | { status: 'loading' }
  /** An account has no currency, or a balance or total is not safe integer centavos. */
  | { status: 'unavailable'; reason: 'invalid' | 'holdings_unreadable' }
  /** Holdings counted in the group have no price, so their value is unknown. */
  | { status: 'unavailable'; reason: 'price_missing'; holdingIds: string[] }
  /** An account holds holdings but does not say whether its balance already includes them. */
  | { status: 'unavailable'; reason: 'ownership_unresolved'; accountIds: string[] }
  | {
      status: 'ready'
      /** Per native currency, sorted by code. Never converted. */
      amounts: KpiAmount[]
      /** Holdings in the group's accounts plus, for investments, holdings without an account. */
      holdingCount: number
      unlinkedHoldingCount: number
    }

/**
 * What each group of open accounts is worth, per native currency, by the ownership valuation Net
 * worth uses: a `cash_plus_holdings` account adds its holdings to its balance, a
 * `portfolio_snapshot` balance already holds them, and an `unresolved` account with holdings
 * leaves the total unknown. Holdings without an account count under investments. A missing
 * price leaves the total unknown, never a partial sum.
 */
export function accountGroupValues(
  accounts: readonly ValuedAccount[],
  holdings: readonly HoldingValuationInput[] | 'loading' | 'unreadable'
): Record<AccountGroupKind, AccountGroupValue> {
  const groups = groupAccountsByKind(accounts)
  const value = (kind: AccountGroupKind): AccountGroupValue => {
    if (holdings === 'loading') return { status: 'loading' }
    if (holdings === 'unreadable') return { status: 'unavailable', reason: 'holdings_unreadable' }
    const members = groups[kind]
    const ids = new Set(members.map((account) => account.id))
    const owned = holdings.filter((holding) =>
      holding.accountId === null ? kind === 'investments' : ids.has(holding.accountId)
    )
    if (members.some((account) => !(account.currency ?? '').trim())) {
      return { status: 'unavailable', reason: 'invalid' }
    }
    const probe = members[0]?.currency ?? owned[0]?.costCurrency
    if (!probe) {
      return { status: 'ready', amounts: [], holdingCount: 0, unlinkedHoldingCount: 0 }
    }
    let valuation: OwnershipValuationResult
    try {
      // Native totals do not depend on the target, so any group currency serves; nothing converts.
      valuation = calculateOwnershipValuation({
        targetCurrency: probe,
        accounts: members.map(valuationAccountInput),
        holdings: owned,
      })
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) {
        return { status: 'unavailable', reason: 'invalid' }
      }
      throw error
    }
    if (valuation.unresolvedAccountIds.length > 0) {
      return {
        status: 'unavailable',
        reason: 'ownership_unresolved',
        accountIds: valuation.unresolvedAccountIds,
      }
    }
    const unpriced = valuation.holdings
      .filter((holding) => holding.included && holding.valueCentavos === null)
      .map((holding) => holding.id)
    if (unpriced.length > 0) {
      return { status: 'unavailable', reason: 'price_missing', holdingIds: unpriced }
    }
    return {
      status: 'ready',
      amounts: valuation.nativeTotals.map((total) => ({
        currency: total.currency,
        centavos: total.netWorthCentavos,
      })),
      holdingCount: owned.length,
      unlinkedHoldingCount: owned.filter((holding) => holding.accountId === null).length,
    }
  }
  return { bank: value('bank'), investments: value('investments'), cards: value('cards') }
}

export type AccountGroupSeries =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | {
      status: 'ready'
      window: { start: string; end: string }
      /** Currencies whose every account has opening evidence at the window start. */
      byCurrency: KpiCurrencySeries[]
      /**
       * Currencies left out of the plot and why: an account lacks a recorded balance at the start
       * (`coverage`), has an unreadable record (`invalid`), or the total is not exact (`overflow`).
       */
      incomplete: { currency: string; reason: 'coverage' | 'invalid' | 'overflow' }[]
    }

/**
 * Recorded group balance per currency over the batch window, stepping only on recorded dates.
 * The batch carries in each account's latest record before the window; an account without one
 * makes its currency incomplete. Live balances never fill a gap.
 */
export function accountGroupSeries(
  accounts: readonly GroupedAccount[],
  batch: Pick<AccountHistoryBatch, 'status' | 'series' | 'windowStart'>,
  today: string
): AccountGroupSeries {
  if (batch.status === 'error') return { status: 'unavailable' }
  if (batch.windowStart === null) return { status: 'loading' }
  const window = { start: batch.windowStart, end: today }
  if (window.end < window.start) return { status: 'unavailable' }
  const byCurrency: KpiCurrencySeries[] = []
  const incomplete: { currency: string; reason: 'coverage' | 'invalid' | 'overflow' }[] = []
  const history = accountGroupHistory(
    accounts.map((account) => ({
      id: account.id,
      currency: (account.currency ?? '').trim().toUpperCase(),
    })),
    batch.series,
    window
  )
  for (const entry of history) {
    if (!entry.currency) return { status: 'unavailable' }
    if (entry.complete) byCurrency.push({ currency: entry.currency, points: entry.points })
    else incomplete.push({ currency: entry.currency, reason: entry.reason })
  }
  return { status: 'ready', window, byCurrency, incomplete }
}

/** The latest recorded balance on or before `today`, if any. */
export function latestRecord(
  points: readonly AccountHistoryPoint[] | undefined,
  today: string
): AccountHistoryPoint | null {
  if (!points) return null
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (points[index].date <= today) return points[index]
  }
  return null
}
