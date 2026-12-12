import { describe, expect, it } from 'vitest'
import {
  budgetAuditSnapshot,
  planBudgetHistoryWrite,
  projectScopedReport,
  resolveBudgetPlanWindow,
  resolveBudgetScope,
  resolveReportWindow,
  type BudgetRevision,
  type DatedBudgetDefinition,
  type ReportWindowInput,
} from './index.js'

const stored: DatedBudgetDefinition = {
  amount: 12_000,
  currency: 'MXN',
  period: 'monthly',
  basis: 'gross_cashflow',
  scope_json: '{ "tags": ["food"] }',
  category_id: 'groceries',
}
const next = { ...stored, amount: 18_000 }
const today = '2026-12-20'
function revision(day: string, patch: Partial<BudgetRevision> = {}): BudgetRevision {
  return {
    ...stored,
    id: `rev-${day}`,
    budget_id: 'food',
    superseded_on: day,
    origin: 'recorded',
    recorded_at: `${day}T12:00:00Z`,
    overridden_at: null,
    override_audit_id: null,
    ...patch,
  }
}
const baseline = revision('2026-11-15', { origin: 'upgrade_baseline' })
const overridden = revision(today, {
  overridden_at: '2026-12-20T16:00:00Z',
  override_audit_id: 'a',
})

describe('planning a budget edit', () => {
  it('records both money units and dangling scope in audit evidence without relabeling', () => {
    const row = { ...stored, id: 'food', name: 'Food', amount: 12_345, is_active: 0 }
    expect(budgetAuditSnapshot(row, row.scope_json)).toEqual({
      id: 'food',
      name: 'Food',
      amount: 123.45,
      amountCentavos: 12_345,
      currency: 'MXN',
      period: 'monthly',
      categoryId: 'groceries',
      categoryName: null,
      scope: '{ "tags": ["food"] }',
      basis: 'gross_cashflow',
      isActive: false,
    })
  })
  it.each([
    { amount: 14_000 },
    { currency: 'EUR' },
    { period: 'weekly' as const },
    { basis: 'net_consumption' as const },
    { scope_json: '{}' },
    { category_id: null },
  ])('copies the old dated fields together when changing %o', (change) => {
    const row = { ...stored, id: 'food', name: 'Food', is_active: 1 }
    expect(
      planBudgetHistoryWrite({ stored: row, next: { ...row, ...change }, revisions: [], today })
    ).toEqual({ insert: { ...stored, superseded_on: today, origin: 'recorded' }, override: [] })
  })

  it('records neither creation nor changes to the current name and active flag', () => {
    const row = { ...stored, name: 'Food', is_active: 1 }
    const rename = { ...row, name: 'Old food', is_active: 0 }
    expect(
      planBudgetHistoryWrite({ stored: row, next: rename, revisions: [baseline], today })
    ).toEqual({ insert: null, override: [] })
    expect(
      planBudgetHistoryWrite({ stored: null, next, revisions: [], today, applyToPastPeriods: true })
    ).toEqual({ insert: null, override: [] })
  })

  it('protects the baseline on upgrade day and does not backdate later edits across zones', () => {
    const edit = { stored, next, revisions: [baseline] }
    expect(planBudgetHistoryWrite({ ...edit, today: baseline.superseded_on }).insert).toBeNull()
    const now = new Date('2026-12-01T10:30:00Z')
    const east = resolveReportWindow({ now, timeZone: 'Pacific/Kiritimati' }).asOf
    const west = resolveReportWindow({ now, timeZone: 'Pacific/Pago_Pago' }).asOf
    expect([east, west]).toEqual(['2026-12-02', '2026-11-30'])
    expect(planBudgetHistoryWrite({ ...edit, today: east }).insert?.superseded_on).toBe(
      '2026-12-02'
    )
    const revisions = [revision(east), baseline]
    expect(planBudgetHistoryWrite({ stored, next, revisions, today: east }).insert).toBeNull()
    expect(planBudgetHistoryWrite({ stored, next, revisions, today: west }).insert).toBeNull()
  })

  it('overrides only active rows even with no dated change and leaves a same-day slot', () => {
    const prior = revision('2026-12-01')
    const revisions = [overridden, baseline, prior]
    const edit = { stored, revisions, today, applyToPastPeriods: true }
    for (const saved of [next, stored]) {
      expect(planBudgetHistoryWrite({ ...edit, next: saved })).toEqual({
        insert: null,
        override: [baseline, prior],
      })
    }
    expect(planBudgetHistoryWrite({ ...edit, revisions: [overridden], next: stored })).toEqual({
      insert: null,
      override: [],
    })
    expect(planBudgetHistoryWrite({ stored, next, revisions: [overridden], today })).toEqual({
      insert: { ...stored, origin: 'recorded', superseded_on: today },
      override: [],
    })
  })
})

