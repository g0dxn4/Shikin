import { describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en/budgets.json'
import es from '@/i18n/locales/es/budgets.json'
import {
  budgetDailyAverage,
  budgetPace,
  budgetProjection,
  budgetUsageStatusCounts,
  budgetUsageVisual,
  largestBudgetContributors,
  type BudgetUsageVisualInput,
} from '@/components/budgets/budget-visual-model'
import { budgetFixture } from './budget-fixture'

function keys(value: unknown, prefix = ''): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [prefix.slice(0, -1)]
  return Object.entries(value).flatMap(([key, child]) => keys(child, `${prefix}${key}.`))
}

const comparable = {
  comparison: { limitComparable: true },
  complete: true,
} satisfies BudgetUsageVisualInput

describe('budget usage visual', () => {
  it('keeps the existing thresholds and caps only the stroke', () => {
    expect(budgetUsageVisual({ ...comparable, percentUsed: 60 })).toMatchObject({
      filled: true,
      percent: 60,
      visualPercent: 60,
      tone: 'success',
      status: 'safe',
    })
    expect(budgetUsageVisual({ ...comparable, percentUsed: 61 })).toMatchObject({
      tone: 'warning',
      status: 'warning',
      visualPercent: 61,
    })
    expect(budgetUsageVisual({ ...comparable, percentUsed: 80 })).toMatchObject({
      tone: 'warning',
      status: 'warning',
    })
    expect(budgetUsageVisual({ ...comparable, percentUsed: 81 })).toMatchObject({
      tone: 'destructive',
      status: 'critical',
      visualPercent: 81,
    })
    expect(budgetUsageVisual({ ...comparable, percentUsed: 140 })).toEqual({
      filled: true,
      percent: 140,
      visualPercent: 100,
      tone: 'destructive',
      status: 'overBudget',
    })
    expect(budgetUsageVisual({ ...comparable, percentUsed: -5 })).toMatchObject({
      filled: true,
      percent: -5,
      visualPercent: 0,
      tone: 'success',
    })
    expect(budgetUsageVisual({ ...comparable, percentUsed: 0 })).toMatchObject({
      filled: true,
      percent: 0,
      visualPercent: 0,
    })
  })

  it('does not fill an incomparable, incomplete, or missing percent', () => {
    const empty = {
      filled: false,
      percent: null,
      visualPercent: null,
      tone: 'unavailable',
      status: 'unavailable',
    }
    expect(
      budgetUsageVisual({
        percentUsed: 90,
        comparison: { limitComparable: false },
        complete: true,
      })
    ).toEqual(empty)
    expect(
      budgetUsageVisual({
        percentUsed: 90,
        comparison: { limitComparable: true },
        complete: false,
      })
    ).toEqual(empty)
    expect(budgetUsageVisual({ ...comparable, percentUsed: null })).toEqual(empty)
    expect(budgetUsageVisual({ percentUsed: 40 })).toEqual(empty)
    expect(budgetUsageVisual({ ...comparable, percentUsed: Number.NaN })).toEqual(empty)
  })

  it('classifies over-budget from exact remaining, not the rounded percent', () => {
    // $100.01 against $100: the percent rounds to 100, the plan is still over.
    expect(budgetUsageVisual({ ...comparable, percentUsed: 100, remaining: -1 })).toMatchObject({
      status: 'overBudget',
      tone: 'destructive',
      percent: 100,
    })
    expect(budgetUsageVisual({ ...comparable, percentUsed: 100, remaining: 0 })).toMatchObject({
      status: 'critical',
    })
    expect(
      budgetUsageStatusCounts([
        { ...comparable, percentUsed: 100, remaining: -1 },
        { ...comparable, percentUsed: 100, remaining: 0 },
      ])
    ).toMatchObject({ over: 1, tight: 1 })
  })

  it('draws the ring from the plan usage completeness, not the full report', () => {
    // Income lacking FX makes the whole report incomplete; the expense usage is still known.
    const plan = budgetFixture({ spent: 5000, percentUsed: 5 })
    plan.result = { ...plan.result!, complete: false }
    expect(budgetUsageVisual(plan)).toMatchObject({ filled: true, percent: 5 })
    expect(budgetUsageVisual({ ...plan, complete: false })).toMatchObject({ filled: false })
  })

  it('counts plans without exposing a combined amount', () => {
    const counts = budgetUsageStatusCounts([
      { ...comparable, percentUsed: 140 },
      { ...comparable, percentUsed: 81 },
      { ...comparable, percentUsed: 20 },
      { percentUsed: 50, comparison: { limitComparable: false }, complete: true },
    ])
    expect(counts).toEqual({ total: 4, over: 1, tight: 1, unavailable: 1 })
    expect(counts).not.toHaveProperty('spent')
    expect(counts).not.toHaveProperty('limit')
    expect(counts).not.toHaveProperty('remaining')
  })

  it('has Spanish copy for every budgets string', () => {
    const english = keys(en)
    const spanish = new Set(keys(es))
    expect(english.filter((key) => !spanish.has(key))).toEqual([])
    expect(es.table.title).toBe('Presupuestos')
    expect(es.kpi.left).toBe('Disponible')
    expect(es.visual.unfilledLabel).toContain('uso no disponible')
    expect(en.visual.capped).toContain('100%')
    expect(en.visual.details).toBe('Details & evidence')
    expect(es.visual.details).toBe('Detalles y evidencia')
  })
})

