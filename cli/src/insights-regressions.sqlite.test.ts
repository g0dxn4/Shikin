// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { close, execute } from './database.js'
import { seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
import { builtInTools } from './tools.js'

beforeAll(() => {
  seedMcpFixtureLedger()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 5, 18, 12))
  execute('SAVEPOINT insight_test')
})

afterEach(() => {
  execute('ROLLBACK TO insight_test')
  execute('RELEASE insight_test')
  vi.useRealTimers()
})

afterAll(close)

function run(name: string, input: Record<string, unknown> = {}) {
  const tool = builtInTools.find((item) => item.name === name)!
  return tool.execute(tool.schema.parse(input))
}

it('uses scoped budget usage and leaves unknown or mismatched periods unscored', async () => {
  execute('DELETE FROM budgets')
  execute(`INSERT INTO budgets(id, name, amount, currency, period, basis, scope_json) VALUES
    ('scoped', 'Bank only', 500, 'USD', 'monthly', 'gross_cashflow', '{"accountIds":["bank"]}'),
    ('net', 'Net without coverage', 500, 'USD', 'monthly', 'net_consumption', '{"accountIds":["bank"]}'),
    ('weekly', 'Weekly plan', 500, 'USD', 'weekly', 'gross_cashflow', '{"accountIds":["bank"]}'),
    ('yearly', 'Yearly plan', 5000, 'USD', 'yearly', 'gross_cashflow', '{}')`)
  execute(`INSERT INTO transactions(id, account_id, type, amount, currency, description, date, status) VALUES
    ('scoped-charge', 'bank', 'expense', 300, 'USD', 'Bank charge', '2026-06-18', 'posted'),
    ('outside-scope', 'card', 'expense', 2000, 'USD', 'Card charge', '2026-06-18', 'posted'),
    ('before-week', 'bank', 'expense', 100, 'USD', 'Saturday charge', '2026-06-13', 'posted')`)
  const status = await run('get-budget-status', { budgetId: 'scoped' })
  expect(status.budgets[0]).toMatchObject({ spentAmount: 4, isOverBudget: false })

  const health = await run('get-financial-health-score')
  expect(health.mainConversion.budgetComparisons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'scoped',
        spending: expect.objectContaining({ total: 400 }),
        isOverBudget: false,
      }),
      expect.objectContaining({
        id: 'net',
        isOverBudget: null,
        spending: expect.objectContaining({ success: false }),
      }),
      expect.objectContaining({
        id: 'weekly',
        spending: expect.objectContaining({ total: 300 }),
        isOverBudget: false,
      }),
    ])
  )
  expect(health.score.subscores).toContainEqual(
    expect.objectContaining({ name: 'Budget Adherence', weight: 0 })
  )

  const recap = await run('get-spending-recap', { type: 'monthly', period: '2026-06-18' })
  expect(recap.budgetComparisons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'scoped',
        spending: expect.objectContaining({ total: 400 }),
        isOverBudget: false,
      }),
      ...['net', 'weekly', 'yearly'].map((id) =>
        expect.objectContaining({ id, isOverBudget: null })
      ),
    ])
  )
  expect(recap.recap.summary).not.toContain('Over budget on:')
})

it('keeps native subscriptions and forecasts when an asset has no supported conversion', async () => {
  const crypto = await run('create-subscription', {
    name: 'Crypto bill',
    amount: 10,
    currency: 'BTC',
    nextBillingDate: '2026-06-19',
  })
  await run('create-subscription', {
    name: 'Dollar bill',
    amount: 4,
    currency: 'USD',
    nextBillingDate: '2026-06-19',
  })
  const incomplete = {
    complete: false,
    reason: 'unsupported_currency',
    monthlyTotal: null,
    knownMonthlyTotal: 4,
    unsupportedCurrencyIds: [crypto.subscription.id],
    unresolvedIds: [crypto.subscription.id],
  }
  for (const name of ['list-subscriptions', 'get-subscription-spending']) {
    expect(await run(name)).toMatchObject({
      success: true,
      mainConversion: incomplete,
      summary: {
        monthlyTotal: null,
        totalsByCurrency: [
          { currency: 'BTC', monthlyTotal: 10 },
          { currency: 'USD', monthlyTotal: 4 },
        ],
      },
    })
  }
  expect(await run('get-forecasted-cash-flow', { days: 1 })).toMatchObject({
    success: true,
    mainConversion: { complete: false, forecast: null, subscriptions: incomplete },
    forecastsByCurrency: [{ currency: 'BTC' }, { currency: 'USD' }],
  })
})

