// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-01T12:00:00Z'))
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec("INSERT INTO settings (key, value) VALUES ('main_currency', 'USD')")
  useInvestmentStore.setState({ investments: [], valuationInputs: null })
  useCurrencyStore.setState({ mainCurrency: 'USD', manualRates: [], loadRates: async () => {} })
  await useInvestmentStore.getState().add(holding)
  vi.setSystemTime(new Date('2026-10-07T12:00:00Z'))
})
afterEach(() => {
  state.db.close()
  vi.useRealTimers()
})

describe('holding edit quote intent', () => {
  const id = () => useInvestmentStore.getState().investments[0]!.id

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
