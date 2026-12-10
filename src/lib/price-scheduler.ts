import { query } from '@/lib/database'
import { fetchAllCurrentPrices, type PriceIdentitySelection } from '@/lib/price-service'
import { publishInvestmentPriceRefresh } from '@/lib/investment-price-publication'
import { useInvestmentStore } from '@/stores/investment-store'
import type { Investment } from '@/types/database'

const STOCK_INTERVAL = 4 * 60 * 60 * 1000
const CRYPTO_INTERVAL = 6 * 60 * 60 * 1000

let stockTimer: ReturnType<typeof setInterval> | null = null
let cryptoTimer: ReturnType<typeof setInterval> | null = null

type ScheduledInvestment = Investment & {
  price_provider: PriceIdentitySelection['provider'] | null
  price_instrument_id: string | null
  price_exchange: string | null
  price_quote_currency: string | null
  quote_date: string | null
  price_retrieved_at: string | null
}

function isMarketHours(): boolean {
  const now = new Date()
  const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }))
  const day = et.getDay()
  const time = et.getHours() * 60 + et.getMinutes()
  return day >= 1 && day <= 5 && time >= 570 && time <= 960
}

async function getInvestments(): Promise<ScheduledInvestment[]> {
  return query<ScheduledInvestment>(
    `SELECT i.*,
            ip.provider AS price_provider,
            ip.instrument_id AS price_instrument_id,
            ip.exchange AS price_exchange,
            ip.quote_currency AS price_quote_currency,
            ip.quote_date,
            ip.created_at AS price_retrieved_at
     FROM investments i
     LEFT JOIN instrument_prices ip ON ip.id = (
       SELECT candidate.id FROM instrument_prices candidate
       WHERE candidate.instrument_key = i.instrument_key
       ORDER BY candidate.quote_date DESC, candidate.created_at DESC, candidate.id DESC
       LIMIT 1
     )`
  )
}

export function isInvestmentPriceStale(
  lastRetrievedAt: string | null,
  type: 'stock' | 'crypto'
): boolean {
  if (!lastRetrievedAt) return true
  const last = new Date(lastRetrievedAt)
  const now = new Date()
  const diffMs = now.getTime() - last.getTime()
  if (type === 'crypto') return diffMs > CRYPTO_INTERVAL
  const diffDays = diffMs / (24 * 60 * 60 * 1000)
  const lastDay = last.getUTCDay()
  if (lastDay === 5) return diffDays > 3
  if (lastDay === 6) return diffDays > 2
  return diffDays > 1.5
}

function selectionsFor(investments: ScheduledInvestment[]) {
  const selections = new Map<string, PriceIdentitySelection>()
  for (const investment of investments) {
    if (
      investment.price_provider &&
      investment.price_provider !== 'manual' &&
      investment.price_instrument_id &&
      investment.price_quote_currency
    ) {
      selections.set(investment.id, {
        provider: investment.price_provider,
        instrumentId: investment.price_instrument_id,
        exchange: investment.price_exchange ?? '',
        quoteCurrency: investment.price_quote_currency,
      })
    }
  }
  return selections
}

async function refresh(investments: ScheduledInvestment[]) {
  const selections = selectionsFor(investments)
  // A price entered by hand (or one with no provider identity) is never refreshed, so it can't fail.
  const refreshable = investments.filter((investment) => selections.has(investment.id))
  if (refreshable.length === 0) return
  const result = await fetchAllCurrentPrices(refreshable, selections)
  await publishInvestmentPriceRefresh(
    result,
    (failures) => {
      const state = useInvestmentStore.getState()
      const next = { ...state.refreshFailures }
      for (const { id } of refreshable) delete next[id]
      state.setRefreshFailures(Object.assign(next, failures))
    },
    () => useInvestmentStore.getState().fetch()
  )
}

async function fetchStalePrices(): Promise<void> {
  const investments = await getInvestments()
  const stale = investments.filter((investment) =>
    isInvestmentPriceStale(
      investment.price_retrieved_at,
      investment.type === 'crypto' ? 'crypto' : 'stock'
    )
  )
  if (stale.length > 0) await refresh(stale)
}

function startStockScheduler(): void {
  if (stockTimer) return
  stockTimer = setInterval(async () => {
    if (!isMarketHours()) return
    const investments = (await getInvestments()).filter(
      (investment) => investment.type !== 'crypto'
    )
    if (investments.length > 0) await refresh(investments)
  }, STOCK_INTERVAL)
}

function startCryptoScheduler(): void {
  if (cryptoTimer) return
  cryptoTimer = setInterval(async () => {
    const investments = (await getInvestments()).filter(
      (investment) => investment.type === 'crypto'
    )
    if (investments.length > 0) await refresh(investments)
  }, CRYPTO_INTERVAL)
}

export async function initPriceScheduler(): Promise<void> {
  try {
    await fetchStalePrices()
  } catch (error) {
    console.warn('[PriceScheduler] Initial fetch failed:', error)
  }
  startStockScheduler()
  startCryptoScheduler()
}

export function stopPriceScheduler(): void {
  if (stockTimer) {
    clearInterval(stockTimer)
    stockTimer = null
  }
  if (cryptoTimer) {
    clearInterval(cryptoTimer)
    cryptoTimer = null
  }
}
