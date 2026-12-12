import type { BudgetDefinition } from './budget-definition.js'
import { assertFxDate } from './fx.js'
import type { NormalizedReportScope } from './report-scope.js'
import {
  reportPeriodBounds,
  resolveCalendarWindow,
  type ReportWindow,
  type ReportWindowInput,
  type ScopedBudgetPeriod,
} from './report-window.js'

export type DatedBudgetDefinition = Omit<BudgetDefinition, 'name' | 'is_active'>

export interface BudgetRevision extends DatedBudgetDefinition {
  id: string
  budget_id: string
  superseded_on: string
  origin: 'recorded' | 'upgrade_baseline'
  recorded_at: string
  overridden_at: string | null
  override_audit_id: string | null
}

/** Stable audit and automation boundary: amount is in major units, never converted. */
export function budgetAuditSnapshot(
  row: BudgetDefinition & { id: string },
  scope: NormalizedReportScope | string,
  categoryName?: string | null
) {
  return {
    id: row.id,
    name: row.name,
    amount: row.amount / 100,
    amountCentavos: row.amount,
    currency: row.currency,
    period: row.period,
    categoryId: row.category_id,
    categoryName: categoryName ?? null,
    scope,
    basis: row.basis,
    isActive: row.is_active === 1,
  }
}

// Do not spread an entire SQL row: it may include a different id, name or audit metadata.
function datedFields(row: DatedBudgetDefinition): DatedBudgetDefinition {
  const { amount, currency, period, basis, scope_json, category_id } = row
  return { amount, currency, period, basis, scope_json, category_id }
}

/** Plan one budget's mutation, without allocating identifiers or changing stored evidence. */
export function planBudgetHistoryWrite(input: {
  stored: DatedBudgetDefinition | null
  next: DatedBudgetDefinition
  revisions: readonly BudgetRevision[]
  today: string
  applyToPastPeriods?: boolean
}): {
  insert: (DatedBudgetDefinition & { superseded_on: string; origin: 'recorded' }) | null
  override: BudgetRevision[]
} {
  const { stored, next, revisions, today } = input
  if (!stored) return { insert: null, override: [] }
  if (input.applyToPastPeriods) {
    return { insert: null, override: revisions.filter((row) => row.overridden_at === null) }
  }
  if (
    stored.amount === next.amount &&
    stored.currency === next.currency &&
    stored.period === next.period &&
    stored.basis === next.basis &&
    stored.scope_json === next.scope_json &&
    stored.category_id === next.category_id
  ) {
    return { insert: null, override: [] }
  }
  assertFxDate(today)
  // If the writer is behind the latest civil day, clamping onto that day would
  // hit the same active slot. Preserve its first snapshot, even on upgrade day.
  if (revisions.some((row) => row.overridden_at === null && row.superseded_on >= today)) {
    return { insert: null, override: [] }
  }
  return {
    insert: { ...datedFields(stored), superseded_on: today, origin: 'recorded' },
    override: [],
  }
}

export interface BudgetLimitSource {
  kind: 'current' | 'revision'
  supersededOn: string | null
  provenance: BudgetRevision['origin']
}

export interface BudgetPlanWindow {
  window: ReportWindow
  definition: DatedBudgetDefinition
  limitCentavos: number | null
  limitSource: BudgetLimitSource
  comparison: {
    limitComparable: boolean
    planPeriodStart: string
    planPeriodEnd: string
    definitionPolicy: 'definition_in_force_at_plan_period_end'
    reason: 'cross_plan_period_window' | 'plan_period_changed_within_window' | null
  }
}

function reportPeriod(period: ScopedBudgetPeriod) {
  switch (period) {
    case 'weekly':
      return 'week'
    case 'monthly':
      return 'month'
    case 'yearly':
      return 'year'
    default:
      throw new Error('Unsupported budget period.')
  }
}

// A same-day replacement already governs that day. The earliest later active
// snapshot holds the definition it replaced, irrespective of database ordering.
function revisionAt(revisions: readonly BudgetRevision[], day: string) {
  let found: BudgetRevision | null = null
  for (const row of revisions) {
    if (
      row.overridden_at === null &&
      row.superseded_on > day &&
      (!found || row.superseded_on < found.superseded_on)
    ) {
      found = row
    }
  }
  return found
}

/** Resolve a single budget's revisions without moving the spending cutoff.
 * A later same-period edit governs the whole period. A change of cadence
 * cannot supply a comparable limit or retroactively change the report scope.
 */
export function resolveBudgetPlanWindow(input: {
  budget: DatedBudgetDefinition
  revisions: readonly BudgetRevision[]
  window?: ReportWindowInput
}): BudgetPlanWindow {
  const { budget, revisions } = input
  // Only implicit windows need a lookup to choose their period. Reuse it
  // when the spending cutoff is that same civil day.
  let selected: BudgetRevision | null | undefined
  const window = resolveCalendarWindow(input.window ?? {}, (asOf) => {
    selected = revisionAt(revisions, asOf)
    return reportPeriod((selected ?? budget).period)
  })
  if (selected === undefined || window.asOf !== window.end) {
    selected = revisionAt(revisions, window.end)
  }
  const period = (selected ?? budget).period
  const calendarPeriod = reportPeriod(period)
  const plan =
    calendarPeriod === window.period
      ? { start: window.periodStart, end: window.periodEnd }
      : reportPeriodBounds(calendarPeriod, window.start, window.weekStartsOn)
  // Cover the requested span even if clipped, and the full plan end for partial usage.
  // A snapshot superseded on the start date governs no day in this interval. Every
  // later boundary contributes its preceding definition, even for a switch and back.
  const crossesPeriods = window.periodEnd > plan.end
  const end = crossesPeriods ? window.periodEnd : plan.end
  const last = selected && selected.superseded_on <= end ? revisionAt(revisions, end) : selected
  const changedPeriod =
    (last ?? budget).period !== period ||
    revisions.some(
      (row) =>
        row.overridden_at === null &&
        row.period !== period &&
        row.superseded_on > window.start &&
        row.superseded_on <= end
    )
  let reason: BudgetPlanWindow['comparison']['reason'] = null
  if (changedPeriod) reason = 'plan_period_changed_within_window'
  else if (crossesPeriods) reason = 'cross_plan_period_window'
  else selected = last
  const definition = datedFields(selected ?? budget)
  return {
    window,
    definition,
    limitCentavos: reason === null ? definition.amount : null,
    limitSource: {
      kind: selected ? 'revision' : 'current',
      supersededOn: selected?.superseded_on ?? null,
      provenance: selected?.origin ?? 'recorded',
    },
    comparison: {
      limitComparable: reason === null,
      planPeriodStart: plan.start,
      planPeriodEnd: plan.end,
      definitionPolicy: 'definition_in_force_at_plan_period_end',
      reason,
    },
  }
}
