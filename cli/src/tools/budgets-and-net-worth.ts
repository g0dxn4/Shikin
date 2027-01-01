import {
  centavoPercent,
  budgetAuditSnapshot,
  BudgetDefinitionError,
  MAX_BUDGET_AMOUNT,
  planBudgetHistoryWrite,
  resolveBudgetDefinition,
  resolveBudgetPlanWindow,
  resolveReportWindow,
  type BudgetDefinition,
  type DatedBudgetDefinition,
  type NormalizedReportScope,
} from '@shikin/finance-core'
import { sha256Fingerprint } from '@shikin/finance-core/imports'
import { getCurrencySettings } from '../fx-service.js'
import { mainCurrencySetupNeeded, readCurrentAmounts } from '../dated-read.js'
import {
  budgetReportScope,
  contributorInspection,
  loadBudgetRevisions,
  loadBudgetRevisionsByBudget,
  loadScopedDataset,
  scopedActual,
  storedBudgetScope,
} from '../scoped-report-read.js'
import { readMainOwnershipValuation } from '../valuation-read.js'
import {
  z,
  query,
  execute,
  transaction,
  generateId,
  toCentavos,
  fromCentavos,
  boundedText,
  dayjs,
  positiveMoneyAmount,
  currencyCode,
  resolveCategoryId,
  writeAuditLog,
  applyGateFields,
  applyGatePreview,
  resolveApplyGate,
  DELETE_APPLY_GATE,
  type ToolDefinition,
} from './shared.js'

type BudgetRow = BudgetDefinition & {
  id: string
  category_name: string | null
}
const budgetSelect = `SELECT b.*, c.name AS category_name FROM budgets b LEFT JOIN categories c ON c.id = b.category_id`
const scopeSchema = z
  .object({
    accountIds: z.array(z.string()).optional(),
    excludeAccountIds: z.array(z.string()).optional(),
    categoryIds: z.array(z.string().nullable()).optional(),
    excludeCategoryIds: z.array(z.string().nullable()).optional(),
    tags: z.array(z.string()).optional(),
    excludeTags: z.array(z.string()).optional(),
  })
  .strict()
function budgetIdentifier(label: string) {
  return z
    .string()
    .min(1, `${label} is required`)
    .max(128, `${label} must be 128 characters or fewer`)
    .refine((id) => !!id.trim(), `${label} is required`)
}

const fields = {
  budgetId: budgetIdentifier('Budget ID').describe('Stable budget ID').optional(),
  categoryId: budgetIdentifier('Category ID').describe('Exact category ID').nullable().optional(),
  categoryName: boundedText('Category name', 'Category name', 120).optional(),
  scope: scopeSchema
    .optional()
    .describe('Exact source-account, allocation-category and recognition-tag scope'),
  currency: currencyCode('Stored plan currency; changing it requires amount').optional(),
  basis: z.enum(['gross_cashflow', 'net_consumption']).optional(),
  amount: positiveMoneyAmount('Amount in the plan currency', MAX_BUDGET_AMOUNT).optional(),
  period: z.enum(['weekly', 'monthly', 'yearly']).optional(),
  name: boundedText('Budget name', 'Budget name', 120).optional(),
  active: z.boolean().optional(),
  timeZone: z.string().optional().describe('IANA time zone for the edit date; defaults to local'),
  dryRun: z.boolean().optional().default(false),
}
const upsertFields = {
  ...fields,
  applyToPastPeriods: z
    .boolean()
    .optional()
    .default(false)
    .describe('Use the saved definition for all earlier periods; keeps overridden history in audit'),
  previewToken: boundedText(
    'Budget preview token',
    'Optional token returned by a retroactive dry run; rejects changed or stale previews',
    128
  ).optional(),
}
type BudgetInput = z.infer<z.ZodObject<typeof fields>> &
  Partial<Pick<z.infer<z.ZodObject<typeof upsertFields>>, 'applyToPastPeriods' | 'previewToken'>>