describe('resolving one budget plan for a report', () => {
  function plan(
    window: ReportWindowInput,
    revisions: BudgetRevision[] = [revision(today)],
    budget = next
  ) {
    return resolveBudgetPlanWindow({ budget, revisions, window })
  }

  it('uses the last edit in a period, not the cutoff day or the first matching row', () => {
    const revisions = [
      revision('2027-01-01', { amount: 16_000 }),
      overridden,
      revision(today, { id: 'later', amount: 14_000 }),
      revision('2026-12-01'),
    ]
    expect(plan({ asOf: '2026-11-05' }, revisions)).toMatchObject({
      definition: stored,
      limitCentavos: 12_000,
      limitSource: { kind: 'revision', supersededOn: '2026-12-01', provenance: 'recorded' },
    })
    expect(plan({ asOf: '2026-12-10' }, revisions)).toMatchObject({
      window: { start: '2026-12-01', end: '2026-12-10', periodEnd: '2026-12-31' },
      limitCentavos: 16_000,
      limitSource: { kind: 'revision', supersededOn: '2027-01-01', provenance: 'recorded' },
      comparison: {
        limitComparable: true,
        planPeriodStart: '2026-12-01',
        planPeriodEnd: '2026-12-31',
        definitionPolicy: 'definition_in_force_at_plan_period_end',
        reason: null,
      },
    })
    expect(plan({ asOf: '2027-01-01' }, revisions)).toMatchObject({
      limitCentavos: 18_000,
      limitSource: { kind: 'current', supersededOn: null, provenance: 'recorded' },
    })
  })

  it('includes an edit on the final day but never one on the next civil day', () => {
    const input = { asOf: '2026-11-10', start: '2026-11-05', end: '2026-11-10' }
    expect(plan(input, [revision('2026-11-30')]).limitCentavos).toBe(18_000)
    expect(plan(input, [revision('2026-12-01')]).limitCentavos).toBe(12_000)
  })

  it('does not replace the upgrade assumption with an edit on the very same day', () => {
    expect(plan({ asOf: '2026-10-31' }, [baseline])).toMatchObject({
      definition: stored,
      limitCentavos: 12_000,
      limitSource: { kind: 'revision', supersededOn: '2026-11-15', provenance: 'upgrade_baseline' },
    })
    expect(plan({ asOf: '2026-11-01' }, [baseline])).toMatchObject({
      definition: next,
      limitCentavos: 18_000,
      limitSource: { kind: 'current', supersededOn: null, provenance: 'recorded' },
    })
    const replaced = {
      ...baseline,
      overridden_at: overridden.overridden_at,
      override_audit_id: 'a',
    }
    expect(plan({ asOf: '2026-10-31' }, [replaced, overridden])).toMatchObject({
      definition: next,
      limitSource: { kind: 'current', provenance: 'recorded' },
    })
  })

  it('uses the reader’s week start and the writer’s civil day across the date line', () => {
    const weekly = { ...next, period: 'weekly' as const }
    const revisions = [revision(today, { period: 'weekly' })] // Sunday, Dec 20
    const now = new Date('2026-12-19T10:30:00Z')
    const west = { timeZone: 'Pacific/Pago_Pago', now }
    const east = { timeZone: 'Pacific/Kiritimati', now }
    expect(plan(west, revisions, weekly)).toMatchObject({
      window: { period: 'week', asOf: '2026-12-18', periodEnd: '2026-12-19' },
      limitCentavos: 12_000,
    })
    expect(plan({ ...west, weekStartsOn: 1 }, revisions, weekly)).toMatchObject({
      window: { asOf: '2026-12-18', periodEnd: '2026-12-20' },
      limitCentavos: 18_000,
    })
    expect(plan(east, revisions, weekly)).toMatchObject({
      window: { asOf: '2026-12-20', periodEnd: '2026-12-26' },
      limitCentavos: 18_000,
    })
  })

  it('applies November changes to the whole year, including a partial month within it', () => {
    const yearly = { ...next, period: 'yearly' as const }
    const revisions = [revision('2026-11-10', { period: 'yearly' })]
    expect(plan({ asOf: '2025-10-15' }, revisions, yearly)).toMatchObject({
      window: { period: 'year' },
      limitCentavos: 12_000,
    })
    expect(plan({ asOf: '2026-01-01' }, revisions, yearly).limitCentavos).toBe(18_000)
    expect(plan({ asOf: '2026-02-10', period: 'month' }, revisions, yearly).limitCentavos).toBe(
      18_000
    )
  })

  it('keeps a historical default month and explicit month aligned across a period switch', () => {
    const weekly = { ...next, period: 'weekly' as const, currency: 'EUR', scope_json: '{}' }
    const revisions = [revision(today)]
    const before = { asOf: '2026-12-10' }
    const implicit = plan(before, revisions, weekly)
    expect(implicit).toEqual(plan({ ...before, period: 'month' }, revisions, weekly))
    expect(implicit).toMatchObject({
      definition: stored,
      window: { period: 'month', end: '2026-12-10' },
      limitCentavos: null,
      comparison: { limitComparable: false, reason: 'plan_period_changed_within_window' },
      limitSource: { kind: 'revision', supersededOn: today },
    })
    expect(
      plan({ ...before, start: '2026-12-03', end: '2026-12-05' }, revisions, weekly)
    ).toMatchObject({
      definition: stored,
      limitCentavos: null,
      comparison: { reason: 'plan_period_changed_within_window' },
    })
    expect(plan({ asOf: '2026-11-27' }, revisions, weekly)).toMatchObject({
      window: { period: 'month' },
      limitCentavos: 12_000,
    })
    expect(plan({ asOf: today }, revisions, weekly)).toMatchObject({
      window: { period: 'week' },
      definition: weekly,
      limitCentavos: 18_000,
    })
  })

  it('does not substitute a future yearly plan for a historical week', () => {
    const yearly = { ...next, period: 'yearly' as const, currency: 'EUR' }
    const revisions = [revision(today, { period: 'weekly' })]
    const input = { asOf: '2026-12-18', weekStartsOn: 1 }
    expect(plan(input, revisions, yearly)).toMatchObject({
      definition: { period: 'weekly', currency: 'MXN' },
      window: { period: 'week', start: '2026-12-14', end: '2026-12-18' },
      comparison: { reason: 'plan_period_changed_within_window', planPeriodEnd: today },
      limitCentavos: null,
    })
    expect(plan({ ...input, through: 'period_end' }, revisions, yearly)).toMatchObject({
      definition: yearly,
      window: { period: 'week', end: today },
      comparison: { reason: 'plan_period_changed_within_window', planPeriodEnd: '2026-12-31' },
      limitCentavos: null,
    })
  })

  it.each(['2026-12-10', '2026-12-20', '2026-12-22'])(
    'refuses a window spanning a weekly to monthly switch with cutoff %s',
    (asOf) => {
      const revisions = [revision(today, { period: 'weekly' })]
      const window = { start: '2026-12-01', end: '2026-12-22', asOf }
      expect(plan(window, revisions)).toMatchObject({
        window: { end: asOf },
        definition: { period: asOf < today ? 'weekly' : 'monthly' },
        limitCentavos: null,
        comparison: { limitComparable: false, reason: 'plan_period_changed_within_window' },
      })
    }
  )

  it('includes the day a cadence starts but not the prior plan on that same day', () => {
    const revisions = [revision(today, { period: 'weekly' })]
    expect(plan({ start: '2026-12-19', end: today, asOf: today }, revisions)).toMatchObject({
      limitCentavos: null,
      comparison: { reason: 'plan_period_changed_within_window' },
    })
    expect(plan({ start: today, end: '2026-12-22', asOf: '2026-12-22' }, revisions)).toMatchObject({
      definition: next,
      limitCentavos: 18_000,
      comparison: { limitComparable: true, reason: null },
    })
  })

  it.each(['2026-12-01', '2026-12-31'])(
    'detects a temporary cadence even when both endpoints have the same period (cutoff %s)',
    (asOf) => {
      const revisions = [
        revision(today, { period: 'weekly' }),
        revision('2026-12-10'),
        revision('2026-12-22', { amount: 15_000 }),
      ]
      expect(plan({ asOf }, revisions)).toMatchObject({
        limitCentavos: null,
        comparison: { reason: 'plan_period_changed_within_window' },
      })
    }
  )

  it('ignores overridden cadence changes while applying later edits across the full month', () => {
    const revisions = [{ ...overridden, period: 'weekly' as const }, revision('2026-12-15')]
    expect(plan({ asOf: '2026-12-01' }, revisions)).toMatchObject({
      definition: next,
      limitCentavos: 18_000,
      comparison: { reason: null },
    })
  })

  it('applies a plan with no revisions to earlier full and partial periods', () => {
    const earlier = { asOf: '2026-03-10', start: '2026-01-01', end: '2026-01-31' }
    for (const window of [earlier, { asOf: '2026-01-10' }]) {
      expect(plan(window, [])).toMatchObject({
        definition: next,
        limitCentavos: 18_000,
        comparison: { limitComparable: true, planPeriodEnd: '2026-01-31' },
        limitSource: { kind: 'current', supersededOn: null, provenance: 'recorded' },
      })
    }
  })

  it('does not turn a cross-plan request into a comparable partial window by clipping', () => {
    expect(plan({ asOf: '2026-12-02', start: '2026-12-01', end: '2027-01-03' })).toMatchObject({
      window: { end: '2026-12-02', periodEnd: '2027-01-03' },
      limitCentavos: null,
      comparison: { limitComparable: false, reason: 'cross_plan_period_window' },
    })
  })

  it('keeps the old denomination, basis and dangling category instead of broadening scope', () => {
    const current = {
      ...next,
      currency: 'EUR',
      basis: 'net_consumption' as const,
      scope_json: '{}',
      category_id: null,
    }
    const result = plan({ asOf: '2026-11-20' }, [revision(today)], current)
    expect(result.definition).toEqual(stored)
    const { scope_json, category_id, currency, basis } = result.definition
    const { scope } = resolveBudgetScope({
      storedScope: JSON.parse(scope_json),
      storedCategoryId: category_id,
    })
    const report = projectScopedReport({
      scope,
      currency,
      basis,
      window: result.window,
      dataset: {
        accounts: [],
        categories: [],
        transactions: [],
        splits: [],
        classifications: [],
        coverage: [],
        rates: [],
        activePaymentLinks: [],
      },
    })
    expect(report.budgetUsage).toMatchObject({ complete: false, amountCentavos: null })
  })
})
