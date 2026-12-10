// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import dayjs from 'dayjs'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type * as InsightsModule from './insights.js'
import type * as OsModule from 'node:os'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const tempDirs = new Set<string>()
const cleanupCallbacks = new Set<() => void>()

function cents(amount: number): number {
  return Math.round(amount * 100)
}

function createTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'shikin-insights-sqlite-'))
  tempDirs.add(dir)
  return dir
}

function getDbPath(tempHome: string): string {
  return join(tempHome, '.local', 'share', 'com.asf.shikin', 'shikin.db')
}

function seedDatabase(tempHome: string, seed: (db: Database.Database) => void): string {
  const dbPath = getDbPath(tempHome)
  mkdirSync(join(tempHome, '.local', 'share', 'com.asf.shikin'), { recursive: true })

  const db = new Database(dbPath)
  db.pragma('foreign_keys = ON')
  runHostedTestMigrations(db)
  db.exec('DELETE FROM categories')
  seed(db)
  db.close()

  return dbPath
}

async function loadInsights(tempHome: string): Promise<typeof InsightsModule> {
  vi.resetModules()
  vi.stubEnv('HOME', tempHome)
  vi.stubEnv('XDG_DATA_HOME', '')
  vi.doMock('node:os', async () => {
    const actual = await vi.importActual<typeof OsModule>('node:os')
    return {
      ...actual,
      homedir: () => tempHome,
    }
  })

  const insightsModule = await import('./insights.js')
  const databaseModule = await import('./database.js')
  cleanupCallbacks.add(() => databaseModule.close())
  return insightsModule
}

afterEach(() => {
  for (const cleanup of cleanupCallbacks) cleanup()
  cleanupCallbacks.clear()

  vi.doUnmock('node:os')
  vi.unstubAllEnvs()
  vi.resetModules()

  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  tempDirs.clear()
})