function datedBudgetSnapshot(definition: DatedBudgetDefinition) {
  return {
    amount: fromCentavos(definition.amount),
    amountCentavos: definition.amount,
    currency: definition.currency,
    period: definition.period,
    categoryId: definition.category_id,
    scope: budgetReportScope(definition),
    basis: definition.basis,
  }
}
function budgetSnapshot(
  row: BudgetRow,
  scope: NormalizedReportScope | string = storedBudgetScope(row)
) {
  return budgetAuditSnapshot(row, scope, row.category_name)
}
function findBudget(input: BudgetInput, categoryId: string | null): BudgetRow | null {
  if (input.budgetId)
    return query<BudgetRow>(`${budgetSelect} WHERE b.id = $1`, [input.budgetId])[0] ?? null
  if (categoryId) {
    const rows = query<BudgetRow>(
      `${budgetSelect} WHERE b.category_id = $1 ${input.period ? 'AND b.period = $2' : ''} ORDER BY b.is_active DESC, b.name, b.id LIMIT 2`,
      input.period ? [categoryId, input.period] : [categoryId]
    )
    if (rows.length > 1)
      throw new Error('Multiple budgets match this category. Supply budgetId or period.')
    if (rows.length) return rows[0]
  }
  if (input.name) {
    const rows = query<BudgetRow>(
      `${budgetSelect} WHERE LOWER(b.name) = LOWER($1) ORDER BY b.is_active DESC, b.name, b.id LIMIT 2`,
      [input.name]
    )
    if (rows.length > 1) throw new Error('Multiple budgets match this name. Supply budgetId.')
    return rows[0] ?? null
  }
  return null
}
function budgetCategoryId(input: BudgetInput, categories: readonly { id: string }[]) {
  if (input.categoryId !== undefined) {
    if (input.categoryId !== null && !categories.some(({ id }) => id === input.categoryId))
      throw new Error(`Category ${input.categoryId} not found.`)
    return input.categoryId
  }
  if (!input.categoryName) return null
  const result = resolveCategoryId(input.categoryName)
  if (!result.success) throw new Error(result.message)
  return result.id
}
function saveBudget(input: BudgetInput, mode: 'create' | 'upsert') {
  if (
    mode === 'upsert' &&
    !input.budgetId &&
    !input.name &&
    !input.categoryId &&
    !input.categoryName
  ) {
    return {
      success: false,
      reason: 'budget_stable_match_required',
      message:
        'Provide budgetId, name, categoryId, or categoryName so upsert-budget has a stable match key.',
    }
  }
  const now = new Date()
  const today = resolveReportWindow({ now, timeZone: input.timeZone }).asOf
  return transaction(() => {
    const categories = query<{ id: string; name: string }>('SELECT id, name FROM categories')
    const categoryId = budgetCategoryId(input, categories)
    const existing =
      input.budgetId && mode === 'create'
        ? (query<BudgetRow>(`${budgetSelect} WHERE b.id = $1`, [input.budgetId])[0] ?? null)
        : mode === 'upsert'
          ? findBudget(input, categoryId)
          : null
    let definition: BudgetDefinition
    try {
      definition = resolveBudgetDefinition({
        ...(existing && mode === 'upsert' ? { stored: existing } : {}),
        patch: {
          ...input,
          ...(input.amount !== undefined ? { amountCentavos: toCentavos(input.amount) } : {}),
          ...(input.categoryId !== undefined || input.categoryName !== undefined
            ? { categoryId }
            : {}),
          ...(input.active !== undefined ? { isActive: input.active } : {}),
        },
        mainCurrency:
          query<{ value: string }>("SELECT value FROM settings WHERE key = 'main_currency'")[0]
            ?.value ?? null,
        references: {
          accounts: query<{ id: string }>('SELECT id FROM accounts'),
          categories,
        },
      })
    } catch (error) {
      if (!(error instanceof BudgetDefinitionError)) throw error
      if (error.reason === 'main_currency_unconfigured') return mainCurrencySetupNeeded
      if (error.reason === 'amount_required')
        return { success: false, message: 'amount is required when creating a budget.' }
      return {
        success: false,
        reason: error.reason,
        message:
          'Changing currency requires an explicit new amount; amounts are not converted automatically.',
      }
    }
    const after: BudgetRow = {
      ...definition,
      id: existing?.id ?? input.budgetId ?? generateId(),
      category_name:
        definition.category_id === existing?.category_id
          ? (existing?.category_name ?? null)
          : (categories.find(({ id }) => id === definition.category_id)?.name ?? null),
    }
    let equal =
      existing !== null &&
      ['name', 'amount', 'currency', 'period', 'category_id', 'basis', 'is_active'].every(
        (key) => existing[key as keyof BudgetRow] === after[key as keyof BudgetRow]
      )
    if (equal && existing) {
      try {
        equal =
          JSON.stringify(storedBudgetScope(existing)) === JSON.stringify(storedBudgetScope(after))
      } catch {
        equal = false
      }
    }
    if (mode === 'create' && existing && !equal)
      return {
        success: false,
        reason: 'budget_id_conflict',
        message: 'Budget ID exists with a different definition; use upsert-budget.',
      }
    const applyToPastPeriods = mode === 'upsert' && input.applyToPastPeriods === true
    const { insert, override } = planBudgetHistoryWrite({
      stored: mode === 'upsert' ? existing : null,
      next: after,
      revisions: existing && mode === 'upsert' ? loadBudgetRevisions(existing.id, true) : [],
      today,
      applyToPastPeriods,
    })
    const previewToken =
      applyToPastPeriods && (input.dryRun || input.previewToken !== undefined)
        ? sha256Fingerprint(
            JSON.stringify({
              operation: 'upsert-budget-apply-to-past',
              databaseId: query<{ database_id: string }>(
                'SELECT database_id FROM app_data_state WHERE id = 1'
              )[0].database_id,
              existing,
              next: { ...definition, id: input.budgetId ?? existing?.id ?? null },
              override,
            })
          )
        : undefined
    if (input.previewToken !== undefined && input.previewToken !== previewToken)
      return {
        success: false,
        reason: 'budget_preview_stale',
        message: 'Changed or stale retroactive budget preview. Preview again; no writes applied.',
      }
    const changed = !equal || override.length > 0
    let beforeScope: NormalizedReportScope | string | undefined
    if (existing && mode === 'upsert' && input.scope !== undefined && (input.dryRun || changed)) {
      try {
        beforeScope = storedBudgetScope(existing)
      } catch {
        // Only an explicit upsert replacement may retain damaged before-evidence.
        beforeScope = existing.scope_json
      }
    }
    const action = existing ? 'updated' : 'created'
    const matchedBy = input.budgetId
      ? 'budgetId'
      : existing
        ? categoryId
          ? 'category'
          : 'name'
        : 'new'
    if (input.dryRun)
      return {
        success: true,
        dryRun: true,
        action,
        changed,
        matchedBy,
        wouldCreate: existing ? undefined : budgetSnapshot(after),
        wouldUpdate: existing
          ? {
              budgetId: existing.id,
              before: budgetSnapshot(existing, beforeScope),
              after: budgetSnapshot(after),
            }
          : undefined,
        wouldRecordRevision: insert
          ? { supersededOn: insert.superseded_on, superseded: datedBudgetSnapshot(insert) }
          : null,
        wouldOverrideRevisions: override.map((revision) => ({
          supersededOn: revision.superseded_on,
          origin: revision.origin,
          definition: datedBudgetSnapshot(revision),
        })),
        ...(previewToken === undefined ? {} : { previewToken }),
        message: `Dry run: budget "${after.name}" would be ${action}.`,
      }
    if (changed) {
      if (insert)
        execute(
          `INSERT INTO budget_revisions
           (id, budget_id, superseded_on, amount, currency, period, basis, scope_json, category_id, origin, recorded_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            generateId(),
            after.id,
            insert.superseded_on,
            insert.amount,
            insert.currency,
            insert.period,
            insert.basis,
            insert.scope_json,
            insert.category_id,
            insert.origin,
            now.toISOString(),
          ]
        )
      if (!existing)
        execute(
          `INSERT INTO budgets (id, name, amount, currency, period, category_id, scope_json, basis, is_active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            after.id,
            after.name,
            after.amount,
            after.currency,
            after.period,
            after.category_id,
            after.scope_json,
            after.basis,
            after.is_active,
          ]
        )
      else
        execute(
          `UPDATE budgets SET name=$1, amount=$2, currency=$3, period=$4, category_id=$5, scope_json=$6, basis=$7, is_active=$8,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=$9`,
          [
            after.name,
            after.amount,
            after.currency,
            after.period,
            after.category_id,
            after.scope_json,
            after.basis,
            after.is_active,
            after.id,
          ]
        )
      const rewritesPast = existing !== null && applyToPastPeriods
      const audit = writeAuditLog({
        entity: 'budget',
        entityId: after.id,
        action: existing ? 'update' : 'create',
        before: existing
          ? {
              budget: budgetSnapshot(existing, beforeScope),
              ...(rewritesPast ? { revisions: override } : {}),
            }
          : null,
        after: {
          budget: budgetSnapshot(after),
          ...(rewritesPast ? { appliedToPastPeriods: true } : {}),
        },
      })
      if (override.length) {
        const result = execute(
          `UPDATE budget_revisions SET overridden_at = $1, override_audit_id = $2
           WHERE id IN (SELECT value FROM json_each($3)) AND overridden_at IS NULL`,
          [audit.createdAt, audit.id, JSON.stringify(override.map((revision) => revision.id))]
        )
        if (result.rowsAffected !== override.length)
          throw new Error(`Budget ${after.id} history changed before override; no writes applied.`)
      }
    }
    return {
      success: true,
      action: equal && mode === 'create' ? 'noop' : action,
      changed,
      matchedBy,
      budget: budgetSnapshot(after),
      revision: { recorded: insert !== null, supersededOn: insert?.superseded_on ?? null },
      appliedToPastPeriods: {
        requested: applyToPastPeriods,
        overriddenRevisionCount: override.length,
      },
      message: changed ? `${action} budget "${after.name}".` : `Budget "${after.name}" unchanged.`,
    }
  })
}
const createBudget: ToolDefinition = {
  name: 'create-budget',
  description: 'Create a scoped budget; optional budgetId makes identical replays a no-op.',
  schema: z.object({
    ...fields,
    amount: positiveMoneyAmount('Amount in the plan currency', MAX_BUDGET_AMOUNT),
    period: fields.period.default('monthly'),
  }),
  effects: { idempotent: false, writesTo: ['budgets', 'audit_log', 'app_data_state'] },
  execute: async (input) => saveBudget(input, 'create'),
}
const upsertBudget: ToolDefinition = {
  name: 'upsert-budget',
  description: 'Idempotently create or update a scoped budget.',
  schema: z.object(upsertFields),
  effects: {
    idempotent: true,
    writesTo: ['budgets', 'budget_revisions', 'audit_log', 'app_data_state'],
  },
  execute: async (input) => saveBudget(input, 'upsert'),
}
const SUMMARY_BUDGET_LIMIT = 25

