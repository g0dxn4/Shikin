// @vitest-environment node
import Database from 'better-sqlite3'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
import { generateCashFlowForecast } from '@/lib/forecast-service'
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
  ] as const)('agrees to the centavo per currency on %s', async (_label, rows) => {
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

    const context = (await run('automation-context')).subscriptions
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

    const request = { basis: 'recurring_estimate', currency: 'MXN', groupBy: 'none', asOf: TODAY }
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
    const forecast = await run('get-forecasted-cash-flow', { days: 30 })
    expect(forecast.mainConversion.subscriptions.dailyCostCentavos).toBeCloseTo(
      main.dailyRateCentavos,
      9
    )
    expect(forecast.mainConversion.forecast.dailyBurnRate).toBe(
      decimal(Math.round(main.dailyRateCentavos))
    )
    const nativeForecasts = forecast.forecast
      ? [{ currency: 'MXN', ...forecast.forecast }]
      : forecast.forecastsByCurrency
    expect(
      nativeForecasts.map((row: { currency: string; dailyBurnRate: number }) => ({
        currency: row.currency,
        rate: row.dailyBurnRate,
      }))
    ).toEqual(
      native.map((total) => ({
        currency: total.currency,
        rate: decimal(Math.round(total.dailyRateCentavos)),
      }))
    )
    const app = await generateCashFlowForecast(30)
    expect(app).toMatchObject({
      complete: true,
      currentBalance: BALANCE,
      dailyBurnRate: Math.round(main.dailyRateCentavos),
    })
    expect(app.points.map((point: ForecastPoint) => point.projected)).toEqual(
      forecast.mainConversion.forecast.points.map((point: ForecastPoint) =>
        Math.round(point.projected * 100)
      )
    )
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

    const context = await run('automation-context')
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
    })
    expect(summary.subscriptions).toMatchObject({ complete: false, monthlyCentavos: null })

    const forecast = await run('get-forecasted-cash-flow', { days: 30 })
    expect(forecast).toMatchObject({
      success: true,
      complete: false,
      reason: 'invalid_subscription_estimate',
      invalidSubscriptionIds: ['corrupt'],
      forecast: null,
      forecastsByCurrency: [],
      mainConversion: { complete: false, forecast: null },
    })
    expect(await generateCashFlowForecast(30)).toMatchObject({
      complete: false,
      dailyBurnRate: null,
      points: [],
    })
  })
})

describe('no subscription cycle arithmetic outside finance-core', () => {
  const SOURCE_ROOTS = ['cli/src', 'src']
  const MENTIONS_SUBSCRIPTION_CYCLE = /billing_cycle|billingCycle/
  /** Cycle-factor arithmetic: 52/12, x52, /7, /365, a cycle case computing a number, or a
   * cycle-keyed numeric table. 30/90 alone are not flagged: forecasts average over 90 days. */
  const CYCLE_FACTOR_ARITHMETIC = [
    /52\s*\/\s*12/,
    /\*\s*52\b/,
    /\/\s*(?:7|365)\b/,
    /case\s+'(?:weekly|monthly|quarterly|yearly)'\s*:[^\n]*\n?[^\n]*[*/]\s*\d/,
    /case\s+'(?:weekly|monthly|quarterly|yearly)'\s*:\s*return\s+[\d(]/,
    /\b(?:weekly|quarterly|yearly)\s*:\s*[\d(]/,
  ]
  const hasCycleArithmetic = (text: string) =>
    MENTIONS_SUBSCRIPTION_CYCLE.test(text) &&
    CYCLE_FACTOR_ARITHMETIC.some((pattern) => pattern.test(text))

  it.each([
    [
      'insights monthly multiplier',
      "billing_cycle\nswitch (cycle) {\n    case 'weekly':\n      return 52 / 12\n    case 'quarterly':\n      return 1 / 3",
    ],
    [
      'insights yearly multiplier',
      "billing_cycle\n  switch (cycle) {\n    case 'weekly':\n      return 52\n    case 'quarterly':\n      return 4",
    ],
    [
      'automation-context monthly centavos',
      "billing_cycle\n    case 'weekly':\n      return Math.round((amountCentavos * 52) / 12)",
    ],
    [
      'insights daily cost',
      "billingCycle\n  switch (billingCycle) {\n    case 'weekly':\n      return amount / 7\n    case 'monthly':\n      return amount / 30",
    ],
    [
      'app forecast switch',
      "billing_cycle\n    switch (sub.billing_cycle) {\n      case 'monthly':\n        dailySubscriptionCost += amount / 30\n        break",
    ],
    ['a cycle-keyed table', 'billing_cycle\nconst DAYS = { weekly: 7, monthly: 30 }'],
  ])('the guard catches the deleted %s', (_label, snippet) => {
    expect(hasCycleArithmetic(snippet)).toBe(true)
  })

  it('finds none in shipped CLI or app source', () => {
    const offenders = SOURCE_ROOTS.flatMap((root) =>
      readdirSync(resolve(process.cwd(), root), { recursive: true, encoding: 'utf8' })
        .map((entry) => join(root, entry))
        .filter(
          (path) => /\.(ts|tsx)$/.test(path) && !/\.test\.|__tests__|fixtures|\.d\.ts$/.test(path)
        )
        .filter((path) => hasCycleArithmetic(readFileSync(resolve(process.cwd(), path), 'utf8')))
    )
    expect(offenders).toEqual([])
  })
})
