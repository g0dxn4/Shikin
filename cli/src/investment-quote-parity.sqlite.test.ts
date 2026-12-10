// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { instrumentIdentityKey } from '@shikin/finance-core/valuation'
import type { TransactionClient } from '@/lib/database'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const state = vi.hoisted(() => {
  let db: Database.Database
  const prepare = (sql: string) => db.prepare(sql.replace(/\$\d+/g, '?'))
  return {
    setDb: (database: Database.Database) => {
      db = database
    },
    query: (sql: string, params: unknown[] = []) => prepare(sql).all(...params),
    execute: (sql: string, params: unknown[] = []) => {
      const result = prepare(sql).run(...params)
      return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
    },
  }
})

let db: Database.Database
vi.mock('./database.js', () => ({
  query: state.query,
  execute: state.execute,
  transaction: (fn: () => unknown) => db.transaction(fn).immediate(),
}))
vi.mock('@/lib/database', () => {
  const tx = {
    query: async (sql: string, params?: unknown[]) => state.query(sql, params),
    execute: async (sql: string, params?: unknown[]) => state.execute(sql, params),
  } as TransactionClient
  return {
    ...tx,
    withTransaction: async (fn: (client: TransactionClient) => Promise<unknown>) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn(tx)
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
})
vi.mock('@/lib/storage', () => ({ load: vi.fn() }))

import { listInvestments, manageInvestment } from './tools/investments.js'
import { savePricesToDB } from '@/lib/price-service'
import { useCurrencyStore } from '@/stores/currency-store'
import { useInvestmentStore } from '@/stores/investment-store'

const app = useInvestmentStore.getState()
const manual = {
  symbol: 'ABC',
  name: 'Synthetic holding',
  type: 'stock' as const,
  quantityDecimal: '1',
  currency: 'USD' as const,
  priceProvider: 'manual' as const,
  manualPriceDecimal: '10',
}
const provider = {
  assetType: 'stock' as const,
  provider: 'finnhub' as const,
  instrumentId: 'ABC',
  exchange: 'US',
  quoteCurrency: 'EUR',
}
const providerKey = instrumentIdentityKey(provider)
const manage = (input: Record<string, unknown>) =>
  manageInvestment.execute(manageInvestment.schema.parse(input))
const list = (input: Record<string, unknown> = {}) =>
  listInvestments.execute(listInvestments.schema.parse(input))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-07T12:00:00Z'))
  db = new Database(':memory:')
  state.setDb(db)
  db.pragma('foreign_keys = ON')
  runHostedTestMigrations(db)
  db.exec("INSERT INTO settings (key, value) VALUES ('main_currency', 'USD')")
  useInvestmentStore.setState({ investments: [], valuationInputs: null })
  useCurrencyStore.setState({ mainCurrency: 'USD', manualRates: [], loadRates: async () => {} })
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

function seedProviderHolding(id: string) {
  db.prepare(
    `INSERT INTO instrument_prices
    (id, instrument_key, asset_type, provider, instrument_id, exchange, quote_currency, unit_price_decimal, quote_date)
    VALUES ('provider-quote', ?, 'stock', 'finnhub', 'ABC', 'US', 'EUR', '8', '2026-10-06')`
  ).run(providerKey)
  db.prepare(
    `INSERT INTO investments (id, symbol, name, type, shares, currency, instrument_key)
    VALUES (?, 'ABC', 'Provider holding', 'stock', 1, 'USD', ?)`
  ).run(id, providerKey)
}

describe('app investment quote consistency', () => {
  it('does not reprice another holding when a holding add fails', async () => {
    await app.add(manual)

    await expect(
      app.add({ ...manual, accountId: 'missing', manualPriceDecimal: '50' })
    ).rejects.toThrow('FOREIGN KEY')
    await app.fetch()

    expect(useInvestmentStore.getState().investments).toMatchObject([{ currentPriceDecimal: '10' }])
  })

  it('does not reprice another holding when the edited holding no longer exists', async () => {
    await app.add(manual)
    await app.add({ ...manual, name: 'Removed' })
    const removed = useInvestmentStore
      .getState()
      .investments.find((holding) => holding.name === 'Removed')!
    db.prepare('DELETE FROM investments WHERE id = ?').run(removed.id)

    await expect(
      app.update(removed.id, { ...manual, manualPriceDecimal: '50' }, 'replace')
    ).rejects.toThrow()
    await app.fetch()

    expect(useInvestmentStore.getState().investments).toMatchObject([{ currentPriceDecimal: '10' }])
  })

  it('keeps a manual holding binding when an earlier provider refresh completes', async () => {
    seedProviderHolding('holding')
    await app.fetch()
    const pendingQuote = {
      ...provider,
      instrumentKey: providerKey,
      unitPriceDecimal: '9',
      quoteDate: '2026-10-07',
    }
    await app.update('holding', manual, 'replace')

    await savePricesToDB(new Map([['holding', pendingQuote]]))
    await app.fetch()

    expect(app.getById('holding')).toMatchObject({
      priceProvider: 'manual',
      currentPriceDecimal: '10',
      currentPriceCurrency: 'USD',
    })
    expect(
      db
        .prepare(
          'SELECT quote_date FROM instrument_prices WHERE instrument_key = ? ORDER BY quote_date'
        )
        .all(providerKey)
    ).toEqual([{ quote_date: '2026-10-06' }, { quote_date: '2026-10-07' }])
  })
})

describe('investment CLI quote identity', () => {
  it('keeps the verified listing and currency on price-only updates', async () => {
    const created = (await manage({
      action: 'add',
      name: 'Quoted in euros',
      symbol: 'EXM',
      instrumentId: 'VerifiedFixture',
      exchange: 'XTEST',
      quoteCurrency: 'EUR',
      currency: 'USD',
      currentPrice: 10,
      quantityDecimal: '2',
    })) as { investment: { id: string; instrumentKey: string } }
    const { id, instrumentKey } = created.investment
    const expected = {
      id,
      instrumentKey,
      priceCurrency: 'EUR',
      priceExchange: 'XTEST',
      priceInstrumentId: 'VerifiedFixture',
      marketValueCentavos: 2200,
    }

    expect(
      await manage({ action: 'update', investmentId: id, currentPrice: 11, dryRun: true })
    ).toMatchObject({ success: true, wouldUpdate: { after: expected } })
    expect(await list({ symbol: 'EXM' })).toMatchObject({
      investments: [{ currentPriceDecimal: '10' }],
    })
    expect(await manage({ action: 'update', investmentId: id, currentPrice: 11 })).toMatchObject({
      success: true,
      investment: expected,
    })
    expect(await list({ symbol: 'EXM' })).toMatchObject({ investments: [expected] })
  })

  it('requires an explicit manual replacement for a provider quote', async () => {
    seedProviderHolding('holding')

    expect(
      await manage({ action: 'update', investmentId: 'holding', currentPrice: 11 })
    ).toMatchObject({ success: false })
    expect(await list()).toMatchObject({
      investments: [{ instrumentKey: providerKey, currentPriceDecimal: '8' }],
    })
    expect(
      await manage({
        action: 'update',
        investmentId: 'holding',
        currentPrice: 11,
        priceProvider: 'manual',
      })
    ).toMatchObject({
      success: true,
      investment: {
        priceProvider: 'manual',
        priceCurrency: 'EUR',
        priceExchange: 'US',
        priceInstrumentId: 'ABC',
        currentPriceDecimal: '11',
      },
    })
    expect(
      db
        .prepare('SELECT unit_price_decimal FROM instrument_prices WHERE instrument_key = ?')
        .get(providerKey)
    ).toEqual({ unit_price_decimal: '8' })
  })

  it('shares identical daily quotes without repricing existing holdings on a conflicting add', async () => {
    const input = {
      action: 'add',
      name: 'Lot one',
      symbol: 'ABC',
      currentPrice: 10,
      quantityDecimal: '2',
    }
    expect(await manage(input)).toMatchObject({ success: true })
    expect(await manage({ ...input, name: 'Lot two', currentPriceDecimal: '10.00' })).toMatchObject(
      { success: true }
    )
    expect(await manage({ ...input, currentPrice: 50, dryRun: true })).toMatchObject({
      success: false,
    })
    expect(await manage({ ...input, currentPrice: 50 })).toMatchObject({ success: false })

    expect(await list()).toMatchObject({
      investments: [{ marketValueCentavos: 2000 }, { marketValueCentavos: 2000 }],
      count: 2,
    })
    expect(db.prepare('SELECT unit_price_decimal FROM instrument_prices').all()).toEqual([
      { unit_price_decimal: '10' },
    ])
  })

  it.each(['F', 'BRK.B', 'BRK-B'])('adds and finds the exchange ticker %s', async (symbol) => {
    expect(
      await manage({ action: 'add', name: 'Ticker', symbol: ` ${symbol.toLowerCase()} ` })
    ).toMatchObject({ success: true, investment: { symbol } })
    expect(await list({ symbol })).toMatchObject({ investments: [{ symbol }], count: 1 })
  })
})