/** How far through the window the budget is, against how much of the limit is used. */
function budgetPace(
  window: { start: string; end: string; asOf: string },
  percentUsed: number | null
) {
  if (percentUsed === null) return null
  const total = dayjs(window.end).diff(window.start, 'day') + 1
  const cutoff = window.asOf < window.end ? window.asOf : window.end
  const elapsed = Math.min(Math.max(dayjs(cutoff).diff(window.start, 'day') + 1, 0), total)
  const elapsedPercent = Math.round((elapsed / total) * 100)
  return {
    elapsedPercent,
    usedPercent: percentUsed,
    status:
      percentUsed > elapsedPercent + 5
        ? ('over_pace' as const)
        : percentUsed < elapsedPercent - 5
          ? ('under_pace' as const)
          : ('on_pace' as const),
  }
}

const getBudgetStatus: ToolDefinition = {
  name: 'get-budget-status',
  description:
    'Inspect budget usage using the definition in force for the plan period. Card payments linked to a card statement are not counted as spending or income.',
  schema: z.object({
    categoryId: z.string().optional(),
    budgetId: z.string().optional(),
    includeInactive: z.boolean().optional().default(false),
    asOf: z.string().optional(),
    start: z.string().optional(),
    end: z.string().optional(),
    through: z.enum(['as_of', 'period_end']).optional(),
    weekStartsOn: z.number().int().min(0).max(6).optional(),
    timeZone: z.string().optional(),
    period: z.enum(['week', 'month', 'year', 'custom']).optional(),
    detail: z
      .enum(['summary', 'full'])
      .optional()
      .default('summary')
      .describe(
        'summary (default): one short row per budget. full: adds contributors, allocations, scoped spending and conversion provenance.'
      ),
  }),
  effects: { readOnly: true, writesTo: [] },
  execute: async (input) =>
    transaction(() => {
      const now = new Date()
      const reference = resolveReportWindow({ asOf: input.asOf, timeZone: input.timeZone, now })
      const condition = input.budgetId
        ? 'b.id = $1'
        : input.includeInactive
          ? '1=1'
          : 'b.is_active = 1'
      const budgets = query<BudgetRow>(
        `${budgetSelect} WHERE ${condition} ORDER BY b.name,b.id`,
        input.budgetId ? [input.budgetId] : []
      )
      if (!budgets.length) return { success: true, budgets: [], message: 'No budgets found.' }
      const revisions = loadBudgetRevisionsByBudget(budgets.map(({ id }) => id))
      const plans = budgets
        .map((budget) => ({
          current: budget,
          ...resolveBudgetPlanWindow({
            budget,
            revisions: revisions.get(budget.id) ?? [],
            window: {
              period: input.period,
              asOf: reference.asOf,
              now,
              start: input.start,
              end: input.end,
              through: input.through,
              weekStartsOn: input.weekStartsOn,
              timeZone: reference.timeZone,
            },
          }),
        }))
        .filter(({ definition }) => !input.categoryId || definition.category_id === input.categoryId)
      if (!plans.length) return { success: true, budgets: [], message: 'No budgets found.' }
      const dataset = loadScopedDataset()
      const mainCurrency = getCurrencySettings().mainCurrency
      const statuses = plans.map((planWindow) => {
        const { current, definition, limitCentavos, comparison, limitSource, window } = planWindow
        const budget: BudgetRow = {
          ...current,
          ...definition,
          category_name:
            definition.category_id === current.category_id
              ? current.category_name
              : (dataset.categories.find(({ id }) => id === definition.category_id)?.name ?? null),
        }
        const result = scopedActual({
          dataset,
          scope: budgetReportScope(definition),
          currency: definition.currency,
          basis: definition.basis,
          window,
          groupBy: 'category',
        })
        const spent = result.budgetUsage.amountCentavos
        const remaining = limitCentavos === null || spent === null ? null : limitCentavos - spent
        const descriptor = {
          budgetId: budget.id,
          asOf: result.window.asOf,
          start: result.window.requested.start ?? result.window.periodStart,
          end: result.window.requested.end ?? result.window.periodEnd,
          through: result.window.through,
          weekStartsOn: result.window.weekStartsOn,
          timeZone: result.window.timeZone,
          period: result.window.period,
        }
        const simpleScope =
          result.scope &&
          !result.scope.accountIds.length &&
          !result.scope.excludeAccountIds.length &&
          !result.scope.excludeCategoryIds.length &&
          !result.scope.tags.length &&
          !result.scope.excludeTags.length &&
          result.scope.categoryIds.length === (budget.category_id ? 1 : 0) &&
          (!budget.category_id || result.scope.categoryIds[0] === budget.category_id)
        const plan = readCurrentAmounts(
          [{ id: budget.id, amountCentavos: definition.amount, currency: definition.currency }],
          mainCurrency
        )
        const mainSpending =
          mainCurrency && simpleScope && budget.basis === 'gross_cashflow'
            ? scopedActual({
                dataset,
                scope: result.scope,
                currency: mainCurrency,
                basis: 'gross_cashflow',
                window,
                groupBy: 'none',
              })
            : null
        const mainComplete = Boolean(
          comparison.limitComparable && plan.complete && mainSpending?.budgetUsage.complete
        )
        return {
          ...budgetSnapshot(budget, result.scope ?? budget.scope_json),
          limitSource,
          ...(limitSource.kind === 'revision'
            ? { currentDefinition: budgetSnapshot(current, budgetReportScope(current)) }
            : {}),
          categoryName:
            budget.category_name ??
            (result.scope?.categoryIds.length === 1 && result.scope.categoryIds[0] === null
              ? 'Uncategorized'
              : result.scope?.categoryIds.length
                ? null
                : 'All categories'),
          complete: result.budgetUsage.complete,
          budgetAmount: limitCentavos === null ? null : fromCentavos(limitCentavos),
          spentAmount: spent === null ? null : fromCentavos(spent),
          knownSpentAmount: fromCentavos(result.budgetUsage.knownAmountCentavos ?? 0),
          remaining: remaining === null ? null : fromCentavos(remaining),
          percentUsed:
            spent === null || limitCentavos === null || limitCentavos === 0
              ? null
              : centavoPercent(spent, limitCentavos),
          isOverBudget: remaining === null ? null : remaining < 0,
          periodStart: result.window.start,
          periodEnd: result.window.end,
          window: result.window,
          comparison,
          definitionPolicy: comparison.definitionPolicy,
          mainComparison: {
            complete: mainComplete,
            policy: 'in_force_plan_today_rate_vs_transaction_date_spending',
            toCurrency: plan.toCurrency,
            plan,
            spending: mainSpending
              ? { ...mainSpending, expenseCentavos: mainSpending.budgetUsage.amountCentavos }
              : null,
            remainingCentavos: mainComplete
              ? plan.totalCentavos! - mainSpending!.budgetUsage.amountCentavos!
              : null,
          },
          spending: result,
          scope: result.scope,
          basis: budget.basis,
          ...contributorInspection(result, descriptor),
        }
      })
      const budgetStatusSummary = (row: (typeof statuses)[number]) => {
        const issue = row.spending.budgetUsage.issues[0]
        return {
          id: row.id,
          name: row.name,
          categoryName: row.categoryName,
          basis: row.basis,
          scope: row.scope,
          isActive: row.isActive,
          period: row.period,
          periodStart: row.periodStart,
          periodEnd: row.periodEnd,
          asOf: row.window.asOf,
          currency: row.currency,
          limitSource: row.limitSource,
          budgetAmount: row.budgetAmount,
          spentAmount: row.spentAmount,
          knownSpentAmount: row.knownSpentAmount,
          remaining: row.remaining,
          percentUsed: row.percentUsed,
          isOverBudget: row.isOverBudget,
          pace: budgetPace(
            {
              start: row.comparison.planPeriodStart,
              end: row.comparison.planPeriodEnd,
              asOf: row.window.asOf,
            },
            row.percentUsed
          ),
          complete: row.complete,
          reason: row.complete
            ? row.comparison.reason
            : issue?.code === 'fx'
              ? 'budget_currency_conversion_required'
              : (issue?.code ?? 'incomplete_usage'),
          issueCount: row.spending.budgetUsage.issues.length,
          mainComparison: {
            complete: row.mainComparison.complete,
            toCurrency: row.mainComparison.toCurrency,
            remainingCentavos: row.mainComparison.remainingCentavos,
          },
        }
      }
      const single = statuses.length === 1 ? statuses[0] : null
      const additive = single && single.comparison.limitComparable
      const totalsByCurrency = [...new Set(statuses.map((row) => row.currency))]
        .sort()
        .map((currency) => ({
          currency,
          complete: Boolean(additive && single?.currency === currency && single.complete),
          totalBudget: additive && single?.currency === currency ? single.budgetAmount : null,
          totalSpent: additive && single?.currency === currency ? single.spentAmount : null,
          totalRemaining: additive && single?.currency === currency ? single.remaining : null,
          overallPercentUsed: additive && single?.currency === currency ? single.percentUsed : null,
          reason:
            statuses.length > 1
              ? 'independent_budgets_nonadditive'
              : (single?.comparison.reason ?? (single?.complete ? null : 'incomplete_usage')),
        }))
      const failureIssue = statuses.flatMap((row) => row.spending.budgetUsage.issues)[0]
      const shownStatuses =
        input.detail === 'full' ? statuses : statuses.slice(0, SUMMARY_BUDGET_LIMIT)
      return {
        success: statuses.every((row) => row.complete),
        reason:
          failureIssue?.code === 'fx'
            ? 'budget_currency_conversion_required'
            : (failureIssue?.code ?? null),
        complete: statuses.every((row) => row.complete),
        detail: input.detail,
        basis: single?.basis ?? null,
        currency: statuses.length === 1 ? (single?.currency ?? null) : null,
        budgets: input.detail === 'full' ? statuses : shownStatuses.map(budgetStatusSummary),
        ...(input.detail === 'full'
          ? {}
          : {
              budgetCount: statuses.length,
              budgetsOmitted: statuses.length - shownStatuses.length,
              detailNote:
                (statuses.length > shownStatuses.length
                  ? `Showing the first ${shownStatuses.length} of ${statuses.length} budgets; pass budgetId or categoryId to inspect others. `
                  : '') +
                'Summary view. Pass detail:"full" for contributors, allocations, scoped spending and conversion provenance.',
            }),
        totalsByCurrency,
        summary: {
          totalBudget: additive ? single.budgetAmount : null,
          totalSpent: additive ? single.spentAmount : null,
          totalRemaining: additive ? single.remaining : null,
          overallPercentUsed: additive ? single.percentUsed : null,
          reason:
            statuses.length > 1
              ? 'independent_budgets_nonadditive'
              : (single?.comparison.reason ?? null),
        },
        message: `${statuses.length} budget(s); independent limits are not additive.`,
      }
    }),
}
// ---------------------------------------------------------------------------
// 19. delete-budget
// ---------------------------------------------------------------------------

