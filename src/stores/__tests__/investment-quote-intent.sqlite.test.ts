// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { instrumentIdentityKey } from '@shikin/finance-core/valuation'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'
import type { TransactionClient } from '@/lib/database'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('@/lib/database', () => {
  const prepare = (sql: string) => state.db.prepare(sql.replace(/\$\d+/g, '?'))
  const tx: TransactionClient = {
    query: async <T>(sql: string, params: unknown[] = []) => prepare(sql).all(...params) as T[],
    execute: async (sql, params = []) => {
      const result = prepare(sql).run(...params)
      return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
    },
  }
  return {
    ...tx,
    withTransaction: async <T>(fn: (client: TransactionClient) => Promise<T>) => {
      state.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn(tx)
        state.db.exec('COMMIT')
        return result
      } catch (error) {
        state.db.exec('ROLLBACK')
        throw error
      }
    },
  }
})
vi.mock('@/lib/storage', () => ({ load: vi.fn() }))

import { savePricesToDB } from '@/lib/price-service'
import { useCurrencyStore } from '../currency-store'
import { useInvestmentStore } from '../investment-store'

const holding = {
  symbol: 'ABC',
  name: 'Synthetic holding',
  type: 'stock' as const,
  quantityDecimal: '2',
  currency: 'USD' as const,
  priceProvider: 'manual' as const,
  manualPriceDecimal: '10',
}

const quoteRows = () =>
  state.db
    .prepare('SELECT quote_date, unit_price_decimal FROM instrument_prices ORDER BY quote_date')
    .all()
const binding = () =>
  state.db.prepare('SELECT instrument_key FROM investments').pluck().get() as string | null