describe('insights summaries with a real temporary SQLite database', () => {
  it('detectSpendingAnomaliesSummary evaluates large thresholds per transaction currency', async () => {
    const tempHome = createTempHome()
    seedDatabase(tempHome, (db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('acct-usd', 'USD Checking', 'checking', 'USD', cents(1_500), 0)
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('acct-brl', 'BRL Cash', 'cash', 'BRL', cents(2_000), 0)

      db.prepare(`INSERT INTO categories (id, name, type) VALUES (?, ?, ?)`).run(
        'cat-food',
        'Food & Dining',
        'expense'
      )

      db.prepare(
        `INSERT INTO transactions
          (id, account_id, category_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, 'expense', ?, ?, ?, ?)`
      ).run(
        'tx-usd-large',
        'acct-usd',
        'cat-food',
        cents(150),
        'USD',
        'Flight booking',
        dayjs().subtract(1, 'day').format('YYYY-MM-DD')
      )

      db.prepare(
        `INSERT INTO transactions
          (id, account_id, category_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, 'expense', ?, ?, ?, ?)`
      ).run(
        'tx-brl-small',
        'acct-brl',
        'cat-food',
        cents(80),
        'BRL',
        'Taxi home',
        dayjs().subtract(2, 'day').format('YYYY-MM-DD')
      )
    })

    const insights = await loadInsights(tempHome)
    const result = await insights.detectSpendingAnomaliesSummary(100)

    expect(result.success).toBe(true)
    expect(result.largeTransactionThresholdCurrencyMode).toBe('per_transaction_currency')
    expect(result.message).toContain('independently within each currency')

    const largeTransactionAnomalies = result.anomalies.filter(
      (anomaly) => anomaly.type === 'large_transaction'
    )
    expect(largeTransactionAnomalies).toEqual([
      expect.objectContaining({
        transactionId: 'tx-usd-large',
        severity: 'medium',
        title: 'Large transaction: Flight booking',
        amount: 150,
      }),
    ])
  }, 60_000)

  it('generateCashFlowForecastSummary returns per-currency forecasts with mixed ledgers', async () => {
    const tempHome = createTempHome()
    seedDatabase(tempHome, (db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('acct-usd', 'USD Checking', 'checking', 'USD', cents(1_000), 0)
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('acct-brl', 'BRL Savings', 'savings', 'BRL', cents(800), 0)

      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'tx-usd-income',
        'acct-usd',
        'income',
        cents(900),
        'USD',
        'Payroll',
        dayjs().subtract(10, 'day').format('YYYY-MM-DD')
      )
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'tx-usd-expense',
        'acct-usd',
        'expense',
        cents(300),
        'USD',
        'Rent',
        dayjs().subtract(5, 'day').format('YYYY-MM-DD')
      )
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'tx-brl-income',
        'acct-brl',
        'income',
        cents(500),
        'BRL',
        'Client payment',
        dayjs().subtract(12, 'day').format('YYYY-MM-DD')
      )
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'tx-brl-expense',
        'acct-brl',
        'expense',
        cents(450),
        'BRL',
        'Groceries',
        dayjs().subtract(4, 'day').format('YYYY-MM-DD')
      )

      db.prepare(
        `INSERT INTO subscriptions
          (id, account_id, name, amount, currency, billing_cycle, next_billing_date, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'sub-usd',
        'acct-usd',
        'Cloud storage',
        cents(20),
        'USD',
        'monthly',
        dayjs().add(5, 'day').format('YYYY-MM-DD'),
        1
      )
      db.prepare(
        `INSERT INTO subscriptions
          (id, account_id, name, amount, currency, billing_cycle, next_billing_date, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'sub-brl',
        'acct-brl',
        'Streaming',
        cents(35),
        'BRL',
        'monthly',
        dayjs().add(7, 'day').format('YYYY-MM-DD'),
        1
      )
    })

    const insights = await loadInsights(tempHome)
    const result = await insights.generateCashFlowForecastSummary(10)
    const forecasts = result.forecastsByCurrency ?? []

    expect(result.success).toBe(true)
    expect(result.forecast).toBeNull()
    expect(forecasts).toHaveLength(2)
    expect(result.message).toContain('apply no FX conversion')
    expect(result.message).toMatch(
      /combined .* projection in mainConversion (uses saved dated rates|is incomplete)/
    )
    expect(forecasts.map((forecast) => forecast.currency).sort()).toEqual(['BRL', 'USD'])
    expect(forecasts).toEqual([
      expect.objectContaining({
        currency: 'BRL',
        currentBalance: 800,
        dailyIncome: 5.56,
        dailyBurnRate: 5,
        minBalance: { amount: 800, date: dayjs().format('YYYY-MM-DD') },
        dangerDates: [],
        points: expect.arrayContaining([
          expect.objectContaining({ date: dayjs().format('YYYY-MM-DD'), projected: 800 }),
          expect.objectContaining({
            date: dayjs().add(10, 'day').format('YYYY-MM-DD'),
            projected: 805.56,
          }),
        ]),
      }),
      expect.objectContaining({
        currency: 'USD',
        currentBalance: 1000,
        dailyIncome: 10,
        dailyBurnRate: 3.33,
        minBalance: { amount: 1000, date: dayjs().format('YYYY-MM-DD') },
        dangerDates: [],
        points: expect.arrayContaining([
          expect.objectContaining({ date: dayjs().format('YYYY-MM-DD'), projected: 1000 }),
          expect.objectContaining({
            date: dayjs().add(10, 'day').format('YYYY-MM-DD'),
            projected: 1066.67,
          }),
        ]),
      }),
    ])
  }, 60_000)

  it('calculateFinancialHealthScoreSummary reports mixed-currency scores explicitly', async () => {
    const tempHome = createTempHome()
    seedDatabase(tempHome, (db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('sav-usd', 'USD Savings', 'savings', 'USD', cents(3_000), 0)
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('sav-brl', 'BRL Savings', 'savings', 'BRL', cents(1_200), 0)
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('cc-usd', 'USD Credit Card', 'credit_card', 'USD', -cents(400), 0)
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('cc-credit', 'Card with positive credit', 'credit_card', 'USD', cents(5_000), 0)

      const thisMonth = dayjs().format('YYYY-MM-DD')
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run('tx-usd-inc', 'sav-usd', 'income', cents(2_000), 'USD', 'Salary', thisMonth)
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run('tx-usd-exp', 'sav-usd', 'expense', cents(800), 'USD', 'Rent', thisMonth)
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run('tx-brl-inc', 'sav-brl', 'income', cents(1_200), 'BRL', 'Freelance', thisMonth)
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run('tx-brl-exp', 'sav-brl', 'expense', cents(700), 'BRL', 'Bills', thisMonth)
    })

    const insights = await loadInsights(tempHome)
    const result = await insights.calculateFinancialHealthScoreSummary()
    const scoresByCurrency = result.score.scoresByCurrency ?? []

    expect(result.success).toBe(true)
    expect(result.score.mixedCurrency).toBe(true)
    expect(result.score.overall).toBeNull()
    expect(result.score.omittedSubscores).toContain('Budget Adherence')
    expect(scoresByCurrency).toHaveLength(2)
    expect(scoresByCurrency).toEqual([
      expect.objectContaining({
        currency: 'BRL',
        overall: 91,
        grade: 'A',
        omittedSubscores: ['Budget Adherence'],
        subscores: expect.arrayContaining([
          expect.objectContaining({ name: 'Savings Rate', score: 100 }),
          expect.objectContaining({ name: 'Debt-to-Income', score: 100 }),
          expect.objectContaining({ name: 'Emergency Fund', score: 100 }),
          expect.objectContaining({ name: 'Spending Consistency', score: 50 }),
        ]),
      }),
      expect.objectContaining({
        currency: 'USD',
        overall: 81,
        grade: 'B',
        omittedSubscores: ['Budget Adherence'],
        subscores: expect.arrayContaining([
          expect.objectContaining({ name: 'Savings Rate', score: 100 }),
          expect.objectContaining({ name: 'Debt-to-Income', score: 60 }),
          expect.objectContaining({ name: 'Emergency Fund', score: 100 }),
          expect.objectContaining({ name: 'Spending Consistency', score: 50 }),
        ]),
      }),
    ])
    expect(result.message).toContain('Budget adherence is omitted')
  }, 60_000)

  it('withholds forecast, health, and anomaly results when eligible split evidence is malformed', async () => {
    const tempHome = createTempHome()
    seedDatabase(tempHome, (db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES ('acct', 'Checking', 'checking', 'USD', 100000, 0)`
      ).run()
      db.prepare(
        `INSERT INTO categories (id, name, type) VALUES ('split-category', 'Split fixture', 'expense')`
      ).run()
      db.prepare(
        `INSERT INTO transactions
          (id, account_id, type, amount, currency, description, date)
         VALUES ('split', 'acct', 'expense', 1000, 'USD', 'Split expense', ?)`
      ).run(dayjs().format('YYYY-MM-DD'))
      db.prepare(
        `INSERT INTO transaction_splits (id, transaction_id, category_id, amount)
         VALUES ('split-a', 'split', 'split-category', 400), ('split-b', 'split', 'split-category', 500)`
      ).run()
    })

    const insights = await loadInsights(tempHome)
    for (const result of [
      await insights.generateCashFlowForecastSummary(10),
      await insights.calculateFinancialHealthScoreSummary(),
      await insights.detectSpendingAnomaliesSummary(100),
    ]) {
      expect(result).toMatchObject({
        success: false,
        complete: false,
        reason: 'invalid_category_allocations',
        transactionIds: ['split'],
      })
    }
  }, 60_000)

  it('excludes staged and technical rows from forecast and anomaly evidence', async () => {
    const tempHome = createTempHome()
    seedDatabase(tempHome, (db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES ('acct', 'Checking', 'checking', 'USD', 100000, 0)`
      ).run()
      const insert = db.prepare(
        `INSERT INTO transactions
          (id, account_id, type, amount, currency, description, date, ledger_treatment, transaction_kind)
         VALUES (?, 'acct', 'expense', ?, 'USD', ?, ?, ?, ?)`
      )
      const date = dayjs().subtract(1, 'day').format('YYYY-MM-DD')
      insert.run('ordinary', 9000, 'Ordinary', date, 'normal', 'standard')
      insert.run('staged', 999999, 'Staged', date, 'staged_no_balance_impact', 'standard')
      insert.run('technical', 999999, 'Technical', date, 'normal', 'reconciliation_bridge')
    })

    const insights = await loadInsights(tempHome)
    const forecast = await insights.generateCashFlowForecastSummary(1)
    const anomalies = await insights.detectSpendingAnomaliesSummary(1000)

    expect(forecast.success).toBe(true)
    expect(forecast.forecast?.dailyBurnRate).toBe(1)
    expect(anomalies.success).toBe(true)
    expect(anomalies.anomalies).toEqual([])
  }, 60_000)

  it('reads a mixed-currency weekly recap without writing, then explicitly saves it', async () => {
    const tempHome = createTempHome()
    const dbPath = seedDatabase(tempHome, (db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('acct-usd', 'USD Checking', 'checking', 'USD', cents(2_500), 0)
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('acct-brl', 'BRL Checking', 'checking', 'BRL', cents(2_500), 0)
      db.prepare(`INSERT INTO categories (id, name, type) VALUES (?, ?, ?)`).run(
        'cat-food',
        'Food & Dining',
        'expense'
      )

      db.prepare(
        `INSERT INTO transactions (id, account_id, category_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'wk-usd-exp',
        'acct-usd',
        'cat-food',
        'expense',
        cents(120),
        'USD',
        'Market',
        dayjs().subtract(2, 'day').format('YYYY-MM-DD')
      )
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'wk-usd-inc',
        'acct-usd',
        'income',
        cents(900),
        'USD',
        'Payroll',
        dayjs().subtract(1, 'day').format('YYYY-MM-DD')
      )
      db.prepare(
        `INSERT INTO transactions (id, account_id, category_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'wk-brl-exp',
        'acct-brl',
        'cat-food',
        'expense',
        cents(80),
        'BRL',
        'Feira',
        dayjs().subtract(3, 'day').format('YYYY-MM-DD')
      )
      db.prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        'wk-brl-inc',
        'acct-brl',
        'income',
        cents(400),
        'BRL',
        'Consulting',
        dayjs().subtract(1, 'day').format('YYYY-MM-DD')
      )
    })

    const insights = await loadInsights(tempHome)
    const result = (await insights.generateSpendingRecapSummary(
      'weekly',
      dayjs().format('YYYY-MM-DD')
    )) as { success: boolean; totalsByCurrency: Array<{ currency: string }>; message: string }

    expect(result.success).toBe(true)
    expect(result.totalsByCurrency).toHaveLength(2)
    expect(result.message).toContain('no FX conversion was applied')

    const readDb = new Database(dbPath, { readonly: true, fileMustExist: true })
    expect(readDb.prepare('SELECT COUNT(*) AS total FROM recaps').get()).toEqual({ total: 0 })
    readDb.close()
    const { financialInsightsTools } = await import('./tools/financial-insights.js')
    await financialInsightsTools
      .find((tool) => tool.name === 'save-spending-recap')!
      .execute({ type: 'weekly', period: dayjs().format('YYYY-MM-DD') })

    const db = new Database(dbPath, { readonly: true, fileMustExist: true })
    try {
      const recapCount = db.prepare('SELECT COUNT(*) AS total FROM recaps').get() as {
        total: number
      }
      expect(recapCount.total).toBe(1)

      const recap = db.prepare('SELECT type, title, summary FROM recaps LIMIT 1').get() as {
        type: string
        title: string
        summary: string
      }
      expect(recap.type).toBe('weekly')
      expect(recap.title).toContain('Weekly Recap')
      expect(recap.summary).toContain('spans 2 currencies')
      expect(recap.summary).toContain('USD: spent $120.00 and earned $900.00.')
      expect(recap.summary).toContain('BRL: spent R$80.00 and earned R$400.00.')

      const persisted = db
        .prepare('SELECT period_start, period_end, highlights_json FROM recaps LIMIT 1')
        .get() as {
        period_start: string
        period_end: string
        highlights_json: string
      }
      expect(persisted.period_start).toBe(dayjs().subtract(6, 'day').format('YYYY-MM-DD'))
      expect(persisted.period_end).toBe(dayjs().format('YYYY-MM-DD'))
      expect(JSON.parse(persisted.highlights_json)).toEqual([
        { label: 'BRL Spent', value: 'R$80.00', change: '+100%' },
        { label: 'BRL Earned', value: 'R$400.00', change: '+100%' },
        { label: 'USD Spent', value: '$120.00', change: '+100%' },
        { label: 'USD Earned', value: '$900.00', change: '+100%' },
      ])
    } finally {
      db.close()
    }
  }, 60_000)
})
