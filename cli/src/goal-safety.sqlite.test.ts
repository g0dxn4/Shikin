// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { close, execute, query } from './database.js'
import { seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
import { parseToolInput } from './tool-input.js'
import { builtInTools } from './tools/index.js'

async function run(name: string, input: Record<string, unknown> = {}) {
  const tool = builtInTools.find((item) => item.name === name)!
  return tool.execute(parseToolInput(tool.schema, input))
}

beforeAll(() => {
  seedMcpFixtureLedger()
  execute(
    "INSERT INTO manual_exchange_rates (id,from_currency,to_currency,rate_decimal,effective_from,created_at) VALUES ('goal-fx','USD','MXN','20','2020-01-01','2020-01-01T00:00:00Z')"
  )
})
beforeEach(async () => {
  expect(await run('set-main-currency', { currency: 'USD' })).toMatchObject({ success: true })
  execute('DELETE FROM goals')
})
afterAll(() => close())

const snapshot = () => ({
  goals: query('SELECT * FROM goals ORDER BY id'),
  revision: query('SELECT * FROM app_data_state'),
})

async function refused(name: string, input: Record<string, unknown>) {
  const before = snapshot()
  expect(await run(name, input)).toMatchObject({ success: false, reason: 'unsafe_amount' })
  expect(snapshot()).toEqual(before)
}

it('rejects unsafe goal inputs before rounding, withdrawal clamping or writing metadata', async () => {
  const { goal } = await run('create-goal', { name: 'Reserve', targetAmount: 100 })
  for (const amount of [90_071_992_547_409.92, Number.MAX_VALUE]) {
    for (const field of ['targetAmount', 'currentAmount']) {
      await refused('create-goal', { name: 'Huge', targetAmount: 100, [field]: amount })
    }
    for (const field of ['targetAmount', 'currentAmount', 'addAmount', 'withdrawAmount']) {
      await refused('update-goal', { goalId: goal.id, name: 'Changed', [field]: amount })
    }
  }
})

it('adds the last safe centavo exactly once and refuses the next one', async () => {
  const { goal } = await run('create-goal', {
    name: 'Limit',
    targetAmount: 100,
    currentAmount: 90_071_992_547_409.9,
  })
  const input = { goalId: goal.id, addAmount: 0.01 }
  expect(await run('update-goal', input)).toMatchObject({ success: true })
  expect(query('SELECT current_amount FROM goals')).toEqual([
    { current_amount: Number.MAX_SAFE_INTEGER },
  ])
  await refused('update-goal', input)
})

it.each(['targetAmount', 'currentAmount'])(
  'checks %s totals by recorded currency inside writes',
  async (field) => {
    const large = { targetAmount: 100, [field]: 50_000_000_000_000 }
    await run('create-goal', { name: 'First', ...large })
    await refused('create-goal', { name: 'Second', ...large })
    const { goal } = await run('create-goal', { name: 'Small', targetAmount: 100 })
    await refused('update-goal', { goalId: goal.id, ...large })
    expect(await run('set-main-currency', { currency: 'EUR' })).toMatchObject({ success: true })
    expect(await run('create-goal', { name: 'Separate', ...large })).toMatchObject({
      success: true,
    })
    expect(await run('get-goal-status')).toMatchObject({
      success: true,
      summary: { totalGoals: 3 },
    })
  }
)

it.each([
  { count: 1, amount: 90_071_992_547_409.9, nativeTotal: 9_007_199_254_740_990 },
  { count: 2, amount: 3_000_000_000_000, nativeTotal: 600_000_000_000_000 },
])(
  'retains native goal evidence when converting $count goal(s) exceeds safe centavos',
  async ({ count, amount, nativeTotal }) => {
    for (let i = 0; i < count; i++)
      expect(
        await run('create-goal', { name: 'Goal ' + i, targetAmount: amount, currentAmount: amount })
      ).toMatchObject({ success: true })
    expect(await run('set-main-currency', { currency: 'MXN' })).toMatchObject({ success: true })
    const before = snapshot()
    const result = await run('get-goal-status')
    const incomplete = {
      complete: false,
      reason: 'unsafe_amount',
      toCurrency: 'MXN',
      totalCentavos: null,
      knownTotalCentavos: null,
      nativeTotals: [{ currency: 'USD', amountCentavos: nativeTotal }],
    }
    expect(result).toMatchObject({
      success: true,
      summary: { totalGoals: count },
      mainConversion: { target: incomplete, saved: incomplete },
    })
    expect(result.goals[0].mainConversion.saved.complete).toBe(count === 2)
    expect(snapshot()).toEqual(before)
  }
)

it('reports existing unsafe totals without losing other automation context', async () => {
  execute(`INSERT INTO goals (id, name, target_amount, currency) VALUES
    ('a', 'First', 5000000000000000, 'USD'), ('b', 'Second', 5000000000000000, 'USD')`)
  const before = snapshot()
  expect(await run('get-goal-status')).toMatchObject({ success: false, reason: 'unsafe_amount' })
  expect(await run('get-goal-status', { goalId: 'a' })).toMatchObject({ success: true })
  expect(await run('automation-context')).toMatchObject({
    success: true,
    support: { goals: { available: false, summary: null } },
    gaps: expect.arrayContaining([expect.objectContaining({ section: 'support.goals' })]),
  })
  expect(snapshot()).toEqual(before)
})

it('reports individual progress consistently below, at and beyond the target', async () => {
  const { goal } = await run('create-goal', {
    name: 'Reserve',
    targetAmount: 100,
    currentAmount: 99.5,
  })
  expect(goal.progress).toBe(99)
  for (const [currentAmount, progress, completed] of [
    [99.99, 99, false],
    [100, 100, true],
    [120, 100, true],
  ] as const) {
    expect(await run('update-goal', { goalId: goal.id, currentAmount })).toMatchObject({
      goal: { progress },
    })
    expect(await run('get-goal-status')).toMatchObject({
      goals: [{ progress, isCompleted: completed }],
    })
    expect(await run('automation-context', { detail: 'full' })).toMatchObject({
      support: { goals: { goals: [{ progressPercent: progress, completed }] } },
    })
  }
})

it('compares stored centavos when adjacent balances share a major-unit float', async () => {
  const amount = 90_071_992_547_409.88
  const { goal } = await run('create-goal', {
    name: 'Almost',
    targetAmount: amount,
    currentAmount: amount,
  })
  await run('update-goal', { goalId: goal.id, withdrawAmount: 0.01 })
  expect(await run('get-goal-status')).toMatchObject({
    goals: [{ progress: 99, remaining: 0.01, isCompleted: false }],
    summary: { completedGoals: 0 },
  })
})

it('rounds the monthly shortfall up to a centavo from the local calendar day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date(2028, 0, 10, 12))
    execute(`INSERT INTO goals (id, name, target_amount, current_amount, deadline, currency)
             VALUES ('tiny', 'Tiny', 40, 9, '2028-02-10', 'USD')`)
    const before = snapshot()
    expect(await run('get-goal-status')).toMatchObject({
      goals: [{ remaining: 0.31, monthlyNeeded: 0.31, daysRemaining: 31 }],
    })
    expect(snapshot()).toEqual(before)
    vi.setSystemTime(new Date(2028, 0, 1, 12))
    execute("UPDATE goals SET current_amount=23, deadline='2028-01-18' WHERE id='tiny'")
    // 17 centavos over 17/31 of a month is exactly 31 centavos per month.
    expect(await run('get-goal-status')).toMatchObject({
      goals: [{ remaining: 0.17, monthlyNeeded: 0.31, daysRemaining: 17 }],
    })
  } finally {
    vi.useRealTimers()
  }
})