// Local 23:30 on 2026-10-01 (the holding is created) and 00:30 on 2026-10-07 (it is edited), as
// UTC instants. In every zone except UTC the UTC date differs from the local civil date.
describe.each([
  { zone: 'UTC', created: '2026-10-01T23:30:00Z', edited: '2026-10-07T00:30:00Z' },
  { zone: 'Pacific/Kiritimati', created: '2026-10-01T09:30:00Z', edited: '2026-10-06T10:30:00Z' },
  { zone: 'Pacific/Pago_Pago', created: '2026-10-02T10:30:00Z', edited: '2026-10-07T11:30:00Z' },
  { zone: 'America/Mexico_City', created: '2026-10-02T05:30:00Z', edited: '2026-10-07T06:30:00Z' },
])('in $zone', ({ zone, created, edited }) => {
  beforeEach(async () => {
    vi.stubEnv('TZ', zone)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(created))
    state.db = new Database(':memory:')
    state.db.pragma('foreign_keys = ON')
    runHostedTestMigrations(state.db)
    state.db.exec("INSERT INTO settings (key, value) VALUES ('main_currency', 'USD')")
    useInvestmentStore.setState({ investments: [], valuationInputs: null })
    useCurrencyStore.setState({ mainCurrency: 'USD', manualRates: [], loadRates: async () => {} })
    await useInvestmentStore.getState().add(holding)
    vi.setSystemTime(new Date(edited))
  })
  afterEach(() => {
    state.db.close()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  describe('holding edit quote intent', () => {
    const id = () => useInvestmentStore.getState().investments[0]!.id

    it('shares an identical manual price across lots without silently repricing prior lots', async () => {
      vi.setSystemTime(new Date(created))
      const store = useInvestmentStore.getState()
      await store.add({ ...holding, name: 'Second lot', manualPriceDecimal: '10.00' })
      expect(quoteRows()).toEqual([{ quote_date: '2026-10-01', unit_price_decimal: '10' }])
      const before = state.db.serialize()
      await expect(
        store.add({ ...holding, name: 'Third lot', manualPriceDecimal: '50' })
      ).rejects.toThrow(/price/i)
      expect(state.db.serialize().equals(before)).toBe(true)
      expect(useInvestmentStore.getState().investments.map((lot) => lot.marketValue)).toEqual([
        2000, 2000,
      ])
      await store.update(id(), { ...holding, manualPriceDecimal: '12' }, 'replace')
      expect(quoteRows()).toEqual([{ quote_date: '2026-10-01', unit_price_decimal: '12' }])
    })

    it('dates the first quote with the local civil day', () => {
      expect(quoteRows()).toEqual([{ quote_date: '2026-10-01', unit_price_decimal: '10' }])
    })

    it('clearing the price unbinds the holding and keeps its quote history', async () => {
      expect(binding()).not.toBeNull()

      await useInvestmentStore.getState().update(id(), holding, 'clear')

      expect(binding()).toBeNull()
      expect(quoteRows()).toEqual([{ quote_date: '2026-10-01', unit_price_decimal: '10' }])
      expect(useInvestmentStore.getState().investments[0]).toMatchObject({
        priceProvider: null,
        currentPriceDecimal: null,
        marketValue: null,
      })
    })

    it('a notes-only edit keeps the binding and writes no new dated quote', async () => {
      const before = binding()

      await useInvestmentStore.getState().update(id(), { ...holding, notes: 'Long term' }, 'keep')

      expect(binding()).toBe(before)
      expect(quoteRows()).toEqual([{ quote_date: '2026-10-01', unit_price_decimal: '10' }])
      expect(useInvestmentStore.getState().investments[0]).toMatchObject({
        notes: 'Long term',
        lastPriceDate: '2026-10-01',
      })
    })

    it('replacing the price dates the new quote today', async () => {
      await useInvestmentStore
        .getState()
        .update(id(), { ...holding, manualPriceDecimal: '12' }, 'replace')

      expect(quoteRows()).toEqual([
        { quote_date: '2026-10-01', unit_price_decimal: '10' },
        { quote_date: '2026-10-07', unit_price_decimal: '12' },
      ])
      expect(useInvestmentStore.getState().investments[0]).toMatchObject({
        currentPriceDecimal: '12',
        lastPriceDate: '2026-10-07',
      })
    })

    it('refuses a replacement without a price source and changes nothing', async () => {
      await expect(
        useInvestmentStore
          .getState()
          .update(id(), { ...holding, priceProvider: undefined, notes: 'x' }, 'replace')
      ).rejects.toThrow('price source')

      expect(useInvestmentStore.getState().investments[0]).toMatchObject({ notes: null })
      expect(binding()).not.toBeNull()
    })
  })

  describe('holding quote consistency', () => {
    it('does not reprice another holding when a holding add fails', async () => {
      const app = useInvestmentStore.getState()

      await expect(
        app.add({ ...holding, accountId: 'missing', manualPriceDecimal: '50' })
      ).rejects.toThrow('FOREIGN KEY')
      await app.fetch()

      expect(useInvestmentStore.getState().investments).toMatchObject([
        { currentPriceDecimal: '10' },
      ])
    })

    it('does not reprice another holding when the edited holding no longer exists', async () => {
      const app = useInvestmentStore.getState()
      await app.add({ ...holding, name: 'Removed' })
      const removed = useInvestmentStore
        .getState()
        .investments.find((entry) => entry.name === 'Removed')!
      state.db.prepare('DELETE FROM investments WHERE id = ?').run(removed.id)

      await expect(
        app.update(removed.id, { ...holding, manualPriceDecimal: '50' }, 'replace')
      ).rejects.toThrow()
      await app.fetch()

      expect(useInvestmentStore.getState().investments).toMatchObject([
        { currentPriceDecimal: '10' },
      ])
    })

    it('keeps a manual holding binding when an earlier provider refresh completes', async () => {
      const provider = {
        assetType: 'stock' as const,
        provider: 'finnhub' as const,
        instrumentId: 'ABC',
        exchange: 'US',
        quoteCurrency: 'EUR',
      }
      const providerKey = instrumentIdentityKey(provider)
      state.db
        .prepare(
          `INSERT INTO instrument_prices
         (id, instrument_key, asset_type, provider, instrument_id, exchange, quote_currency, unit_price_decimal, quote_date)
         VALUES ('provider-quote', ?, 'stock', 'finnhub', 'ABC', 'US', 'EUR', '8', '2026-10-06')`
        )
        .run(providerKey)
      state.db
        .prepare(
          `INSERT INTO investments (id, symbol, name, type, shares, currency, instrument_key)
         VALUES ('holding', 'ABC', 'Provider holding', 'stock', 1, 'USD', ?)`
        )
        .run(providerKey)
      const app = useInvestmentStore.getState()
      await app.fetch()
      const pendingQuote = {
        ...provider,
        instrumentKey: providerKey,
        unitPriceDecimal: '9',
        quoteDate: '2026-10-07',
      }
      await app.update('holding', holding, 'replace')

      await savePricesToDB(new Map([['holding', pendingQuote]]))
      await app.fetch()

      expect(app.getById('holding')).toMatchObject({
        priceProvider: 'manual',
        currentPriceDecimal: '10',
        currentPriceCurrency: 'USD',
      })
      expect(
        state.db
          .prepare(
            'SELECT quote_date FROM instrument_prices WHERE instrument_key = ? ORDER BY quote_date'
          )
          .all(providerKey)
      ).toEqual([{ quote_date: '2026-10-06' }, { quote_date: '2026-10-07' }])
    })
  })
})
