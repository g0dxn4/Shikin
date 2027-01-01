import {
  loadScopedDataset,
  scopedActual,
  scopedEstimate,
  contributorInspection,
  flatDatedConversions,
} from '../scoped-report-read.js'
import { getCurrencySettings } from '../fx-service.js'
import {
  centavoPercent,
  normalizeReportScope,
  resolveReportWindow,
  sumScopedCentavos,
} from '@shikin/finance-core'
import {
  z,
  query,
  transaction,
  fromCentavos,
  isoDate,
  getCategoryIdentity,
  DELETED_CATEGORY,
  type ToolDefinition,
} from './shared.js'

const SUMMARY_TOP_CATEGORIES = 5
const SUMMARY_LIST_LIMIT = 10

/** Largest rows first within each currency; amounts in different currencies never compete. */
function topPerCurrency<T extends { currency: string }>(
  rows: readonly T[],
  amountOf: (row: T) => number,
  perCurrency: number
): T[] {
  const seen = new Map<string, number>()
  return [...rows]
    .sort((a, b) => a.currency.localeCompare(b.currency) || amountOf(b) - amountOf(a))
    .filter((row) => {
      const count = (seen.get(row.currency) ?? 0) + 1
      seen.set(row.currency, count)
      return count <= perCurrency
    })
}

interface CategoryRow {
  currency: string
  categoryId: string | null
  amountCentavos: number
  transactionCount?: number
  percentage?: number
}

/**
 * Top rows per currency plus one remainder row per currency, so the rows always add up to the
 * currency's total: `categoryId: null` with `isRemainder: true` is "the other categories", not
 * the uncategorized bucket.
 */
function topWithRemainder<T extends CategoryRow>(
  rows: readonly T[],
  perCurrency: number,
  grossTotals: ReadonlyMap<string, number | null> | null
) {
  const amountOf = (row: T) => row.amountCentavos
  const top = topPerCurrency(rows, amountOf, perCurrency)
  const shown = new Set<T>(top)
  const rest = new Map<string, T[]>()
  for (const row of rows)
    if (!shown.has(row)) rest.set(row.currency, [...(rest.get(row.currency) ?? []), row])
  const remainders = [...rest].map(([currency, hidden]) => {
    const centavos = sumScopedCentavos(hidden.map(amountOf))
    const denominator = grossTotals?.get(currency)
    const label = `${hidden.length} other ${hidden.length === 1 ? 'category' : 'categories'}`
    return {
      currency,
      categoryId: null,
      isRemainder: true,
      categoryCount: hidden.length,
      amountCentavos: centavos,
      ...(grossTotals
        ? {
            category: label,
            categoryKey: '__other_categories__',
            transactionCount: sumScopedCentavos(hidden.map((row) => row.transactionCount ?? 0)),
            percentage: denominator ? centavoPercent(centavos, denominator) : 0,
          }
        : {}),
    }
  })
  return { rows: [...top, ...remainders], truncated: remainders.length > 0 }
}

function pagedReport<
  T extends { allocations: unknown[]; conversions: unknown[]; contributors: unknown[] },
>(result: T, offset: number | undefined, limit: number | undefined) {
  if (offset === undefined && limit === undefined) return result
  const start = offset ?? 0
  const end = limit === undefined ? undefined : start + limit
  return {
    ...result,
    allocations: result.allocations.slice(start, end),
    conversions: result.conversions.slice(start, end),
    contributors: result.contributors.slice(start, end),
  }
}

interface EstimateProjection {
  allocations: unknown[]
  groups: Array<{
    key: string | null
    complete: boolean
    known: unknown
    monthlyCentavos: number | null
    yearlyCentavos: number | null
    sourceIds: string[]
  }>
}

/** Keeps completeness, totals and issues; drops per-source allocations and source id lists. */
function summarizeEstimate<
  T extends { recurringRules: EstimateProjection; subscriptions: EstimateProjection },
