import dayjs from 'dayjs'
import { create } from 'zustand'
import { execute } from '@/lib/database'
import { getErrorMessage } from '@/lib/errors'
import { generateId } from '@/lib/ulid'
import { toCentavos } from '@/lib/money'
import {
  canonicalDecimal,
  instrumentIdentityKey,
  valueHolding,
  type HoldingValuationInput,
  type InstrumentIdentity,
  type PriceProvider,
  type VerifiedInstrumentPrice,
} from '@shikin/finance-core/valuation'
import { readInvestmentValuationRows, rowToHoldingInput } from '@/lib/valuation-read'
import { fetchVerifiedPrice, type PriceIdentitySelection } from '@/lib/price-service'
import { useCurrencyStore } from './currency-store'
import { currencyAuthorityKey } from './currency-authority'
import type { Investment } from '@/types/database'
import type { InvestmentType, CurrencyCode } from '@/types/common'

interface InvestmentFormData {
  symbol: string
  name: string
  type: InvestmentType
  shares?: number
  quantityDecimal?: string
  avgCost?: number
  avgCostDecimal?: string
  costBasisKnown?: boolean
  currency: CurrencyCode
  accountId?: string
  notes?: string
  priceProvider?: PriceProvider
  instrumentId?: string
  exchange?: string
  quoteCurrency?: string
  manualPriceDecimal?: string
}

export interface InvestmentWithPrice extends Investment {
  quantityDecimal: string
  quantityPrecision: 'exact_decimal' | 'legacy_number'
  avgCostBasisDecimal: string | null
  costBasisKnown: boolean
  currentPrice: number | null
  currentPriceDecimal: string | null
  currentPriceCurrency: string | null
  priceProvider: PriceProvider | null
  priceInstrumentId: string | null
  priceExchange: string | null
  marketValue: number | null
  convertedMarketValue: number | null
  costBasis: number | null
  convertedCostBasis: number | null
  gainLoss: number | null
  gainLossPercent: number | null
  lastPriceDate: string | null
  valuationComplete: boolean
  valuationReasons: string[]
}

interface InvestmentState {
  investments: InvestmentWithPrice[]
  /**
   * The same holdings as the ownership valuation reads them, for totals that must match Net
   * worth. Null until a holdings read has succeeded.
   */
  valuationInputs: HoldingValuationInput[] | null
  isLoading: boolean
  /** A holdings read has settled at least once; before it, nothing is known yet. */
  loaded: boolean
  fetchError: string | null
  error: string | null
  refreshFailures: Record<string, string>

  fetch: () => Promise<void>
  add: (data: InvestmentFormData) => Promise<void>
  update: (id: string, data: InvestmentFormData) => Promise<void>
  remove: (id: string) => Promise<void>
  getById: (id: string) => InvestmentWithPrice | undefined
  setRefreshFailures: (failures: Record<string, string>) => void
}

function nonNegativeDecimal(value: string, label: string) {
  const decimal = canonicalDecimal(value)
  if (decimal.startsWith('-')) throw new Error(`${label} must be non-negative`)
  return decimal
}

function persistableNotes(notes: string | undefined, existing: string | null): string | null {
  if (notes === undefined) return existing
  const trimmed = notes.trim()
  return trimmed === '' ? null : trimmed
}

function exactFormValues(data: InvestmentFormData) {
  const quantityDecimal = nonNegativeDecimal(
    data.quantityDecimal ?? String(data.shares ?? 0),
    'Quantity'
  )
  const shares = data.shares ?? Number(quantityDecimal)
  if (!Number.isFinite(shares) || shares < 0) throw new Error('Quantity must be non-negative')
  const hasCost = data.avgCostDecimal !== undefined || data.avgCost !== undefined
  const costBasisKnown = data.costBasisKnown ?? hasCost
  const avgCostBasisDecimal = costBasisKnown
    ? nonNegativeDecimal(data.avgCostDecimal ?? String(data.avgCost ?? 0), 'Average cost')
    : null
  return {
    quantityDecimal,
    shares,
    costBasisKnown,
    avgCostBasisDecimal,
    avgCostBasisCentavos:
      avgCostBasisDecimal === null ? 0 : toCentavos(Number(avgCostBasisDecimal)),
  }
}

function manualQuote(data: InvestmentFormData, quoteDate: string): VerifiedInstrumentPrice | null {
  if (data.priceProvider !== 'manual' || data.manualPriceDecimal === undefined) return null
  const identity: InstrumentIdentity = {
    assetType: data.type,
    provider: 'manual',
    instrumentId: data.instrumentId?.trim() || data.symbol.trim().toUpperCase(),
    exchange: data.exchange?.trim() || '',
    quoteCurrency: (data.quoteCurrency || data.currency).trim().toUpperCase(),
  }
  return {
    ...identity,
    instrumentKey: instrumentIdentityKey(identity),
    unitPriceDecimal: nonNegativeDecimal(data.manualPriceDecimal, 'Manual price'),
    quoteDate,
  }
}

