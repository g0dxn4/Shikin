import { accountGroupHistory } from '@/lib/account-group-history'
import type { KpiAmount, KpiCurrencySeries } from '@/components/charts/kpi-chart-model'
import type { AccountHistoryBatch } from '@/components/accounts/use-account-history-batch'
import type { AccountHistoryPoint } from '@/components/accounts/account-history-batch'
import type { Account } from '@/types/database'

/** Table and KPI order. Groups are never added together: each has its own tab and totals. */
export const ACCOUNT_GROUPS = ['bank', 'investments', 'cards'] as const
export type AccountGroupKind = (typeof ACCOUNT_GROUPS)[number]

type GroupedAccount = Pick<Account, 'id' | 'type' | 'currency' | 'balance'>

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

/**
 * Current balances summed per native currency, sorted by code. Never converted. Null when an
 * account has no currency or a balance or total is not safe integer centavos: the caller shows
 * the total as unavailable, never a partial sum.
 */
export function nativeGroupTotals(accounts: readonly GroupedAccount[]): KpiAmount[] | null {
  const totals = new Map<string, number>()
  for (const account of accounts) {
    const currency = (account.currency ?? '').trim().toUpperCase()
    if (!currency || !Number.isSafeInteger(account.balance)) return null
    const next = (totals.get(currency) ?? 0) + account.balance
    if (!Number.isSafeInteger(next)) return null
    totals.set(currency, next)
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, centavos]) => ({ currency, centavos }))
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