describe('budget pace', () => {
  it('places even pace at the window end with the guide rounding', () => {
    expect(budgetPace(budgetFixture())).toEqual({
      fraction: 20 / 31,
      elapsedDays: 20,
      observedDays: 20,
      startsAtPlanStart: true,
      totalDays: 31,
      daysLeft: 11,
      paceCentavos: 64516,
    })
    expect(
      budgetPace(budgetFixture({ window: { start: '2026-01-01', end: '2026-01-31' } }))
    ).toMatchObject({ fraction: 1, daysLeft: 0, paceCentavos: 100000 })
  })

  it('has no pace without a comparable limit or inside-period window end', () => {
    expect(budgetPace(budgetFixture({ limitComparable: false, limitCentavos: null }))).toBeNull()
    expect(budgetPace(budgetFixture({ limitCentavos: null }))).toBeNull()
    expect(
      budgetPace(budgetFixture({ window: { start: '2026-02-01', end: '2026-02-03' } }))
    ).toBeNull()
    expect(budgetPace({ limitCentavos: 100, comparison: { limitComparable: true } })).toBeNull()
  })
})

describe('budget average and projection over observed days', () => {
  it('averages a one-day custom window over that day, with no period projection', () => {
    const pace = budgetPace(
      budgetFixture({ window: { start: '2026-01-20', end: '2026-01-20' }, spent: 10000 })
    )!
    expect(pace).toMatchObject({ observedDays: 1, startsAtPlanStart: false, elapsedDays: 20 })
    expect(budgetDailyAverage(10000, pace)).toBe(10000)
    expect(budgetProjection(10000, pace)).toBeNull()
  })

  it('projects only a window that begins with the plan period', () => {
    const pace = budgetPace(budgetFixture())!
    expect(pace).toMatchObject({ observedDays: 20, startsAtPlanStart: true })
    expect(budgetDailyAverage(10000, pace)).toBe(500)
    expect(budgetProjection(10000, pace)).toBe(15500)
    const full = budgetPace(budgetFixture({ window: { start: '2026-01-01', end: '2026-01-31' } }))!
    expect(budgetProjection(10000, full)).toBeNull()
  })

  it('rounds a refund-driven negative average away from zero like a spend', () => {
    const pace = budgetPace(budgetFixture({ window: { start: '2026-01-01', end: '2026-01-02' } }))!
    expect(budgetDailyAverage(-100, pace)).toBe(-50)
    expect(budgetDailyAverage(-99, pace)).toBe(-50)
    expect(budgetDailyAverage(99, pace)).toBe(50)
    expect(budgetDailyAverage(-101, pace)).toBe(-51)
  })
})

describe('largest budget contributors', () => {
  it('ranks by the plan measure of selected allocations and skips unvalued ones', () => {
    const budget = budgetFixture({
      allocations: [
        { id: 'small', date: '2026-01-03', centavos: 1200 },
        { id: 'big', date: '2026-01-04', centavos: 9000 },
        { id: 'refund', date: '2026-01-05', centavos: 0 },
        { id: 'unvalued', date: '2026-01-06', centavos: null },
      ],
    })
    const result = budget.result
    // A second allocation of one parent adds to it; the parent's full amount never does.
    result.allocations.push({ ...result.allocations[0], allocationId: 'small:2' })
    result.contributors[0] = { ...result.contributors[0], nativeParentAmountCentavos: 999999 }

    expect(largestBudgetContributors(result)).toEqual({
      rows: [
        { transactionId: 'big', date: '2026-01-04', centavos: 9000 },
        { transactionId: 'small', date: '2026-01-03', centavos: 2400 },
      ],
      unvalued: 1,
    })
    expect(largestBudgetContributors(result, 1).rows).toHaveLength(1)
    expect(largestBudgetContributors(null)).toEqual({ rows: [], unvalued: 0 })
  })
})
