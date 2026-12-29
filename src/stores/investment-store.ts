import dayjs from 'dayjs'
import { create } from 'zustand'
import { execute, withTransaction, type TransactionClient } from '@/lib/database'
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
import {
  fetchVerifiedPrice,
  ConflictingDailyPriceError,
  upsertInstrumentPrice,
  type PriceIdentitySelection,
} from '@/lib/price-service'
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

/**
 * What an edit does to a holding's price binding. Keep leaves the binding and writes no quote
 * (an unrelated edit is not a price observation). Clear unbinds the holding but keeps every
 * historical quote row. Replace verifies and dates the identity and price in the form.
 */
export type QuoteIntent = 'keep' | 'clear' | 'replace'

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
  valuationTargetCurrency: string | null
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
  update: (id: string, data: InvestmentFormData, quoteIntent: QuoteIntent) => Promise<void>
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

async function addInitialPrice(quote: VerifiedInstrumentPrice, tx: TransactionClient) {
  if (quote.provider === 'manual') {
    const [existing] = await tx.query<{ unit_price_decimal: string }>(
      'SELECT unit_price_decimal FROM instrument_prices WHERE instrument_key = $1 AND quote_date = $2',
      [quote.instrumentKey, quote.quoteDate]
    )
    // Adding a lot cannot change the shared manual price of earlier lots.
    if (existing) {
      if (canonicalDecimal(existing.unit_price_decimal) !== quote.unitPriceDecimal)
        throw new ConflictingDailyPriceError()
      return
    }
  }
  await upsertInstrumentPrice(quote, tx.execute)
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
          valuationTargetCurrency: targetCurrency,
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
      await withTransaction(async (tx) => {
        if (quote) await addInitialPrice(quote, tx)
        await tx.execute(
          `INSERT INTO investments
           (id, account_id, symbol, name, type, shares, quantity_decimal, avg_cost_basis, avg_cost_basis_decimal, cost_basis_known, instrument_key, currency, notes, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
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
      })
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

  update: async (id, data, quoteIntent) => {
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
      let quote: VerifiedInstrumentPrice | null = null
      if (quoteIntent === 'replace') {
        if (!data.priceProvider) throw new Error('A replacement price needs a price source')
        quote = await resolvedQuote(data, candidate, dayjs(updated).format('YYYY-MM-DD'))
      }
      const nextInstrumentKey =
        quoteIntent === 'clear' ? null : (quote?.instrumentKey ?? existing.instrument_key ?? null)
      await withTransaction(async (tx) => {
        if (quote) await upsertInstrumentPrice(quote, tx.execute)
        const result = await tx.execute(
          `UPDATE investments SET account_id = $1, symbol = $2, name = $3, type = $4, shares = $5, quantity_decimal = $6, avg_cost_basis = $7, avg_cost_basis_decimal = $8, cost_basis_known = $9, instrument_key = $10, currency = $11, notes = $12, updated_at = $13
           WHERE id = $14`,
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
        if (result.rowsAffected !== 1)
          throw new Error(`Investment ${id} could not be updated safely`)
      })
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