const deleteBudget: ToolDefinition = {
  name: 'delete-budget',
  effects: {
    destructive: true,
    writesTo: ['budgets', 'audit_log', 'budget_periods', 'budget_revisions', 'app_data_state'],
  },
  description:
    'Delete a budget, its budget periods and definition history. Previews by default; pass apply:true to delete. This cannot be undone.',
  schema: z.object({
    budgetId: z.string().describe('The ID of the budget to delete'),
    ...applyGateFields('budget deletion'),
  }),
  execute: async ({ budgetId, apply, dryRun }) => {
    const gate = resolveApplyGate({ apply, dryRun }, DELETE_APPLY_GATE)
    if (!gate.success) return gate

    return transaction(() => {
      const existing = query<BudgetRow>(`${budgetSelect} WHERE b.id = $1`, [budgetId])[0]
      if (!existing) return { success: false, message: `Budget ${budgetId} not found.` }
      const revisions = loadBudgetRevisions(budgetId)
      if (!gate.apply) {
        const budgetPeriodCount =
          query<{ count: number }>(
            'SELECT COUNT(*) AS count FROM budget_periods WHERE budget_id = $1',
            [budgetId]
          )[0]?.count ?? 0
        return {
          success: true,
          ...applyGatePreview(
            `Dry run: budget "${existing.name}", its ${budgetPeriodCount} budget period(s), and its ${revisions.length} definition revision(s) would be deleted; no changes were written. This cannot be undone.`,
            'delete it'
          ),
          wouldDelete: {
            id: existing.id,
            name: existing.name,
            budget: budgetSnapshot(existing),
            budgetPeriodCount,
            revisionCount: revisions.length,
            overriddenRevisionCount: revisions.filter(({ overridden_at }) => overridden_at !== null)
              .length,
          },
          undoSupport: 'unsupported_budget_undo',
        }
      }
      const result = execute('DELETE FROM budgets WHERE id = $1', [budgetId])
      if (result.rowsAffected !== 1)
        throw new Error(`Budget ${budgetId} could not be deleted safely.`)
      writeAuditLog({
        entity: 'budget',
        entityId: budgetId,
        action: 'delete',
        before: { budget: budgetSnapshot(existing), revisions },
        after: null,
      })
      return {
        success: true,
        message: `Deleted budget "${existing.name}".`,
        undoSupport: 'unsupported_budget_undo',
        budgetPeriods: 'deleted_by_foreign_key_cascade_not_restorable_by_generic_undo',
        budgetRevisions: 'deleted_by_foreign_key_cascade_not_restorable_by_generic_undo',
      }
    })
  },
}

