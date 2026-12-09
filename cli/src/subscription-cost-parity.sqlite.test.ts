// @vitest-environment node
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  convertCentavosAsOf,
  recurringEquivalentCentavos,
  totalSubscriptionEquivalents,
  type DatedExchangeRate,
  type SubscriptionEstimateCycle,
} from '@shikin/finance-core'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => state.db.transaction(fn).immediate(),
}))
vi.mock('@/lib/database', () => {
  const query = async (sql: string, params: unknown[] = []) => state.db.prepare(sql).all(...params)
  const execute = async (sql: string, params: unknown[] = []) => {
    const result = state.db.prepare(sql).run(...params)
    return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
  }
  return {
    query,
    execute,
    withTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn({ query, execute })
        state.db.exec('COMMIT')
        return result
      } catch (error) {
        state.db.exec('ROLLBACK')
        throw error
      }
    },
  }
})
import { builtInTools as tools } from './tools/index.js'
// @ts-expect-error CLI tsconfig has no '@' alias; Vitest root config resolves this import.
import { readScopedReport } from '@/lib/scoped-report-read'
// @ts-expect-error CLI tsconfig has no '@' alias; Vitest root config resolves this import.
import { useCurrencyStore } from '@/stores/currency-store'

type Row = {
  id: string
  amount: number
  currency: string
  cycle: SubscriptionEstimateCycle
  active: 0 | 1
}

const TODAY = '2026-01-20'
const BALANCE = 1_000_000
const USD_MXN: DatedExchangeRate = {
  id: 'usd-mxn',
  fromCurrency: 'USD',
  toCurrency: 'MXN',
  rateDecimal: '17.5',
  effectiveFrom: '2026-01-01',
  supersedesRateId: null,
  createdAt: '2026-01-01T00:00:00Z',
  sourceNote: null,
}
const CYCLES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const
/** Probe P: one 10.00 subscription per cycle. */
const P: Row[] = CYCLES.map((cycle) => ({
  id: `p-${cycle}`,
  amount: 1000,
  currency: 'MXN',
  cycle,
  active: 1,
}))
/** Probe Q: three quarterly 10.00 subscriptions. */
const Q: Row[] = [1, 2, 3].map((index) => ({
  id: `q-${index}`,
  amount: 1000,
  currency: 'MXN',
  cycle: 'quarterly',
  active: 1,
}))
/** P plus a second currency and one cancelled subscription. */
const MIXED: Row[] = [
  ...P,
  { id: 'usd-weekly', amount: 999, currency: 'USD', cycle: 'weekly', active: 1 },
  { id: 'usd-quarterly', amount: 1000, currency: 'USD', cycle: 'quarterly', active: 1 },
  { id: 'cancelled', amount: 1000, currency: 'MXN', cycle: 'monthly', active: 0 },
]
/**
 * MXN main-currency projection in centavos, days 0-30, pinned from the retired app forecast
 * (`generateCashFlowForecast(30)`), which the CLI main projection used to be compared against.
 */
const MAIN_PROJECTIONS: Record<string, number[]> = {
  'probe P': [
    1000000, 999810, 999620, 999430, 999240, 999050, 998860, 998670, 998480, 998290, 998100, 997910,
    997720, 997529, 997339, 997149, 996959, 996769, 996579, 996389, 996199, 996009, 995819, 995629,
    995439, 995249, 995059, 994869, 994679, 994489, 994299,
  ],
  'probe Q': [
    1000000, 999967, 999933, 999900, 999867, 999833, 999800, 999767, 999733, 999700, 999667, 999633,
    999600, 999567, 999533, 999500, 999467, 999433, 999400, 999367, 999333, 999300, 999267, 999233,
    999200, 999167, 999133, 999100, 999067, 999033, 999000,
  ],
  'two currencies and a cancelled subscription': [
    1000000, 997118, 994236, 991354, 988472, 985590, 982708, 979826, 976944, 974061, 971179, 968297,
    965415, 962533, 959651, 956769, 953887, 951005, 948123, 945241, 942359, 939477, 936595, 933713,
    930831, 927949, 925067, 922184, 919302, 916420, 913538,
  ],
}
const mainProjection = (forecast: { mainConversion: { forecast: { points: ForecastPoint[] } } }) =>
  forecast.mainConversion.forecast.points.map((point) => Math.round(point.projected * 100))