>(estimate: T) {
  const source = <P extends EstimateProjection>(projection: P) => {
    const { allocations, groups, ...rest } = projection
    return {
      ...rest,
      allocationCount: allocations.length,
      groupCount: groups.length,
      groups: groups
        .slice(0, SUMMARY_LIST_LIMIT)
        .map(({ key, complete, known, monthlyCentavos, yearlyCentavos, sourceIds }) => ({
          key,
          complete,
          known,
          monthlyCentavos,
          yearlyCentavos,
          sourceCount: sourceIds.length,
        })),
    }
  }
  return {
    ...estimate,
    recurringRules: source(estimate.recurringRules),
    subscriptions: source(estimate.subscriptions),
  }
}

export const getSpendingSummary: ToolDefinition = {
  name: 'get-spending-summary',
  description:
    'Scoped gross, net consumption, or separate recurring planning equivalents. Card payments linked to a card statement are not counted as spending or income.',
  schema: z.object({
    basis: z
      .enum(['gross_cashflow', 'net_consumption', 'recurring_estimate'])
      .optional()
      .default('gross_cashflow'),
    period: z.enum(['week', 'month', 'year', 'custom']).optional(),
    startDate: isoDate('Inclusive start date').optional(),
    endDate: isoDate('Inclusive end date').optional(),
    start: isoDate('Inclusive start date').optional(),
    end: isoDate('Inclusive end date').optional(),
    asOf: isoDate('Reference date').optional(),
    through: z.enum(['as_of', 'period_end']).optional(),
    weekStartsOn: z.number().int().min(0).max(6).optional(),
    timeZone: z.string().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    scope: z
      .object({
        accountIds: z.array(z.string()).optional(),
        excludeAccountIds: z.array(z.string()).optional(),
        categoryIds: z.array(z.string().nullable()).optional(),
        excludeCategoryIds: z.array(z.string().nullable()).optional(),
        tags: z.array(z.string()).optional(),
        excludeTags: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    groupBy: z.enum(['category', 'account', 'month', 'none']).optional().default('category'),
    detail: z
      .enum(['summary', 'full'])
      .optional()
      .default('summary')
      .describe(
        'summary (default): totals, completeness, scope and top categories. full: adds allocations, conversions, contributors and provenance under report.'
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .describe(
        'With detail:"full", page size for report allocations, conversions and contributors.'
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('With detail:"full", starting row for the paged report lists.'),
  }),
  effects: { readOnly: true, writesTo: [] },
  execute: async (input) => {
    if (input.detail === 'summary' && (input.limit !== undefined || input.offset !== undefined))
      return {
        success: false,
        reason: 'detail_full_required',
        message: 'limit and offset page the full report; also pass detail: "full".',
      }
    const start = input.start ?? input.startDate
    const end = input.end ?? input.endDate
    if (input.period === 'custom' && (!start || !end))
      return {
        success: false,
        message: 'Custom spending summaries require both startDate and endDate.',
      }
    if (start && end && start > end)
      return {
        success: false,
        message: 'Custom spending summaries require startDate to be on or before endDate.',
      }
    return transaction(() => {
      const full = input.detail === 'full'
      if (
        (input.start && input.startDate && input.start !== input.startDate) ||
        (input.end && input.endDate && input.end !== input.endDate)
      )
        return { success: false, message: 'Conflicting start/end aliases.' }
      const window = resolveReportWindow({
        period: input.period,
        start: input.start ?? input.startDate,
        end: input.end ?? input.endDate,
        asOf: input.asOf,
        through: input.through,
        weekStartsOn: input.weekStartsOn,
        timeZone: input.timeZone,
      })
      const currency = input.currency ?? getCurrencySettings().mainCurrency
      if (!currency)
        return {
          success: false,
          reason: 'main_currency_unconfigured',
          message: 'Supply currency or configure main currency.',
        }
      const dataset = loadScopedDataset()
      const scope = normalizeReportScope(input.scope)
      if (input.basis === 'recurring_estimate') {
        const estimate = scopedEstimate({
          dataset,
          scope,
          currency,
          groupBy: input.groupBy,
          asOf: window.asOf,
        })
        return {
          success: true,
          ...(full ? estimate : summarizeEstimate(estimate)),
          detail: input.detail,
          window,
          period: { start: window.start, end: window.end },
          totalExpenses: null,
          totalIncome: null,
          netSavings: null,
          combinedEstimate: null,
          message:
            'Separate current-definition recurring equivalents; sources may overlap and are not actual spending.',
        }
      }
      const result = scopedActual({
        dataset,
        scope,
        currency,
        basis: input.basis,
        groupBy: input.groupBy,
        window,
      })
      const cents = (value: number | null) => (value === null ? null : fromCentavos(value))
      const expense = cents(result.totals.expenseCentavos),
        income = cents(result.totals.incomeCentavos)
      const descriptor = {
        scope: result.scope,
        basis: result.basis,
        currency,
        period: window.period,
        asOf: window.asOf,
        start: window.requested.start ?? window.periodStart,
        end: window.requested.end ?? window.periodEnd,
        through: window.through,
        weekStartsOn: window.weekStartsOn,
        timeZone: window.timeZone,
      }
      // Compatibility aliases are derived exclusively from selected core allocations.
      // Native amounts are never added across currencies or mistaken for converted totals.
      const nativeGross = result.nativeTotals.map(({ currency: nativeCurrency, known }) => {
        const totalExpenses = fromCentavos(known.expenseCentavos ?? 0)
        const totalIncome = fromCentavos(known.incomeCentavos ?? 0)
        return {
          currency: nativeCurrency,
          totalExpenses,
          totalIncome,
          netSavings: fromCentavos((known.incomeCentavos ?? 0) - (known.expenseCentavos ?? 0)),
        }
      })
      const nativeNet = result.nativeTotals.map(({ currency: nativeCurrency, known }) => ({
        currency: nativeCurrency,
        consumptionCentavos: known.consumptionCentavos ?? 0,
        earnedIncomeCentavos: known.earnedIncomeCentavos ?? 0,
        otherIncomeCentavos: known.otherIncomeCentavos ?? 0,
        principalRecoveryCentavos: known.principalRecoveryCentavos ?? 0,
        assetAcquisitionCentavos: known.assetAcquisitionCentavos ?? 0,
      }))
      // A missing currency cannot identify a common unit. Keep those allocations
      // in the report and issues, outside every native subtotal.
      const nativeRows = result.allocations.filter((row) => row.currency)
      const nativeCategories = [
        ...new Set(
          nativeRows
            .filter(
              (row) =>
                row.nativeAmounts.consumptionCentavos !== null &&
                row.nativeAmounts.consumptionCentavos !== 0
            )
            .map((row) => JSON.stringify([row.currency, row.categoryId]))
        ),
      ]
        .sort()
        .map((key) => {
          const [nativeCurrency, categoryId] = JSON.parse(key) as [string, string | null]
          const amountCentavos = sumScopedCentavos(
            nativeRows
              .filter((row) => row.currency === nativeCurrency && row.categoryId === categoryId)
              .map((row) => row.nativeAmounts.consumptionCentavos ?? 0)
          )
          return { currency: nativeCurrency, categoryId, amountCentavos }
        })
      const expenseRows = nativeRows.filter(
        (row) =>
          row.nativeAmounts.expenseCentavos !== null && row.nativeAmounts.expenseCentavos !== 0
      )
      const grossTotals = new Map(
        result.nativeTotals.map((row) => [row.currency, row.known.expenseCentavos] as const)
      )
      const legacyGrossCategories =
        input.groupBy === 'category'
          ? [...new Set(expenseRows.map((row) => JSON.stringify([row.currency, row.categoryId])))]
              .sort()
              .map((key) => {
                const [nativeCurrency, categoryId] = JSON.parse(key) as [string, string | null]
                const rows = expenseRows.filter(
                  (row) => row.currency === nativeCurrency && row.categoryId === categoryId
                )
                const amountCentavos = sumScopedCentavos(
                  rows.map((row) => row.nativeAmounts.expenseCentavos ?? 0)
                )
                const denominator = grossTotals.get(nativeCurrency)
                const categoryName =
                  categoryId === null
                    ? 'Uncategorized'
                    : ((
                        dataset.categories.find((row) => row.id === categoryId) as
                          | { id: string; name?: string }
                          | undefined
                      )?.name ?? DELETED_CATEGORY)
                return {
                  currency: nativeCurrency,
                  categoryId,
                  ...getCategoryIdentity(categoryId, categoryName),
                  amountCentavos,
                  transactionCount: new Set(rows.map((row) => row.transactionId)).size,
                  percentage: denominator ? centavoPercent(amountCentavos, denominator) : 0,
                }
              })
          : []
      const flatConversions = flatDatedConversions(result.conversions)
      const conversionReason = result.complete
        ? null
        : (result.issues[0]?.code ?? 'incomplete_report')
      const convertedNet = {
        complete: result.complete,
        currency,
        toCurrency: currency,
        consumptionCentavos: result.totals.consumptionCentavos,
        earnedIncomeCentavos: result.totals.earnedIncomeCentavos,
        otherIncomeCentavos: result.totals.otherIncomeCentavos,
        principalRecoveryCentavos: result.totals.principalRecoveryCentavos,
        assetAcquisitionCentavos: result.totals.assetAcquisitionCentavos,
        knownConsumptionCentavos: result.known.consumptionCentavos,
        knownEarnedIncomeCentavos: result.known.earnedIncomeCentavos,
        knownOtherIncomeCentavos: result.known.otherIncomeCentavos,
        knownPrincipalRecoveryCentavos: result.known.principalRecoveryCentavos,
        knownAssetAcquisitionCentavos: result.known.assetAcquisitionCentavos,
        classificationComplete: result.classificationComplete,
        coverageComplete: result.coverage.complete,
        unresolvedClassificationIds: result.unresolvedClassificationIds,
        conversion: {
          complete: flatConversions.every((entry) => entry.complete),
          toCurrency: currency,
          unresolvedIds: flatConversions
            .filter((entry) => !entry.complete)
            .map((entry) => entry.id)
            .sort(),
          ...(full
            ? {
                converted: flatConversions,
                totalCentavos: null,
                reason:
                  'Full parent conversion totals are not selected allocation totals; use report.totals.',
              }
            : {}),
        },
        reason: conversionReason,
        uncoveredAccountIds: result.coverage.uncoveredAccountIds,
        policy: result.fxPolicy,
        ...(full && input.groupBy === 'category'
          ? {
              byCategory: result.groups.map((group) => ({
                categoryId: group.key,
                amountCentavos: group.totals.consumptionCentavos,
                knownAmountCentavos: group.known.consumptionCentavos,
              })),
            }
          : {}),
      }
      const categories: CategoryRow[] =
        input.basis === 'net_consumption' ? nativeCategories : legacyGrossCategories
      const shownCategories = full
        ? { rows: categories, truncated: false }
        : topWithRemainder(
            categories,
            SUMMARY_TOP_CATEGORIES,
            input.basis === 'net_consumption' ? null : grossTotals
          )
      const accountNames = new Map(
        input.groupBy === 'account'
          ? query<{ id: string; name: string }>('SELECT id, name FROM accounts').map((row) => [
              row.id,
              row.name,
            ])
          : []
      )
      const groupKeyOf = (row: { accountId: string | null; date: string }) =>
        input.groupBy === 'account'
          ? row.accountId
          : input.groupBy === 'month'
            ? row.date.slice(0, 7)
            : null
      const nativeFields =
        input.basis === 'net_consumption'
          ? ([
              'consumptionCentavos',
              'earnedIncomeCentavos',
              'otherIncomeCentavos',
              'principalRecoveryCentavos',
              'assetAcquisitionCentavos',
            ] as const)
          : (['expenseCentavos', 'incomeCentavos'] as const)
      // Account, month and no-grouping reports have no category rows: keep their breakdown here.
      const summaryGroups =
        input.groupBy === 'category'
          ? []
          : result.groups.map((group) => {
              const rows = nativeRows.filter((row) => groupKeyOf(row) === group.key)
              return {
                key: group.key,
                label:
                  input.groupBy === 'account'
                    ? (accountNames.get(group.key as string) ?? group.key)
                    : (group.key ?? 'All selected activity'),
                complete: group.complete,
                totals: group.totals,
                nativeTotals: [...new Set(rows.map((row) => row.currency))]
                  .sort()
                  .map((nativeCurrency) => ({
                    currency: nativeCurrency,
                    ...Object.fromEntries(
                      nativeFields.map((field) => [
                        field,
                        sumScopedCentavos(
                          rows
                            .filter((row) => row.currency === nativeCurrency)
                            .flatMap((row) => row.nativeAmounts[field] ?? [])
                        ),
                      ])
                    ),
                  })),
              }
            })
      const shownIssues = result.issues.slice(0, SUMMARY_LIST_LIMIT)
      return {
        success: input.basis === 'net_consumption' || result.complete,
        reason: conversionReason,
        detail: input.detail,
        complete: result.complete,
        basis: result.basis,
        currency: result.currency,
        scope: result.scope,
        groupBy: result.groupBy,
        definitionPolicy: result.definitionPolicy,
        fxPolicy: result.fxPolicy,
        // Net reports list native totals here; the converted seven-field object is
        // `mainConversion` (summary) or `report.totals` (full).
        totals: input.basis === 'net_consumption' ? nativeNet : result.totals,
        known: result.known,
        period: { start: window.start, end: window.end },
        window,
        totalExpenses: expense,
        totalIncome: income,
        netSavings:
          result.totals.expenseCentavos === null || result.totals.incomeCentavos === null
            ? null
            : fromCentavos(result.totals.incomeCentavos - result.totals.expenseCentavos),
        totalsByCurrency: input.basis === 'net_consumption' ? nativeNet : nativeGross,
        nativeTotalsComplete: result.complete,
        nativeTotalsReason: result.complete
          ? null
          : 'Known native subtotals only; unresolved selected evidence may affect any currency.',
        mixedCurrency: result.nativeTotals.length > 1,
        byCategory:
          input.basis === 'net_consumption'
            ? shownCategories.rows
            : shownCategories.rows.map(({ amountCentavos, ...row }) => ({
                ...row,
                amount: fromCentavos(amountCentavos),
              })),
        byCategoryCount: categories.length,
        byCategoryTruncated: shownCategories.truncated,
        ...(shownCategories.truncated
          ? {
              byCategoryNote: `Top ${SUMMARY_TOP_CATEGORIES} categories per currency; the rest are summed into one "other categories" row per currency, so each currency's rows add up to its total. Pass detail:"full" for every category.`,
            }
          : {}),
        issueCount: result.issues.length,
        issues: shownIssues,
        classificationComplete: result.classificationComplete,
        unresolvedClassificationIds: result.unresolvedClassificationIds,
        ...(input.basis === 'net_consumption'
          ? {
              unresolvedIds: result.unresolvedClassificationIds,
              coverageComplete: result.coverage.complete,
              uncoveredAccountIds: result.coverage.uncoveredAccountIds,
              currencyScope: 'all',
              mainConversion: convertedNet,
            }
          : {}),
        ...(full
          ? {
              report: pagedReport(result, input.offset, input.limit),
              ...contributorInspection(result, descriptor),
              ...(input.limit !== undefined || input.offset !== undefined
                ? {
                    paging: {
                      offset: input.offset ?? 0,
                      limit: input.limit ?? null,
                      totals: {
                        allocations: result.allocations.length,
                        conversions: result.conversions.length,
                        contributors: result.contributors.length,
                      },
                    },
                  }
                : {}),
            }
          : {
              ...(input.groupBy === 'category'
                ? {}
                : { groups: summaryGroups, groupCount: summaryGroups.length }),
              contributorCount: result.transactionIds.length,
              detailNote:
                input.groupBy === 'category'
                  ? 'Summary view. Pass detail:"full" for allocations, conversions, contributors and provenance.'
                  : 'Summary view with the requested groups (totals per group, native totals per currency). Pass detail:"full" for allocations, conversions, contributors, transaction ids and provenance.',
            }),
        message: result.complete
          ? 'Scoped actual spending is complete.'
          : 'Scoped actual spending incomplete; inspect known subtotals and issues.',
      }
    })
  },
}