// ---------------------------------------------------------------------------
// 20. get-net-worth
// ---------------------------------------------------------------------------

const getNetWorth: ToolDefinition = {
  name: 'get-net-worth',
  effects: { readOnly: true, writesTo: [] },
  description:
    'Calculate ownership-aware net worth. Returns native-currency components and only returns a converted total when ownership, verified prices, and FX are complete.',
  schema: z.object({}),
  execute: async () => {
    const valuation = readMainOwnershipValuation()
    const toAmount = (centavos: number | null) =>
      centavos === null ? null : fromCentavos(centavos)

    return {
      success: true,
      complete: valuation.complete,
      currency: valuation.targetCurrency,
      asOfDate: valuation.asOfDate,
      policy: valuation.policy,
      reason: valuation.reason,
      provenance: valuation.provenance,
      netWorth: toAmount(valuation.netWorthCentavos),
      totalAssets: toAmount(valuation.totalAssetsCentavos),
      totalLiabilities: toAmount(valuation.totalLiabilitiesCentavos),
      totalInvestments: toAmount(valuation.totalInvestmentsCentavos),
      nativeTotals: valuation.nativeTotals.map((total) => ({
        currency: total.currency,
        assets: fromCentavos(total.assetsCentavos),
        liabilities: fromCentavos(total.liabilitiesCentavos),
        netWorth: fromCentavos(total.netWorthCentavos),
        investments: fromCentavos(total.investmentsCentavos),
      })),
      missingCurrencies: valuation.missingCurrencies,
      unresolvedAccountIds: valuation.unresolvedAccountIds,
      incompleteHoldingIds: valuation.incompleteHoldingIds,
      accounts: valuation.accounts.map((account) => ({
        ...account,
        rawBalance: fromCentavos(account.rawBalanceCentavos),
        asset: fromCentavos(account.assetCentavos),
        liability: fromCentavos(account.liabilityCentavos),
      })),
      investments: valuation.holdings.map((holding) => ({
        id: holding.id,
        accountId: holding.accountId,
        quantityDecimal: holding.quantityDecimal,
        instrumentKey: holding.instrumentKey,
        value: toAmount(holding.valueCentavos),
        valueCurrency: holding.valueCurrency,
        convertedValue: toAmount(holding.convertedValueCentavos),
        costBasis: toAmount(holding.costBasisCentavos),
        costCurrency: holding.costCurrency,
        gainLoss: toAmount(holding.gainLossCentavos),
        included: holding.included,
        comparisonOnly: holding.comparisonOnly,
        complete: holding.complete,
        reasons: holding.reasons,
      })),
      message: valuation.complete
        ? `Net worth: ${valuation.targetCurrency} ${fromCentavos(valuation.netWorthCentavos ?? 0).toFixed(2)}.`
        : 'Net worth is incomplete. Resolve ownership, verified prices, or missing FX; native components are included.',
    }
  },
}

// ---------------------------------------------------------------------------
// 21. manage-investment
// ---------------------------------------------------------------------------

export const budgetsandnetworthTools: ToolDefinition[] = [
  createBudget,
  upsertBudget,
  getBudgetStatus,
  deleteBudget,
  getNetWorth,
]