let tempHome = ''
const run = (name: string, input: Record<string, unknown> = {}) => {
  const tool = tools.find((item) => item.name === name)!
  return tool.execute(tool.schema.parse(input))
}
type ForecastPoint = { projected: number }
const decimal = (centavos: number) => centavos / 100
const coreRow = (row: Pick<Row, 'amount' | 'cycle'>) => ({
  amountCentavos: row.amount,
  cycle: row.cycle,
})

function seed(rows: readonly Row[]) {
  const insert = state.db.prepare(
    `INSERT INTO subscriptions
       (id, name, amount, currency, billing_cycle, next_billing_date, account_id, category_id, is_active)
     VALUES (?, ?, ?, ?, ?, '2026-02-01', ?, 'food', ?)`
  )
  for (const row of rows)
    insert.run(
      row.id,
      row.id,
      row.amount,
      row.currency,
      row.cycle,
      row.currency === 'MXN' ? 'bank' : null,
      row.active
    )
}

/** Every expected number comes from finance-core, never from the surface under test. */
function expectedCosts(rows: readonly Row[]) {
  const active = rows.filter((row) => row.active === 1)
  const currencies = [...new Set(active.map((row) => row.currency))].sort()
  const native = currencies.map((currency) => ({
    currency,
    ...totalSubscriptionEquivalents(active.filter((row) => row.currency === currency).map(coreRow)),
  }))
  const converted = active.map((row) => {
    const conversion = convertCentavosAsOf({
      amountCentavos: row.amount,
      fromCurrency: row.currency,
      toCurrency: 'MXN',
      asOfDate: TODAY,
      rates: [USD_MXN],
    })
    if (!conversion.complete) throw new Error('fixture rate missing')
    return { ...row, amount: conversion.amountCentavos }
  })
  return { active, native, converted, main: totalSubscriptionEquivalents(converted.map(coreRow)) }
}

function expectMainConversion(mainConversion: Record<string, unknown>, rows: readonly Row[]) {
  const { converted, main } = expectedCosts(rows)
  expect(mainConversion).toMatchObject({
    complete: true,
    monthlyTotal: decimal(main.monthlyCentavos),
    yearlyTotal: decimal(main.yearlyCentavos),
    knownMonthlyTotal: decimal(main.monthlyCentavos),
    knownYearlyTotal: decimal(main.yearlyCentavos),
  })
  // A fractional per-day rate: summed in each surface's row order, so equal up to float noise.
  expect(mainConversion.dailyCostCentavos).toBeCloseTo(main.dailyRateCentavos, 9)
  expect(mainConversion.estimates).toHaveLength(converted.length)
  for (const row of converted) {
    const equivalent = recurringEquivalentCentavos(row.amount, row.cycle, 'subscription')
    expect(mainConversion.estimates).toContainEqual(
      expect.objectContaining({
        id: row.id,
        amountCentavos: row.amount,
        monthlyAmount: decimal(equivalent.monthlyCentavos),
        yearlyAmount: decimal(equivalent.yearlyCentavos),
      })
    )
  }
}

