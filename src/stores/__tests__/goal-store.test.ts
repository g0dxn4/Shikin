import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/database', () => ({
  query: vi.fn(),
  execute: vi.fn(),
  withTransaction: vi.fn(async (fn) => {
    const { query, execute } = await import('@/lib/database')
    return fn({ query, execute })
  }),
}))
vi.mock('@/lib/ulid', () => ({ generateId: vi.fn(() => 'goal-test-id') }))

import { execute, query } from '@/lib/database'
import { useCurrencyStore } from '../currency-store'
import {
  goalStatus,
  orderGoalCollection,
  selectFeaturedGoal,
} from '@/components/goals/goal-presentation'
import { useGoalStore } from '../goal-store'

const mockQuery = vi.mocked(query)
const mockExecute = vi.mocked(execute)

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function form(currency = 'USD') {
  return {
    name: 'Emergency Fund',
    targetAmount: 1000,
    currentAmount: 250,
    deadline: '2026-12-31',
    accountId: 'account-1',
    icon: 'shield',
    color: '#ef4444',
    notes: 'For emergencies',
    currency,
  }
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'goal-1',
    name: 'Vacation Fund',
    target_amount: 200_000,
    current_amount: 100_000,
    deadline: '2027-06-01',
    account_id: 'account-1',
    icon: 'plane',
    color: '#3b82f6',
    notes: null,
    currency: 'USD',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    account_name: 'Savings',
    ...overrides,
  }
}

