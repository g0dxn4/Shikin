// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { instrumentIdentityKey } from '@shikin/finance-core/valuation'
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

import { listInvestments, manageInvestment } from './tools/investments.js'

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
