import {
  budgetAuditSnapshot,
  planBudgetHistoryWrite,
  resolveBudgetDefinition,
  resolveReportWindow,
  type BudgetRevision,
  type ReportScope,
  type ReportWindowInput,
  type ScopedActualBasis,
} from '@shikin/finance-core'
import { create } from 'zustand'
import { withTransaction, type TransactionClient } from '@/lib/database'
import {
  readScopedSnapshot,
  projectBudget,
  storedBudgetScope,
  type inspectBudgetPlan,
  type ScopedReferences,
} from '@/lib/scoped-report-read'
import { getErrorMessage } from '@/lib/errors'
import { generateId } from '@/lib/ulid'
import { toCentavos } from '@/lib/money'
import type { Budget } from '@/types/database'

export type BudgetWithStatus = ReturnType<typeof projectBudget>
export interface BudgetFormData {
  name: string
  categoryId?: string | null
  amount: number
  period: 'weekly' | 'monthly' | 'yearly'
  currency?: string
  scope?: ReportScope
  basis?: ScopedActualBasis
  isActive?: boolean
  applyToPastPeriods?: boolean
  expectedPlan?: ReturnType<typeof inspectBudgetPlan>
  /** Captured DB default; only checked when the user did not explicitly choose currency. */
  expectedMainCurrency?: string
}
interface BudgetReadOptions extends ReportWindowInput {
  includeInactive?: boolean
  budgetId?: string
}
interface BudgetState {
  references: ScopedReferences
  budgets: BudgetWithStatus[]
  isLoading: boolean
  fetchError: string | null
  error: string | null
  options: BudgetReadOptions
  fetch: (options?: BudgetReadOptions) => Promise<void>
  add: (data: BudgetFormData) => Promise<void>
  update: (id: string, data: Partial<BudgetFormData>) => Promise<void>
  remove: (id: string) => Promise<void>
  getById: (id: string) => BudgetWithStatus | undefined
}
async function definition(tx: TransactionClient, data: Partial<BudgetFormData>, stored?: Budget) {
  const main =
    (await tx.query<{ value: string }>("SELECT value FROM settings WHERE key = 'main_currency'"))[0]
      ?.value ?? null
  const [accounts, categories] = await Promise.all([
    tx.query<{ id: string }>('SELECT id FROM accounts'),
    tx.query<{ id: string }>('SELECT id FROM categories'),
  ])
  return resolveBudgetDefinition({
    stored,
    mainCurrency: main,
    references: { accounts, categories },
    patch: {
      ...data,
      ...(data.amount !== undefined ? { amountCentavos: toCentavos(data.amount) } : {}),
    },
  })
}

export class BudgetPlanChangedError extends Error {
  constructor() {
    super('The budget or its history changed. Reopen the editor to review the latest plan.')
  }
}

function sameRow<T extends object>(expected: T | undefined, actual: T | undefined) {
  if (!expected || !actual) return false
  for (const key in actual) if (actual[key] !== expected[key]) return false
  return true
}

function checkInspection(
  expected: BudgetFormData['expectedPlan'],
  stored: Budget | undefined,
  revisions: BudgetRevision[]
) {
  if (!expected || !sameRow(expected.current, stored)) throw new BudgetPlanChangedError()
  let active = 0
  for (const revision of revisions) {
    if (revision.overridden_at !== null) continue
    if (!sameRow(expected.active.get(revision.id), revision)) throw new BudgetPlanChangedError()
    active++
  }
  if (active !== expected.active.size) throw new BudgetPlanChangedError()
}

async function storedPlan(tx: TransactionClient, id: string, edit?: Partial<BudgetFormData>) {
  const [[stored], revisions] = await Promise.all([
    tx.query<Budget>('SELECT * FROM budgets WHERE id = $1', [id]),
    tx.query<BudgetRevision>(
      'SELECT * FROM budget_revisions WHERE budget_id = $1 ORDER BY superseded_on, id',
      [id]
    ),
  ])
  if (edit?.applyToPastPeriods) checkInspection(edit.expectedPlan, stored, revisions)
  if (!stored) throw new Error('Budget not found.')
  return { stored, revisions }
}

async function writeBudgetRows(tx: TransactionClient, sql: string, params: unknown[], count = 1) {
  const { rowsAffected } = await tx.execute(sql, params)
  if (rowsAffected !== count) throw new Error('Budget history could not be saved.')
}

