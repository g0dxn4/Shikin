import type { DatedCentavos } from './scoped-report-series'

type GroupAccount = { id: string; currency: string }
type HistoryPoint = { date: string; balance: number }
type HistoryWindow = { start: string; end: string }

type AccountGroupHistory = { currency: string } & (
  | { complete: true; points: DatedCentavos[] }
  | { complete: false; reason: 'coverage' | 'invalid' | 'overflow' }
)

function currencyHistory(
  currency: string,
  accounts: readonly GroupAccount[],
  history: ReadonlyMap<string, readonly HistoryPoint[]>,
  { start, end }: HistoryWindow
): AccountGroupHistory {
  // Combine same-day changes before checking safety; signed account balances can cancel.
  const changes = new Map<string, bigint>([[start, 0n]])
  for (const account of accounts) {
    const records = history.get(account.id)
    if (!records?.length) return { currency, complete: false, reason: 'coverage' }
    let opening: HistoryPoint | undefined
    const later: HistoryPoint[] = []
    for (const record of records) {
      // A corrupt record means the balance is unknown from that date on: never carry the last one.
      if (!record.date || !Number.isSafeInteger(record.balance))
        return { currency, complete: false, reason: 'invalid' }
      if (record.date > end) continue
      if (record.date <= start) {
        if (!opening || record.date > opening.date) opening = record
      } else {
        later.push(record)
      }
    }
    if (!opening) return { currency, complete: false, reason: 'coverage' }

    let previous = BigInt(opening.balance)
    changes.set(start, changes.get(start)! + previous)
    later.sort((a, b) => a.date.localeCompare(b.date))
    for (const { date, balance } of later) {
      const current = BigInt(balance)
      changes.set(date, (changes.get(date) ?? 0n) + current - previous)
      previous = current
    }
  }

  let total = 0n
  const points: DatedCentavos[] = []
  for (const date of [...changes.keys()].sort()) {
    total += changes.get(date)!
    const value = Number(total)
    if (!Number.isSafeInteger(value)) return { currency, complete: false, reason: 'overflow' }
    points.push({ date, value })
  }
  return { currency, complete: true, points }
}

/** Sum last recorded balances, stepping only on dates that have evidence. No live-balance fill. */
export function accountGroupHistory(
  accounts: readonly GroupAccount[],
  history: ReadonlyMap<string, readonly HistoryPoint[]>,
  window: HistoryWindow
): AccountGroupHistory[] {
  const byCurrency = new Map<string, GroupAccount[]>()
  for (const account of accounts) {
    const group = byCurrency.get(account.currency)
    if (group) group.push(account)
    else byCurrency.set(account.currency, [account])
  }
  return [...byCurrency.keys()]
    .sort()
    .map((currency) => currencyHistory(currency, byCurrency.get(currency)!, history, window))
}