async function resolvedQuote(
  data: InvestmentFormData,
  investment: Investment,
  quoteDate: string
): Promise<VerifiedInstrumentPrice | null> {
  if (!data.priceProvider) return null
  if (data.priceProvider === 'manual') return manualQuote(data, quoteDate)
  const selection: PriceIdentitySelection = {
    provider: data.priceProvider,
    instrumentId: data.instrumentId?.trim() || '',
    exchange: data.exchange?.trim() || '',
    quoteCurrency: (data.quoteCurrency || data.currency).trim().toUpperCase(),
  }
  return fetchVerifiedPrice(investment, selection)
}

async function persistQuoteEvidence(quote: VerifiedInstrumentPrice) {
  await execute(
    `INSERT INTO instrument_prices
     (id, instrument_key, asset_type, provider, instrument_id, exchange, quote_currency, unit_price_decimal, quote_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(instrument_key, quote_date) DO UPDATE SET
       unit_price_decimal = excluded.unit_price_decimal,
       created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    [
      generateId(),
      quote.instrumentKey,
      quote.assetType,
      quote.provider,
      quote.instrumentId,
      quote.exchange,
      quote.quoteCurrency,
      quote.unitPriceDecimal,
      quote.quoteDate,
    ]
  )
}

let investmentFetchRequest = 0
export const useInvestmentStore = create<InvestmentState>((set, get) => ({
  investments: [],
  valuationInputs: null,
  isLoading: false,
  loaded: false,
  fetchError: null,
  error: null,
  refreshFailures: {},

  fetch: async () => {
    const requestId = ++investmentFetchRequest
    set({ isLoading: true, fetchError: null })
    try {
      const rows = await readInvestmentValuationRows()
      await useCurrencyStore
        .getState()
        .loadRates()
        .catch(() => {})
      const currencyState = useCurrencyStore.getState()
      const targetCurrency = currencyState.mainCurrency
      const rates = currencyState.getCurrentValuationRates()
      const valuationInputs = rows.map(rowToHoldingInput)
      const investments: InvestmentWithPrice[] = rows.map((row, index) => {
        const input = valuationInputs[index]
        // Native quote value remains readable before setup; no draft currency is asserted as target.
        const valuationTarget = targetCurrency ?? input.price?.quoteCurrency ?? input.costCurrency
        const valuation = valueHolding(input, valuationTarget, targetCurrency ? rates : [])
        const currentPriceDecimal = valuation.price?.unitPriceDecimal ?? null
        const currentPrice =
          currentPriceDecimal === null
            ? null
            : valueHolding(
                { ...input, quantityDecimal: '1' },
                valuationTarget,
                targetCurrency ? rates : []
              ).valueCentavos
        const costBasis = valuation.costBasisCentavos
        const gainLoss = valuation.gainLossCentavos
        const gainLossPercent =
          gainLoss !== null &&
          valuation.convertedCostBasisCentavos !== null &&
          valuation.convertedCostBasisCentavos !== 0
            ? Math.round((gainLoss / Math.abs(valuation.convertedCostBasisCentavos)) * 10000) / 100
            : null
        return {
          ...row,
          quantityDecimal: input.quantityDecimal,
          quantityPrecision: row.quantity_decimal ? 'exact_decimal' : 'legacy_number',
          avgCostBasisDecimal: input.avgCostBasisDecimal,
          costBasisKnown: input.costBasisKnown,
          currentPrice,
          currentPriceDecimal,
          currentPriceCurrency: valuation.valueCurrency,
          priceProvider: valuation.price?.provider ?? null,
          priceInstrumentId: valuation.price?.instrumentId ?? null,
          priceExchange: valuation.price?.exchange ?? null,
          marketValue: valuation.valueCentavos,
          convertedMarketValue: targetCurrency ? valuation.convertedValueCentavos : null,
          costBasis,
          convertedCostBasis: targetCurrency ? valuation.convertedCostBasisCentavos : null,
          gainLoss: targetCurrency ? gainLoss : null,
          gainLossPercent: targetCurrency ? gainLossPercent : null,
          lastPriceDate: valuation.price?.quoteDate ?? null,
          valuationComplete: Boolean(targetCurrency) && valuation.complete,
          valuationReasons: targetCurrency
            ? valuation.reasons
            : [...valuation.reasons, 'main_currency_unconfigured'],
        }
      })

      if (requestId !== investmentFetchRequest) return
      set({ investments, valuationInputs, fetchError: null, error: null })
    } catch (error) {
      if (requestId === investmentFetchRequest) set({ fetchError: getErrorMessage(error) })
      throw error
    } finally {
      if (requestId === investmentFetchRequest) set({ isLoading: false, loaded: true })
    }
  },

  add: async (data) => {
    set({ error: null })
    try {
      const id = generateId()
      const created = new Date()
      const now = created.toISOString()
      const today = dayjs(created).format('YYYY-MM-DD')
      const exact = exactFormValues(data)
      const investment: Investment = {
        id,
        account_id: data.accountId ?? null,
        symbol: data.symbol.toUpperCase(),
        name: data.name,
        type: data.type,
        shares: exact.shares,
        quantity_decimal: exact.quantityDecimal,
        avg_cost_basis: exact.avgCostBasisCentavos,
        avg_cost_basis_decimal: exact.avgCostBasisDecimal,
        cost_basis_known: exact.costBasisKnown ? 1 : 0,
        instrument_key: null,
        currency: data.currency,
        notes: persistableNotes(data.notes, null),
        created_at: now,
        updated_at: now,
      }
      // Validate and fetch a replacement quote before activating its identity.
      const quote = await resolvedQuote(data, investment, today)
      investment.instrument_key = quote?.instrumentKey ?? null
      if (quote) await persistQuoteEvidence(quote)
      await execute(
        `INSERT INTO investments
         (id, account_id, symbol, name, type, shares, quantity_decimal, avg_cost_basis, avg_cost_basis_decimal, cost_basis_known, instrument_key, currency, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          investment.account_id,
          investment.symbol,
          investment.name,
          investment.type,
          investment.shares,
          investment.quantity_decimal,
          investment.avg_cost_basis,
          investment.avg_cost_basis_decimal,
          investment.cost_basis_known,
          investment.instrument_key,
          investment.currency,
          investment.notes,
          now,
          now,
        ]
      )
      try {
        await get().fetch()
      } catch {
        // The durable mutation succeeded; expose refresh errors separately.
      }
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
  },

  update: async (id, data) => {
    set({ error: null })
    try {
      const existing = get().getById(id)
      if (!existing) throw new Error(`Investment ${id} not found`)
      const updated = new Date()
      const now = updated.toISOString()
      const exact = exactFormValues(data)
      const candidate: Investment = {
        ...existing,
        account_id: data.accountId ?? null,
        symbol: data.symbol.toUpperCase(),
        name: data.name,
        type: data.type,
        shares: exact.shares,
        quantity_decimal: exact.quantityDecimal,
        avg_cost_basis: exact.avgCostBasisCentavos,
        avg_cost_basis_decimal: exact.avgCostBasisDecimal,
        cost_basis_known: exact.costBasisKnown ? 1 : 0,
        currency: data.currency,
        notes: persistableNotes(data.notes, existing.notes),
        updated_at: now,
      }
      // A failed provider refresh throws before this UPDATE, preserving the accepted binding/quote.
      const quote = await resolvedQuote(data, candidate, dayjs(updated).format('YYYY-MM-DD'))
      const nextInstrumentKey = quote?.instrumentKey ?? existing.instrument_key ?? null
      if (quote) await persistQuoteEvidence(quote)
      await execute(
        `UPDATE investments SET account_id = ?, symbol = ?, name = ?, type = ?, shares = ?, quantity_decimal = ?, avg_cost_basis = ?, avg_cost_basis_decimal = ?, cost_basis_known = ?, instrument_key = ?, currency = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
        [
          candidate.account_id,
          candidate.symbol,
          candidate.name,
          candidate.type,
          candidate.shares,
          candidate.quantity_decimal,
          candidate.avg_cost_basis,
          candidate.avg_cost_basis_decimal,
          candidate.cost_basis_known,
          nextInstrumentKey,
          candidate.currency,
          candidate.notes,
          now,
          id,
        ]
      )
      try {
        await get().fetch()
      } catch {
        // The durable mutation succeeded; expose refresh errors separately.
      }
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
  },

  remove: async (id) => {
    set({ error: null })
    try {
      await execute('DELETE FROM investments WHERE id = ?', [id])
      try {
        await get().fetch()
      } catch {
        // The durable mutation succeeded; quote evidence remains intentionally retained.
      }
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
  },

  getById: (id) => get().investments.find((investment) => investment.id === id),

  setRefreshFailures: (failures) => set({ refreshFailures: failures }),
}))

let investmentAuthorityKey = ''
useCurrencyStore.subscribe((state) => {
  const key = currencyAuthorityKey(state)
  if (key === investmentAuthorityKey) return
  investmentAuthorityKey = key
  if (useInvestmentStore.getState().investments.length > 0) {
    void useInvestmentStore
      .getState()
      .fetch()
      .catch(() => {})
  }
})