it('includes today but excludes future charges from every recent anomaly detector', async () => {
  execute(`INSERT INTO transactions(id, account_id, type, amount, currency, description, date, status, is_recurring) VALUES
    ('history-1', 'bank', 'expense', 100, 'USD', 'Equipment', '2026-05-01', 'posted', 0),
    ('history-2', 'bank', 'expense', 200, 'USD', 'Equipment', '2026-05-02', 'posted', 0),
    ('history-3', 'bank', 'expense', 300, 'USD', 'Equipment', '2026-05-03', 'posted', 0),
    ('today-bill', 'bank', 'expense', 500, 'USD', 'Plan', '2026-06-18', 'posted', 1),
    ('today-charge', 'bank', 'expense', 70000, 'USD', 'Appliance', '2026-06-18', 'posted', 0),
    ('future-bill', 'bank', 'expense', 900, 'USD', 'Plan', '2026-06-19', 'posted', 1),
    ('future-appliance', 'bank', 'expense', 70000, 'USD', 'Appliance', '2026-06-19', 'posted', 0),
    ('future-equipment', 'bank', 'expense', 10000, 'USD', 'Equipment', '2026-09-26', 'posted', 0)`)
  const result = await run('get-spending-anomalies')
  expect(result.anomalies.filter((row: { transactionId?: string }) => row.transactionId)).toEqual([
    expect.objectContaining({ type: 'large_transaction', transactionId: 'today-charge' }),
  ])
})

it('refuses anomalies if the oldest month used by the spike baseline is invalid', async () => {
  execute(`INSERT INTO transactions(id, account_id, type, amount, currency, description, date, status)
    VALUES ('malformed', 'bank', 'expense', 800, 'USD', 'Bad allocation', '2026-03-10', 'posted')`)
  execute(`INSERT INTO transaction_splits(id, transaction_id, category_id, amount)
    VALUES ('short-allocation', 'malformed', 'fixture-food', 100)`)
  expect(await run('get-spending-anomalies')).toMatchObject({
    success: false,
    reason: 'invalid_category_allocations',
    anomalies: [],
  })
})

it('averages income over today and exactly 89 previous dates', async () => {
  execute(`INSERT INTO transactions(id, account_id, type, amount, currency, description, date, status) VALUES
    ('one-date-too-old', 'bank', 'income', 900000, 'USD', 'Old payday', '2026-03-20', 'posted'),
    ('oldest-included', 'bank', 'income', 45000, 'USD', 'First included income', '2026-03-21', 'posted'),
    ('through-today', 'bank', 'income', 45000, 'USD', 'Latest included income', '2026-06-18', 'posted')`)
  expect(await run('get-forecasted-cash-flow', { days: 1 })).toMatchObject({
    success: true,
    forecast: { dailyIncome: 10 },
    mainConversion: {
      complete: true,
      realized: { period: { start: '2026-03-21', end: '2026-06-18' }, incomeCentavos: 90000 },
      forecast: { dailyIncome: 10 },
    },
  })
})

it('requires explicit main currency for complete setup without blocking native reads', async () => {
  execute("DELETE FROM settings WHERE key = 'main_currency'")
  expect(await run('setup-status')).toMatchObject({
    setupComplete: false,
    checks: expect.arrayContaining([
      expect.objectContaining({
        key: 'main_currency',
        required: true,
        ok: false,
        hint: expect.stringContaining('set-main-currency'),
      }),
    ]),
  })
  expect(await run('get-spending-summary')).toMatchObject({ reason: 'main_currency_unconfigured' })
  expect(await run('list-accounts')).toMatchObject({
    accounts: expect.arrayContaining([
      expect.objectContaining({ id: 'bank', currency: 'USD', balance: 87.5 }),
    ]),
  })

  await run('set-main-currency', { currency: 'MXN' })
  expect(await run('setup-status')).toMatchObject({
    setupComplete: true,
    checks: expect.arrayContaining([
      expect.objectContaining({ key: 'main_currency', required: true, ok: true }),
    ]),
  })
})