async function auditBudget(
  tx: TransactionClient,
  budget: Budget,
  revisions: BudgetRevision[],
  after: Budget | null
) {
  const categories =
    budget.category_id || after?.category_id
      ? await tx.query<{ id: string; name: string }>(
          'SELECT id, name FROM categories WHERE id IN ($1, $2)',
          [budget.category_id, after?.category_id ?? null]
        )
      : []
  const snapshot = (row: Budget) =>
    budgetAuditSnapshot(
      row,
      storedBudgetScope(row),
      categories.find((category) => category.id === row.category_id)?.name
    )
  const id = generateId()
  await writeBudgetRows(
    tx,
    `INSERT INTO audit_log (id, entity, entity_id, action, before_json, after_json)
     VALUES ($1, 'budget', $2, $3, $4, $5)`,
    [
      id,
      budget.id,
      after ? 'update' : 'delete',
      JSON.stringify({ budget: snapshot(budget), revisions }),
      after ? JSON.stringify({ budget: snapshot(after), appliedToPastPeriods: true }) : null,
    ]
  )
  return id
}

let request = 0
export const useBudgetStore = create<BudgetState>((set, get) => ({
  references: { accounts: [], categories: [] },
  budgets: [],
  isLoading: false,
  fetchError: null,
  error: null,
  options: {},
  fetch: async (options = get().options) => {
    const owned = ++request
    set({ isLoading: true, fetchError: null, options })
    try {
      const snapshot = await readScopedSnapshot()
      const { includeInactive, budgetId, ...window } = options
      const now = new Date()
      const budgets = snapshot.budgets
        .filter((b) => (budgetId ? b.id === budgetId : includeInactive || b.is_active === 1))
        .map((b) => projectBudget(snapshot, b, { now, ...window }))
      if (owned === request)
        set({
          budgets,
          references: { accounts: snapshot.accounts, categories: snapshot.categories },
        })
    } catch (error) {
      if (owned === request) set({ fetchError: getErrorMessage(error), budgets: [] })
      throw error
    } finally {
      if (owned === request) set({ isLoading: false })
    }
  },
  add: async (data) => {
    set({ error: null })
    try {
      await withTransaction(async (tx) => {
        const d = await definition(tx, data)
        const now = new Date().toISOString()
        await tx.execute(
          'INSERT INTO budgets (id,name,category_id,amount,period,currency,basis,scope_json,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          [
            generateId(),
            d.name,
            d.category_id,
            d.amount,
            d.period,
            d.currency,
            d.basis,
            d.scope_json,
            d.is_active,
            now,
            now,
          ]
        )
      })
      await get()
        .fetch()
        .catch(() => {})
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
  },
  update: async (id, data) => {
    set({ error: null })
    try {
      await withTransaction(async (tx) => {
        const { stored, revisions } = await storedPlan(tx, id, data)
        const d = await definition(tx, data, stored)
        const now = new Date()
        const timestamp = now.toISOString()
        const { insert, override } = planBudgetHistoryWrite({
          stored,
          next: d,
          revisions,
          today: resolveReportWindow({ now }).asOf,
          applyToPastPeriods: data.applyToPastPeriods,
        })
        if (
          !override.length &&
          Object.entries(d).every(([key, value]) => stored[key as keyof Budget] === value)
        )
          return
        if (insert) {
          await writeBudgetRows(
            tx,
            `INSERT INTO budget_revisions
             (id, budget_id, superseded_on, amount, currency, period, basis, scope_json, category_id, origin, recorded_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              generateId(),
              id,
              insert.superseded_on,
              insert.amount,
              insert.currency,
              insert.period,
              insert.basis,
              insert.scope_json,
              insert.category_id,
              insert.origin,
              timestamp,
            ]
          )
        }
        await writeBudgetRows(
          tx,
          `UPDATE budgets SET name=$1,category_id=$2,amount=$3,period=$4,currency=$5,basis=$6,
           scope_json=$7,is_active=$8,updated_at=$9 WHERE id=$10`,
          [
            d.name,
            d.category_id,
            d.amount,
            d.period,
            d.currency,
            d.basis,
            d.scope_json,
            d.is_active,
            timestamp,
            id,
          ]
        )
        if (data.applyToPastPeriods) {
          const auditId = await auditBudget(tx, stored, override, {
            ...stored,
            ...d,
            updated_at: timestamp,
          })
          if (!override.length) return
          // The planner overrides every active row of this one budget, including the baseline.
          await writeBudgetRows(
            tx,
            `UPDATE budget_revisions SET overridden_at=$1, override_audit_id=$2
             WHERE budget_id=$3 AND overridden_at IS NULL`,
            [timestamp, auditId, id],
            override.length
          )
        }
      })
      await get()
        .fetch()
        .catch(() => {})
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
  },
  remove: async (id) => {
    set({ error: null })
    try {
      await withTransaction(async (tx) => {
        const { stored, revisions } = await storedPlan(tx, id)
        await auditBudget(tx, stored, revisions, null)
        await writeBudgetRows(tx, 'DELETE FROM budgets WHERE id = $1', [id])
      })
      await get()
        .fetch()
        .catch(() => {})
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
  },
  getById: (id) => get().budgets.find((b) => b.id === id),
}))