beforeEach(() => {
  tempHome = mkdtempSync(join(tmpdir(), 'shikin-subscription-cost-'))
  vi.stubEnv('HOME', tempHome)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(`${TODAY}T18:00:00Z`))
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT OR REPLACE INTO settings (key, value) VALUES ('main_currency', 'MXN');
    INSERT INTO accounts (id, name, type, currency, balance, account_mode)
      VALUES ('bank', 'Bank', 'checking', 'MXN', ${BALANCE}, 'transactional');
    INSERT INTO categories (id, name, type) VALUES ('food', 'Food', 'expense');
    INSERT INTO manual_exchange_rates
      (id, from_currency, to_currency, rate_decimal, effective_from, supersedes_rate_id, created_at, source_note)
      VALUES ('${USD_MXN.id}', 'USD', 'MXN', '${USD_MXN.rateDecimal}', '${USD_MXN.effectiveFrom}', NULL,
        '${USD_MXN.createdAt}', NULL);
  `)
  useCurrencyStore.setState({
    mainCurrency: 'MXN',
    preferredCurrency: 'MXN',
    manualRates: [USD_MXN],
  })
})
afterEach(() => {
  state.db.close()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(tempHome, { recursive: true, force: true })
})

describe('one subscription cost rule on every surface', () => {
  it('pins probe P and Q to the finance-core totals (sum of listed rows, exact yearly)', () => {
    expect(expectedCosts(P).native).toEqual([
      {
        currency: 'MXN',
        monthlyCentavos: 5749,
        yearlyCentavos: 69000,
        dailyRateCentavos: 1000 / 7 + 1000 / 30 + 1000 / 90 + 1000 / 365,
      },
    ])
    expect(expectedCosts(Q).native).toMatchObject([
      { currency: 'MXN', monthlyCentavos: 999, yearlyCentavos: 12000 },
    ])
  })

  it.each([
    ['probe P', P],
    ['probe Q', Q],
    ['two currencies and a cancelled subscription', MIXED],
  ] as const)('agrees to the centavo per currency on %s', async (label, rows) => {
    seed(rows)
    const { active, native, main } = expectedCosts(rows)
    const nativeTotals = native.map((total) => ({
      currency: total.currency,
      monthlyTotal: decimal(total.monthlyCentavos),
      yearlyTotal: decimal(total.yearlyCentavos),
    }))
    const single = native.length === 1 ? nativeTotals[0]! : null

    // list-subscriptions lists cancelled rows, but totals count only active ones.
    for (const activeOnly of [true, false]) {
      const listed = await run('list-subscriptions', { activeOnly })
      const listedRows = activeOnly ? active : rows
      expect(listed.subscriptions).toHaveLength(listedRows.length)
      for (const row of listedRows) {
        const equivalent = recurringEquivalentCentavos(row.amount, row.cycle, 'subscription')
        expect(listed.subscriptions).toContainEqual(
          expect.objectContaining({
            id: row.id,
            isActive: row.active === 1,
            monthlyAmount: decimal(equivalent.monthlyCentavos),
            yearlyAmount: decimal(equivalent.yearlyCentavos),
          })
        )
      }
      expect(listed.summary).toEqual({
        count: listedRows.length,
        activeCount: active.length,
        inactiveCount: listedRows.length - active.length,
        monthlyTotal: single?.monthlyTotal ?? null,
        yearlyTotal: single?.yearlyTotal ?? null,
        totalsByCurrency: nativeTotals,
      })
      expectMainConversion(listed.mainConversion, rows)
    }

    const spending = await run('get-subscription-spending')
    expect(spending.summary).toEqual({
      activeSubscriptions: active.length,
      monthlyTotal: single?.monthlyTotal ?? null,
      yearlyTotal: single?.yearlyTotal ?? null,
      totalsByCurrency: nativeTotals,
    })
    expect(spending.categories).toEqual(
      nativeTotals.map((total) => ({
        category: 'Food',
        currency: total.currency,
        count: active.filter((row) => row.currency === total.currency).length,
        monthlyTotal: total.monthlyTotal,
        yearlyTotal: total.yearlyTotal,
      }))
    )
    for (const cycle of spending.billingCycles) {
      const group = active.filter(
        (row) => row.currency === cycle.currency && row.cycle === cycle.billingCycle
      )
      expect(cycle).toEqual({
        currency: cycle.currency,
        billingCycle: cycle.billingCycle,
        count: group.length,
        monthlyTotal: decimal(totalSubscriptionEquivalents(group.map(coreRow)).monthlyCentavos),
      })
    }
    expectMainConversion(spending.mainConversion, rows)

    const context = (await run('automation-context', { detail: 'full' })).subscriptions
    expect(context.count).toBe(active.length)
    for (const row of active) {
      const equivalent = recurringEquivalentCentavos(row.amount, row.cycle, 'subscription')
      expect(context.active).toContainEqual(
        expect.objectContaining({
          id: row.id,
          monthlyEquivalent: decimal(equivalent.monthlyCentavos),
          monthlyEquivalentCentavos: equivalent.monthlyCentavos,
          yearlyEquivalent: decimal(equivalent.yearlyCentavos),
          yearlyEquivalentCentavos: equivalent.yearlyCentavos,
        })
      )
    }
    expect(context.summary).toEqual({
      activeCount: active.length,
      monthlyTotalsByCurrency: native.map((total) => ({
        currency: total.currency,
        amount: decimal(total.monthlyCentavos),
        amountCentavos: total.monthlyCentavos,
      })),
      yearlyTotalsByCurrency: native.map((total) => ({
        currency: total.currency,
        amount: decimal(total.yearlyCentavos),
        amountCentavos: total.yearlyCentavos,
      })),
    })

    const request = {
      basis: 'recurring_estimate',
      currency: 'MXN',
      groupBy: 'none',
      asOf: TODAY,
      detail: 'full',
    }
    const summary = await run('get-spending-summary', request)
    expect(summary.subscriptions).toMatchObject({
      complete: true,
      monthlyCentavos: main.monthlyCentavos,
      yearlyCentavos: main.yearlyCentavos,
      nativeTotals: native.map(({ currency, monthlyCentavos, yearlyCentavos }) => ({
        currency,
        monthlyCentavos,
        yearlyCentavos,
      })),
    })
    const frontend = await readScopedReport({
      basis: 'recurring_estimate',
      currency: 'MXN',
      groupBy: 'none',
      window: { asOf: TODAY },
    })
    expect(frontend.result.subscriptions).toEqual(summary.subscriptions)

    // Forecast run-rate: CLI main and native projections, and the app projection.
    const forecast = await run('get-forecasted-cash-flow', { days: 30, detail: 'full' })
    expect(forecast.mainConversion.subscriptions.dailyCostCentavos).toBeCloseTo(
      main.dailyRateCentavos,
      9
    )
    expect(forecast.mainConversion.forecast.dailyBurnRate).toBe(
      decimal(Math.round(main.dailyRateCentavos))
    )
    // Native per-currency projections: every point follows the core run-rate exactly.
    const nativeForecasts = forecast.forecast
      ? [{ currency: 'MXN', ...forecast.forecast }]
      : forecast.forecastsByCurrency
    expect(nativeForecasts.map((row: { currency: string }) => row.currency)).toEqual(
      native.map((total) => total.currency)
    )
    for (const total of native) {
      const projected = nativeForecasts.find(
        (row: { currency: string }) => row.currency === total.currency
      )
      expect(projected.dailyBurnRate).toBe(decimal(Math.round(total.dailyRateCentavos)))
      let balance = total.currency === 'MXN' ? BALANCE : 0
      const expectedPoints = Array.from({ length: 31 }, (_, offset) => {
        if (offset > 0) balance -= total.dailyRateCentavos
        return Math.round(balance)
      })
      expect(
        projected.points.map((point: ForecastPoint) => Math.round(point.projected * 100))
      ).toEqual(expectedPoints)
    }
    expect(mainProjection(forecast)).toEqual(MAIN_PROJECTIONS[label])
  })

  it('reports an invalid stored subscription as unknown on every surface, never 0 or an error', async () => {
    // No schema CHECK guards the sign; writers do. A corrupt row must not price as anything.
    seed([...P, { id: 'corrupt', amount: -500, currency: 'MXN', cycle: 'monthly', active: 1 }])

    const listed = await run('list-subscriptions', { activeOnly: true })
    expect(listed.success).toBe(true)
    expect(listed.subscriptions).toContainEqual(
      expect.objectContaining({ id: 'corrupt', monthlyAmount: null, yearlyAmount: null })
    )
    expect(listed.subscriptions).toContainEqual(
      expect.objectContaining({ id: 'p-weekly', monthlyAmount: 43.33, yearlyAmount: 520 })
    )
    expect(listed.summary).toMatchObject({
      monthlyTotal: null,
      yearlyTotal: null,
      totalsByCurrency: [
        {
          currency: 'MXN',
          monthlyTotal: null,
          yearlyTotal: null,
          reason: 'invalid_subscription_estimate',
        },
      ],
    })
    expect(listed.message).toContain('unavailable')
    for (const mainConversion of [
      listed.mainConversion,
      (await run('get-subscription-spending')).mainConversion,
    ])
      expect(mainConversion).toMatchObject({
        complete: false,
        reason: 'invalid_subscription_estimate',
        invalidSubscriptionIds: ['corrupt'],
        monthlyTotal: null,
        yearlyTotal: null,
        knownMonthlyTotal: 57.49,
        knownYearlyTotal: 690,
        dailyCostCentavos: null,
      })

    const spending = await run('get-subscription-spending')
    expect(spending.summary.totalsByCurrency).toEqual([
      {
        currency: 'MXN',
        monthlyTotal: null,
        yearlyTotal: null,
        reason: 'invalid_subscription_estimate',
      },
    ])
    expect(spending.categories).toEqual([
      expect.objectContaining({ currency: 'MXN', monthlyTotal: null, yearlyTotal: null }),
    ])
    expect(spending.billingCycles).toContainEqual(
      expect.objectContaining({ billingCycle: 'monthly', monthlyTotal: null })
    )
    expect(spending.billingCycles).toContainEqual(
      expect.objectContaining({ billingCycle: 'weekly', monthlyTotal: 43.33 })
    )

    const context = await run('automation-context', { detail: 'full' })
    expect(context.subscriptions.active).toContainEqual(
      expect.objectContaining({
        id: 'corrupt',
        monthlyEquivalent: null,
        monthlyEquivalentCentavos: null,
        yearlyEquivalent: null,
        yearlyEquivalentCentavos: null,
      })
    )
    expect(context.subscriptions.summary.monthlyTotalsByCurrency).toEqual([
      {
        currency: 'MXN',
        amount: null,
        amountCentavos: null,
        reason: 'invalid_subscription_estimate',
      },
    ])
    expect(context.warnings).toContainEqual(
      expect.objectContaining({ section: 'subscriptions', severity: 'warning' })
    )

    const summary = await run('get-spending-summary', {
      basis: 'recurring_estimate',
      currency: 'MXN',
      asOf: TODAY,
      detail: 'full',
    })
    expect(summary.subscriptions).toMatchObject({ complete: false, monthlyCentavos: null })

    const forecast = await run('get-forecasted-cash-flow', { days: 30, detail: 'full' })
    expect(forecast).toMatchObject({
      success: true,
      complete: false,
      reason: 'invalid_subscription_estimate',
      invalidSubscriptionIds: ['corrupt'],
      forecast: null,
      forecastsByCurrency: [],
      mainConversion: { complete: false, forecast: null },
    })
  })

  it('withholds every currency projection for one invalid row', async () => {
    seed([
      ...MIXED,
      { id: 'corrupt-usd', amount: -500, currency: 'USD', cycle: 'monthly', active: 1 },
    ])
    // The valid MXN projection is withheld too, not shown partially.
    expect(await run('get-forecasted-cash-flow', { days: 30, detail: 'full' })).toMatchObject({
      success: true,
      complete: false,
      reason: 'invalid_subscription_estimate',
      invalidSubscriptionIds: ['corrupt-usd'],
      forecast: null,
      forecastsByCurrency: [],
      mainConversion: { complete: false, forecast: null },
    })
  })

  it('leaves active subscriptions on an archived account out of the forecast', async () => {
    seed(P)
    state.db.exec(`
      INSERT INTO accounts (id, name, type, currency, balance, account_mode, is_archived)
        VALUES ('closed', 'Closed', 'checking', 'MXN', 0, 'transactional', 1);
      INSERT INTO subscriptions
        (id, name, amount, currency, billing_cycle, next_billing_date, account_id, category_id, is_active)
        VALUES ('closed-mxn', 'Closed MXN', 5000, 'MXN', 'monthly', '2026-02-01', 'closed', 'food', 1),
               ('closed-usd', 'Closed USD', 999, 'USD', 'weekly', '2026-02-01', 'closed', 'food', 1);
    `)
    const { main } = expectedCosts(P)
    const forecast = await run('get-forecasted-cash-flow', { days: 30, detail: 'full' })
    expect(forecast.forecastsByCurrency).toBeUndefined()
    expect(forecast.forecast.dailyBurnRate).toBe(decimal(Math.round(main.dailyRateCentavos)))
    expect(forecast.mainConversion.subscriptions.dailyCostCentavos).toBeCloseTo(
      main.dailyRateCentavos,
      9
    )
    expect(
      forecast.mainConversion.subscriptions.estimates.map((row: { id: string }) => row.id).sort()
    ).toEqual(P.map((row) => row.id).sort())
    // Same as probe P alone: the archived account's subscriptions add nothing.
    expect(mainProjection(forecast)).toEqual(MAIN_PROJECTIONS['probe P'])
  })
})