describe('goal-store durable denomination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useGoalStore.setState({ goals: [], isLoading: false, fetchError: null, error: null })
    useCurrencyStore.setState({
      mainCurrency: 'USD',
      preferredCurrency: 'USD',
      manualRates: [],
      loadRates: vi.fn(async () => {}),
    })
  })

  it('loads native progress and current main conversion without account writes', async () => {
    mockQuery.mockResolvedValueOnce([row()])
    await useGoalStore.getState().fetch()

    expect(useGoalStore.getState().goals[0]).toMatchObject({
      currency: 'USD',
      accountName: 'Savings',
      progress: 50,
      mainConversion: {
        complete: true,
        toCurrency: 'USD',
        target: { amountCentavos: 200_000 },
        saved: { amountCentavos: 100_000 },
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('suppresses a populated delayed read after immutable rate authority changes', async () => {
    const oldRate = {
      id: 'mxn-usd-old',
      fromCurrency: 'MXN',
      toCurrency: 'USD',
      rateDecimal: '0.05',
      effectiveFrom: '2020-01-01',
      supersedesRateId: null,
      createdAt: '',
      sourceNote: null,
    }
    const newRate = {
      ...oldRate,
      id: 'mxn-usd-new',
      rateDecimal: '0.1',
      supersedesRateId: oldRate.id,
    }
    const rows = [row({ currency: 'MXN', target_amount: 10_000, current_amount: 5_000 })]
    useCurrencyStore.setState({
      mainCurrency: 'USD',
      preferredCurrency: 'USD',
      manualRates: [oldRate],
    })
    mockQuery.mockResolvedValueOnce(rows)
    await useGoalStore.getState().fetch()
    expect(useGoalStore.getState().goals[0].mainConversion.target).toMatchObject({
      complete: true,
      amountCentavos: 500,
    })

    const delayed = deferred<typeof rows>()
    mockQuery.mockReturnValueOnce(delayed.promise).mockResolvedValue(rows)
    const staleRefresh = useGoalStore.getState().fetch()
    await vi.waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(2))
    useCurrencyStore.setState({ manualRates: [oldRate, newRate] })
    await vi.waitFor(() => expect(mockQuery).toHaveBeenCalledTimes(3))
    delayed.resolve(rows)
    await staleRefresh

    await vi.waitFor(() =>
      expect(useGoalStore.getState().goals[0].mainConversion.target).toMatchObject({
        complete: true,
        preferredCurrency: 'USD',
        amountCentavos: 1_000,
      })
    )
  })

  it('rejects amounts or currency totals outside the safe range before writing', async () => {
    const { add, update } = useGoalStore.getState()
    const other = row({ target_amount: Number.MAX_SAFE_INTEGER })
    const opened = row({ id: 'goal-2' })
    for (const rows of [[], [other]]) {
      const data = rows.length ? form() : { ...form(), currentAmount: 1e14 }
      mockQuery.mockReset().mockImplementation(async (sql) => {
        if (sql.includes('FROM settings')) return [{ value: 'USD' }]
        if (sql.includes('SELECT * FROM goals')) return [opened]
        return rows
      })
      await expect(add(data)).rejects.toThrow(/safe/i)
      await expect(update('goal-2', data, opened)).rejects.toThrow(/safe/i)
    }
    expect(mockExecute).not.toHaveBeenCalled()
    mockQuery.mockReset()
  })

  it('creates in configured main inside the write transaction', async () => {
    mockQuery.mockResolvedValueOnce([{ value: 'USD' }]).mockResolvedValueOnce([])
    mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 1 })

    await useGoalStore.getState().add(form())

    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO goals'),
      expect.arrayContaining([
        'goal-test-id',
        'Emergency Fund',
        100_000,
        25_000,
        'account-1',
        'USD',
      ])
    )
    expect(mockExecute.mock.calls.some(([sql]) => String(sql).includes('UPDATE accounts'))).toBe(
      false
    )
  })

  it('writes nothing when main is unset or changes while a draft is open', async () => {
    mockQuery.mockResolvedValueOnce([])
    await expect(useGoalStore.getState().add(form())).rejects.toThrow('Configure a main currency')
    expect(mockExecute).not.toHaveBeenCalled()

    mockQuery.mockResolvedValueOnce([{ value: 'EUR' }])
    await expect(useGoalStore.getState().add(form('USD'))).rejects.toThrow(
      'changed while this goal form was open'
    )
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('edits recorded goal-currency values without relabeling or moving bank money', async () => {
    mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 1 })
    const opened = row({ currency: 'EUR' })
    mockQuery.mockResolvedValueOnce([opened]).mockResolvedValueOnce([]).mockResolvedValueOnce([])

    await useGoalStore.getState().update('goal-1', form('EUR'), opened)

    const update = mockExecute.mock.calls[0]
    expect(update[0]).toContain('UPDATE goals SET name = ?, target_amount = ?, current_amount = ?')
    expect(update[0]).not.toContain('currency =')
    expect(update[1]).not.toContain('EUR')
    expect(mockExecute.mock.calls.some(([sql]) => String(sql).includes('UPDATE accounts'))).toBe(
      false
    )
  })

  it('keeps mixed native goal values separate when main conversion is missing', async () => {
    useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'MXN', manualRates: [] })
    mockQuery.mockResolvedValueOnce([
      row({ currency: 'USD' }),
      row({ id: 'goal-2', currency: 'EUR' }),
    ])

    await useGoalStore.getState().fetch()

    expect(useGoalStore.getState().goals.every((goal) => !goal.mainConversion.complete)).toBe(true)
    expect(useGoalStore.getState().goals.map((goal) => goal.currency)).toEqual(['USD', 'EUR'])
  })

  it('keeps an unfinished goal below 100 and completes it only at the target', async () => {
    mockQuery.mockResolvedValueOnce([
      row({ id: 'near', target_amount: 10_000, current_amount: 9_950 }),
      row({ id: 'exact', target_amount: 10_000, current_amount: 10_000 }),
      row({ id: 'over', target_amount: 10_000, current_amount: 12_000 }),
    ])
    await useGoalStore.getState().fetch()

    const byId = new Map(useGoalStore.getState().goals.map((goal) => [goal.id, goal.progress]))
    expect(byId.get('near')).toBeLessThan(100)
    expect(byId.get('near')).toBeGreaterThan(90)
    expect(byId.get('exact')).toBe(100)
    expect(byId.get('over')).toBe(100)

    const goals = useGoalStore.getState().goals
    const near = goals.find((goal) => goal.id === 'near')!
    expect(goalStatus(near).key).not.toBe('completed')
    expect(goalStatus(goals.find((goal) => goal.id === 'exact')!).key).toBe('completed')
    expect(selectFeaturedGoal(goals)?.id).toBe('near')
    expect(orderGoalCollection(goals)[0].id).toBe('near')
  })

  describe('deadline in local calendar days', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    async function daysFor(now: Date, deadline: string) {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(now)
      mockQuery.mockResolvedValueOnce([row({ deadline })])
      await useGoalStore.getState().fetch()
      return useGoalStore.getState().goals[0].daysRemaining
    }

    it('counts tomorrow as one day from midday and from just before midnight', async () => {
      expect(await daysFor(new Date(2026, 11, 10, 12, 0), '2026-12-11')).toBe(1)
      expect(await daysFor(new Date(2026, 11, 10, 23, 59), '2026-12-11')).toBe(1)
    })

    it('counts today as zero all day and yesterday as overdue by one', async () => {
      expect(await daysFor(new Date(2026, 11, 10, 18, 30), '2026-12-10')).toBe(0)
      expect(await daysFor(new Date(2026, 11, 10, 0, 5), '2026-12-09')).toBe(-1)
    })

    it('counts whole days across a month and year boundary', async () => {
      expect(await daysFor(new Date(2026, 11, 31, 9, 0), '2027-01-02')).toBe(2)
    })
  })
})
