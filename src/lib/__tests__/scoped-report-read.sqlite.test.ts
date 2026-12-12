// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runHostedTestMigrations } from '../../../cli/src/backend-foundation-test-schema'
vi.mock('@shikin/finance-core', async (importOriginal) => {
  const actual = await importOriginal<typeof financeCore>()
  return { ...actual, projectScopedReport: vi.fn(actual.projectScopedReport) }
})
const state = vi.hoisted(() => ({ db: null as Database.Database | null, snapshots: 0, writes: 0 }))
vi.mock('@/lib/database', () => {
  const prepare = (sql: string) => state.db!.prepare(sql.replace(/\$\d+/g, '?'))
  const query = async (sql: string, params: unknown[] = []) => prepare(sql).all(...params)
  const execute = async (sql: string, params: unknown[] = []) => {
    state.writes++
    return { rowsAffected: prepare(sql).run(...params).changes }
  }
  return {
    query,
    execute,
    withTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.snapshots++
      state.db!.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn({ query, execute })
        state.db!.exec('COMMIT')
        return result
      } catch (error) {
        state.db!.exec('ROLLBACK')
        throw error
      }
    },
  }
})
import * as financeCore from '@shikin/finance-core'
import {
  inspectBudgetPlan,
  readCategoryActuals,
  readScopedReport,
  readScopedSnapshot,
  projectBudget,
} from '../scoped-report-read'
import { budgetPeriodTotals } from '../budget-period-totals'
import { scopedReportSeries } from '../scoped-report-series'
import { useBudgetStore, type BudgetFormData } from '@/stores/budget-store'
const projections = vi.mocked(financeCore.projectScopedReport)
const window = { asOf: '2026-01-20', timeZone: 'UTC' }
const report = (input: Partial<Parameters<typeof readScopedReport>[0]> = {}) =>
  readScopedReport({ basis: 'gross_cashflow', window, ...input })
const row = () =>
  state.db!.prepare("SELECT * FROM budgets WHERE id='plan'").get() as Record<string, unknown>
beforeEach(() => {
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db
    .exec(`INSERT INTO accounts (id,name,type,currency) VALUES ('bank','Bank','checking','MXN');
    INSERT INTO categories (id,name,type) VALUES ('food','Food','expense'),('other','Other','expense');
    INSERT OR REPLACE INTO settings (key,value) VALUES ('main_currency','MXN');
    INSERT INTO transactions (id,account_id,category_id,type,amount,currency,date,description,tags) VALUES ('expense','bank','food','expense',25000,'MXN','2026-01-10','Food','["business",{"label":" Business "}]');
    INSERT INTO budgets (id,name,category_id,amount,currency,period) VALUES ('plan','Food plan','food',100000,'MXN','monthly');`)
  state.snapshots = 0
  state.writes = 0
  useBudgetStore.setState({ budgets: [], options: window })
})
afterEach(() => state.db?.close())

describe('budget history on disposable SQLite', () => {
  const revisions = () =>
    state
      .db!.prepare("SELECT * FROM budget_revisions WHERE budget_id='plan' ORDER BY superseded_on")
      .all()
  const audits = () =>
    state
      .db!.prepare(
        "SELECT * FROM audit_log WHERE entity='budget' AND entity_id='plan' ORDER BY rowid"
      )
      .all() as Array<{
      id: string
      action: string
      before_json: string
      after_json: string | null
    }>
  const update = (patch: Partial<BudgetFormData>) => useBudgetStore.getState().update('plan', patch)
  const applyToPast = async (patch: Partial<BudgetFormData> = {}) =>
    update({
      ...patch,
      applyToPastPeriods: true,
      expectedPlan: inspectBudgetPlan(await readScopedSnapshot(), 'plan'),
    })
  const selected = () => useBudgetStore.getState().budgets[0]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 1, 10, 0, 30))
  })
  afterEach(() => vi.useRealTimers())

  it('audits the first retroactive change even without an existing revision', async () => {
    await applyToPast({ amount: 700, currency: 'EUR', scope: {} })
    const [audit] = audits()
    expect(JSON.parse(audit.before_json)).toMatchObject({
      budget: { amount: 1000, currency: 'MXN', scope: { categoryIds: ['food'] } },
      revisions: [],
    })
    expect(JSON.parse(audit.after_json!)).toMatchObject({
      budget: { amount: 700, currency: 'EUR', scope: { categoryIds: [] } },
      appliedToPastPeriods: true,
    })
    expect(revisions()).toHaveLength(0)
  })

  it.each(['currency', 'history', 'uninspected'])(
    'refuses an unseen %s change before any write',
    async (change) => {
      if (change === 'history') await update({ amount: 200 })
      const expectedPlan =
        change === 'uninspected' ? undefined : inspectBudgetPlan(await readScopedSnapshot(), 'plan')
      if (change === 'currency') state.db!.exec("UPDATE budgets SET currency='EUR' WHERE id='plan'")
      if (change === 'history')
        state.db!.exec("UPDATE budget_revisions SET amount=40000 WHERE budget_id='plan'")
      const before = row()
      const history = revisions()
      state.writes = 0
      await expect(update({ amount: 150, applyToPastPeriods: true, expectedPlan })).rejects.toThrow(
        /budget.*changed/i
      )
      expect(row()).toEqual(before)
      expect(revisions()).toEqual(history)
      expect(audits()).toEqual([])
      expect(state.writes).toBe(0)
    }
  )

  it('keeps January in MXN with its old scope, then applies the saved plan to all periods on request', async () => {
    const original = row()
    await update({ amount: 350, currency: 'EUR', categoryId: 'other' })
    await update({ amount: 375, name: 'Renamed' })
    const saved = row()
    expect(revisions()).toMatchObject([
      {
        superseded_on: '2026-02-10',
        amount: 100000,
        currency: 'MXN',
        origin: 'recorded',
        category_id: 'food',
      },
    ])
    expect(selected()).toMatchObject({
      name: 'Renamed',
      amount: original.amount,
      currency: 'MXN',
      spent: 25000,
      remaining: 75000,
      categoryName: 'Food',
      limitSource: { kind: 'revision', provenance: 'recorded' },
      current: saved,
    })
    const before = revisions()
    vi.setSystemTime(new Date(2026, 1, 10, 1))
    await applyToPast()
    expect(row().updated_at).not.toBe(saved.updated_at)
    const [audit] = audits()
    expect(audit.action).toBe('update')
    const snapshot = {
      id: 'plan',
      name: saved.name,
      amount: 375,
      amountCentavos: saved.amount,
      currency: 'EUR',
      categoryId: 'other',
      categoryName: 'Other',
      basis: 'gross_cashflow',
      isActive: true,
      period: 'monthly',
      scope: JSON.parse(saved.scope_json as string),
    }
    expect(JSON.parse(audit.before_json)).toEqual({ budget: snapshot, revisions: before })
    expect(JSON.parse(audit.after_json!)).toEqual({ budget: snapshot, appliedToPastPeriods: true })
    expect(revisions()).toMatchObject([
      { override_audit_id: audit.id, overridden_at: row().updated_at },
    ])
    expect(selected()).toMatchObject({
      currency: 'EUR',
      spent: 0,
      remaining: 37500,
      categoryName: 'Other',
      limitSource: { kind: 'current' },
    })
    state.writes = 0
    await applyToPast()
    expect(state.writes).toBe(0)
    await update({ amount: 400 })
    expect(selected().limitCentavos).toBe(37500)
    const removed = revisions()
    expect(removed).toHaveLength(2)
    const budget = { ...snapshot, amount: 400, amountCentavos: 40000 }
    await useBudgetStore.getState().remove('plan')
    expect(row()).toBeUndefined()
    expect(revisions()).toEqual([])
    const deletion = audits()[1]
    expect(deletion.action).toBe('delete')
    expect(JSON.parse(deletion.before_json)).toEqual({ budget, revisions: removed })
    expect(deletion.after_json).toBeNull()
  })

  it('keeps the upgrade assumption through a same-day edit, then overrides the baseline and later edits together', async () => {
    state.db!.exec(`
      INSERT INTO budget_revisions (id,budget_id,superseded_on,amount,currency,period,basis,scope_json,category_id,origin,recorded_at)
      SELECT 'first',id,'2026-02-10',amount,currency,period,basis,scope_json,category_id,'upgrade_baseline',updated_at FROM budgets
    `)
    await update({ amount: 600 })
    expect(selected()).toMatchObject({
      amount: 100000,
      limitSource: { provenance: 'upgrade_baseline' },
      current: { amount: 60000 },
    })
    vi.setSystemTime(new Date(2026, 2, 15, 12))
    await update({ amount: 700 })
    await applyToPast({ amount: 800, basis: 'net_consumption', scope: {} })
    const [audit] = audits()
    expect(revisions()).toMatchObject([
      { override_audit_id: audit.id, origin: 'upgrade_baseline' },
      { override_audit_id: audit.id, amount: 60000 },
    ])
    expect(selected()).toMatchObject({
      amount: 80000,
      basis: 'net_consumption',
      category_id: null,
      spent: null,
      limitSource: { kind: 'current', provenance: 'recorded' },
    })
  })

  it('preserves dangling historical category evidence instead of widening a past scope', async () => {
    await update({ scope: {} })
    state.db!.exec("DELETE FROM categories WHERE id='food'")
    state.writes = 0
    await useBudgetStore.getState().fetch(window)
    expect(selected()).toMatchObject({
      category_id: 'food',
      spent: null,
      remaining: null,
      complete: false,
      current: { category_id: null },
      result: { issues: [{ code: 'missing_category', id: 'food' }] },
    })
    expect(state.writes).toBe(0)
  })

  it('rolls back a recorded revision if the following budget write fails', async () => {
    const before = row()
    state.db!.exec(
      `CREATE TRIGGER refuse BEFORE UPDATE ON budgets BEGIN SELECT RAISE(ABORT,'blocked'); END`
    )
    await expect(update({ amount: 250 })).rejects.toThrow('blocked')
    expect(row()).toEqual(before)
    expect(revisions()).toEqual([])
  })

  it.each(['audit', 'marking', 'delete'])(
    'rolls back the budget and its history on %s failure',
    async (stage) => {
      await update({ amount: 450 })
      const before = row()
      const history = revisions()
      state.db!.exec(
        stage === 'marking'
          ? `CREATE TRIGGER refuse BEFORE UPDATE ON budget_revisions BEGIN SELECT RAISE(IGNORE); END`
          : `CREATE TRIGGER refuse BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT,'blocked'); END`
      )
      await expect(
        stage === 'delete' ? useBudgetStore.getState().remove('plan') : applyToPast({ amount: 100 })
      ).rejects.toThrow()
      expect(row()).toEqual(before)
      expect(revisions()).toEqual(history)
      expect(audits()).toEqual([])
    }
  )
})
describe('scoped frontend adapter on disposable SQLite', () => {
  it('reads coherent MXN 250/750 with no FX or writes and legacy category scope', async () => {
    const snapshot = await readScopedSnapshot()
    expect(state.snapshots).toBe(1)
    const budget = projectBudget(snapshot, snapshot.budgets[0], window)
    expect(budget).toMatchObject({
      currency: 'MXN',
      spent: 25000,
      remaining: 75000,
      percentUsed: 25,
    })
    expect(budget.result.scope?.categoryIds).toEqual(['food'])
    expect(state.writes).toBe(0)
  })
  it('retains a once-resolved period window and original requested null boundaries', async () => {
    const read = await report()
    expect(read.window).toMatchObject({
      period: 'month',
      start: '2026-01-01',
      end: '2026-01-20',
      periodEnd: '2026-01-31',
      requested: { start: null, end: null },
    })
    if (read.result.basis !== 'recurring_estimate') expect(read.result.window).toEqual(read.window)
    const snapshot = await readScopedSnapshot()
    expect(projectBudget(snapshot, snapshot.budgets[0], window).result.window).toEqual(read.window)
  })
  it('never substitutes preference currency when DB main is absent', async () => {
    state.db!.exec("DELETE FROM settings WHERE key='main_currency'")
    await expect(report()).rejects.toThrow(/main currency/)
    const explicit = await report({ currency: 'MXN' })
    expect(explicit.result.currency).toBe('MXN')
    const snapshot = await readScopedSnapshot()
    expect(projectBudget(snapshot, snapshot.budgets[0], window).spent).toBe(25000)
  })
  it('reads native category amounts without a main currency, projecting to no foreign target', async () => {
    state.db!.exec(`DELETE FROM settings WHERE key='main_currency';
      INSERT INTO transactions (id,account_id,category_id,type,amount,currency,date,description) VALUES ('euro','bank','food','expense',1200,'EUR','2026-01-11','Euro lunch');`)
    await expect(report({ groupBy: 'category' })).rejects.toThrow(/main currency/)
    projections.mockClear()
    const read = await readCategoryActuals({ scope: { categoryIds: ['food'] }, window })
    if (read.kind !== 'unconfigured') throw new Error('expected an unconfigured read')
    expect(read.evidence.issues).toEqual([])
    expect(
      read.evidence.allocations
        .map((a) => [a.categoryId, a.currency, a.expenseCentavos] as const)
        .sort()
    ).toEqual([
      ['food', 'EUR', 1200],
      ['food', 'MXN', 25000],
    ])
    // Each native currency reads against itself; nothing is ever aimed at USD or any other target.
    expect(projections.mock.calls.map(([input]) => input.currency).sort()).toEqual(['EUR', 'MXN'])
    expect(state.writes).toBe(0)
    // The result carries no converted or combined figure to surface by accident.
    expect(read).not.toHaveProperty('read')
    expect(JSON.stringify(read)).not.toContain('USD')
  })
  it('reads the canonical converted actuals when a main currency is configured', async () => {
    const read = await readCategoryActuals({ scope: { categoryIds: ['food'] }, window })
    if (read.kind !== 'converted') throw new Error('expected a converted read')
    expect(read.read.mainCurrency).toBe('MXN')
    expect(read.read.result.currency).toBe('MXN')
  })
  it('names a budget row from its normalized scope, not the legacy category column', async () => {
    state.db!.exec(
      `UPDATE budgets SET category_id = NULL, scope_json = '{"categoryIds":["food","other"]}' WHERE id='plan'`
    )
    let snapshot = await readScopedSnapshot()
    expect(projectBudget(snapshot, snapshot.budgets[0], window).categoryName).toBe('')
    state.db!.exec(`UPDATE budgets SET scope_json = '{"categoryIds":["other"]}' WHERE id='plan'`)
    snapshot = await readScopedSnapshot()
    expect(projectBudget(snapshot, snapshot.budgets[0], window).categoryName).toBe('Other')
  })
  it('uses canonical split, tags and excludes without duplicate parents', async () => {
    state.db!.exec(
      "INSERT INTO transaction_splits (id,transaction_id,category_id,amount) VALUES ('s1','expense','food',15000),('s2','expense','other',10000)"
    )
    const { result } = await report({
      scope: {
        accountIds: ['bank', 'bank'],
        categoryIds: ['food'],
        tags: ['BUSINESS', 'business'],
      },
    })
    expect(result.basis).toBe('gross_cashflow')
    if (result.basis === 'recurring_estimate') return
    expect(result.budgetUsage.amountCentavos).toBe(15000)
    expect(result.transactionIds).toEqual(['expense'])
    expect(result.allocations.map((a) => a.allocationId)).toEqual(['s1'])
    const excluded = await report({ scope: { tags: ['business'], excludeTags: ['business'] } })
    if (excluded.result.basis !== 'recurring_estimate')
      expect(excluded.result.budgetUsage.amountCentavos).toBe(0)
  })
  it('returns unknown not known fallback for missing FX and classification coverage', async () => {
    state.db!.exec("UPDATE transactions SET currency='EUR'")
    await useBudgetStore.getState().fetch(window)
    expect(useBudgetStore.getState().budgets[0]).toMatchObject({
      spent: null,
      remaining: null,
      percentUsed: null,
      knownSpent: 0,
      complete: false,
    })
    const { result } = await report({ basis: 'net_consumption' })
    if (result.basis === 'recurring_estimate') return
    expect(result.totals.consumptionCentavos).toBeNull()
    expect(result.coverage.complete).toBe(false)
  })
  it('keeps expense-only budget usage complete when only income FX is unavailable', async () => {
    state.db!.exec(
      "INSERT INTO transactions (id,account_id,category_id,type,amount,currency,date,description) VALUES ('income','bank','food','income',1000,'EUR','2026-01-11','Income')"
    )
    const snapshot = await readScopedSnapshot()
    const budget = projectBudget(snapshot, snapshot.budgets[0], window)
    expect(budget).toMatchObject({
      complete: true,
      spent: 25000,
      remaining: 75000,
      result: { complete: false },
    })
  })
  it('keeps full out-of-window purchase/refund evidence for net category attribution', async () => {
    state.db!.exec(`UPDATE transactions SET date='2025-12-10';
      INSERT INTO transactions (id,account_id,category_id,type,amount,currency,date,description) VALUES ('refund','bank','other','income',5000,'MXN','2026-01-15','Refund');
      INSERT INTO transaction_consumption_classifications (id,transaction_id,role) VALUES ('purchase','expense','purchase');
      INSERT INTO transaction_consumption_classifications (id,transaction_id,role,referenced_purchase_id) VALUES ('return','refund','refund','purchase');`)
    const { result } = await report({ basis: 'net_consumption', scope: { categoryIds: ['food'] } })
    if (result.basis === 'recurring_estimate') return
    expect(result.known.consumptionCentavos).toBe(-5000)
    expect(result.transactionIds).toEqual(['refund'])
    expect(result.allocations[0].referencedPurchaseId).toBe('purchase')
  })
  it('loads active links joined to statement card account, excludes confirmed full ordinary repayment', async () => {
    state.db!
      .exec(`INSERT INTO accounts (id,name,type,currency) VALUES ('card','Card','credit_card','MXN');
      INSERT INTO credit_card_statements (id,account_id,statement_end_date,due_date,statement_balance,currency) VALUES ('statement','card','2026-01-15','2026-01-25',25000,'MXN');
      INSERT INTO card_statement_payment_links (id,statement_id,transaction_id,original_statement_id,original_transaction_id,amount,mode) VALUES ('link','statement','expense','statement','expense',25000,'apply_to_unpaid');`)
    const snapshot = await readScopedSnapshot()
    expect(snapshot.dataset.activePaymentLinks[0].cardAccountId).toBe('card')
    const { result } = await report()
    if (result.basis === 'recurring_estimate') return
    expect(result.budgetUsage.amountCentavos).toBe(0)
    expect(result.repayments[0].status).toBe('excluded_full_parent')
    state.db!.exec('UPDATE card_statement_payment_links SET amount=10000')
    const partial = await report()
    if (partial.result.basis !== 'recurring_estimate')
      expect(partial.result.budgetUsage).toMatchObject({ complete: false, amountCentavos: null })
  })
  it('keeps recurring source currency, aliases active, separates sources and never materializes', async () => {
    state.db!
      .exec(`INSERT INTO recurring_rules (id,description,amount,currency,type,frequency,next_date,account_id,category_id,tags,active) VALUES ('rule','Rule',1000,'MXN','expense','monthly','2026-01-01','bank','food','["business"]',1),('inactive','Inactive',9999,'MXN','expense','monthly','2026-01-01','bank','food','[]',0);
      INSERT INTO subscriptions (id,name,amount,currency,billing_cycle,next_billing_date,account_id,category_id) VALUES ('subscription','Subscription',2000,'MXN','monthly','2026-01-01','bank','food');`)
    const count = state.db!.prepare('SELECT count(*) AS n FROM transactions').get()
    const { result } = await report({ basis: 'recurring_estimate' })
    if (result.basis !== 'recurring_estimate') return
    expect(result.recurringRules.monthlyCentavos).toBe(1000)
    expect(result.subscriptions.monthlyCentavos).toBe(2000)
    expect(result.combinedMonthlyCentavos).toBeNull()
    const tagged = await report({ basis: 'recurring_estimate', scope: { tags: ['business'] } })
    if (tagged.result.basis === 'recurring_estimate')
      expect(tagged.result.subscriptions).toMatchObject({ complete: false, monthlyCentavos: null })
    state.db!.exec("UPDATE recurring_rules SET currency='EUR' WHERE id='rule'")
    const missing = await report({ basis: 'recurring_estimate' })
    if (missing.result.basis === 'recurring_estimate')
      expect(missing.result.recurringRules.monthlyCentavos).toBeNull()
    expect(state.db!.prepare('SELECT count(*) AS n FROM transactions').get()).toEqual(count)
    expect(state.writes).toBe(0)
  })
  it('persists explicit scope/basis/currency, omitted fields preserve and normalized noop writes nothing', async () => {
    await useBudgetStore.getState().update('plan', {
      scope: {
        accountIds: ['bank', 'bank'],
        categoryIds: ['food'],
        tags: [' Business ', 'business'],
      },
      basis: 'net_consumption',
    })
    expect(JSON.parse(row().scope_json as string)).toEqual({
      accountIds: ['bank'],
      excludeAccountIds: [],
      categoryIds: ['food'],
      excludeCategoryIds: [],
      tags: ['business'],
      excludeTags: [],
    })
    expect(row().currency).toBe('MXN')
    expect(row().category_id).toBe('food')
    const before = row()
    state.writes = 0
    await useBudgetStore.getState().update('plan', {
      scope: { tags: ['BUSINESS'], categoryIds: ['food'], accountIds: ['bank'] },
    })
    expect(state.writes).toBe(0)
    expect(row()).toEqual(before)
    await expect(useBudgetStore.getState().update('plan', { currency: 'USD' })).rejects.toThrow(
      /Re-enter/
    )
    await useBudgetStore.getState().update('plan', { currency: 'USD', amount: 500, scope: {} })
    expect(row()).toMatchObject({
      currency: 'USD',
      amount: 50000,
      category_id: null,
      basis: 'net_consumption',
    })
  })
  it('captures DB main default at write, rejects stale draft and invalid references atomically', async () => {
    await useBudgetStore
      .getState()
      .add({ name: 'New', amount: 1000, period: 'monthly', categoryId: 'food' })
    expect(state.db!.prepare("SELECT currency FROM budgets WHERE name='New'").get()).toEqual({
      currency: 'MXN',
    })
    const before = row()
    await expect(
      useBudgetStore.getState().update('plan', { scope: { excludeAccountIds: ['missing'] } })
    ).rejects.toThrow()
    expect(row()).toEqual(before)
    await expect(
      useBudgetStore
        .getState()
        .add({ name: 'Stale', amount: 100, period: 'monthly', expectedMainCurrency: 'USD' })
    ).rejects.toThrow(/changed/)
    await useBudgetStore
      .getState()
      .add({ name: 'Explicit', amount: 20, period: 'monthly', currency: 'EUR' })
    expect(
      state.db!.prepare("SELECT currency,amount FROM budgets WHERE name='Explicit'").get()
    ).toEqual({ currency: 'EUR', amount: 2000 })
  })
  it('preserves deleted category scope and inactive inspection, never widens malformed JSON', async () => {
    state.db!.exec(
      "DELETE FROM categories WHERE id='food'; UPDATE budgets SET is_active=0 WHERE id='plan'"
    )
    await useBudgetStore.getState().fetch({ ...window, budgetId: 'plan' })
    expect(useBudgetStore.getState().budgets[0]).toMatchObject({
      spent: null,
      complete: false,
      is_active: 0,
    })
    expect(useBudgetStore.getState().budgets[0].result.issues[0].code).toBe('missing_category')
    state.db!.exec('UPDATE budgets SET scope_json=\'{"categoryIds":"bad"}\' WHERE id=\'plan\'')
    await useBudgetStore.getState().fetch({ ...window, budgetId: 'plan' })
    expect(useBudgetStore.getState().budgets[0].result.issues[0].code).toBe('malformed_scope')
    await useBudgetStore.getState().update('plan', { scope: {}, isActive: true })
    expect(row().is_active).toBe(1)
  })
  it('does not include future posted rows by default; cross-period comparison is null', async () => {
    state.db!.exec("UPDATE transactions SET date='2026-01-30'")
    await useBudgetStore.getState().fetch(window)
    expect(useBudgetStore.getState().budgets[0].spent).toBe(0)
    await useBudgetStore.getState().fetch({ ...window, through: 'period_end' })
    expect(useBudgetStore.getState().budgets[0].spent).toBe(25000)
    await useBudgetStore
      .getState()
      .fetch({ ...window, start: '2025-12-01', end: '2026-01-31', through: 'period_end' })
    expect(useBudgetStore.getState().budgets[0]).toMatchObject({
      spent: 25000,
      remaining: null,
      percentUsed: null,
    })
  })
})

describe('KPI series from scoped SQLite results', () => {
  it('buckets converted and native gross allocations without mixing currencies', async () => {
    state.db!.exec(`
      INSERT INTO transactions (id,account_id,category_id,type,amount,currency,date,description)
      VALUES ('more','bank','other','expense',7000,'MXN','2026-01-10','More'),
             ('income','bank',NULL,'income',40000,'MXN','2026-01-16','Income');
    `)
    const { result } = await report()
    if (result.basis === 'recurring_estimate') throw new Error('Expected recorded allocations')
    const series = scopedReportSeries(result)
    expect(series).toEqual({
      complete: true,
      basis: 'gross_cashflow',
      spending: [{ currency: 'MXN', points: [{ date: '2026-01-10', value: 32000 }] }],
      income: [{ currency: 'MXN', points: [{ date: '2026-01-16', value: 40000 }] }],
      net: [
        {
          currency: 'MXN',
          points: [
            { date: '2026-01-10', value: -32000 },
            { date: '2026-01-16', value: 40000 },
          ],
        },
      ],
    })
    if (!series.complete || series.basis !== 'gross_cashflow')
      throw new Error('Expected gross series')
    for (const [key, actual] of [
      ['spending', result.totals.expenseCentavos],
      ['income', result.totals.incomeCentavos],
    ] as const) {
      expect(series[key][0].points.reduce((sum, point) => sum + point.value, 0)).toBe(actual)
    }
    expect(series.net[0].points.reduce((sum, point) => sum + point.value, 0)).toBe(8000)
    expect(scopedReportSeries(result, 'native')).toEqual(series)

    state.db!.exec("UPDATE transactions SET currency='EUR' WHERE id='more'")
    const withoutFx = (await report()).result
    if (withoutFx.basis === 'recurring_estimate') throw new Error('Expected recorded allocations')
    expect(scopedReportSeries(withoutFx)).toEqual({ complete: false, reason: 'report' })
    expect(scopedReportSeries(withoutFx, 'native')).toEqual({ complete: false, reason: 'report' })

    state.db!.exec(`
      INSERT INTO manual_exchange_rates (id,from_currency,to_currency,rate_decimal,effective_from,created_at)
      VALUES ('rate','EUR','MXN','20','2026-01-01','2026-01-01T00:00:00Z');
    `)
    const withFx = (await report()).result
    if (withFx.basis === 'recurring_estimate') throw new Error('Expected recorded allocations')
    expect(scopedReportSeries(withFx)).toMatchObject({
      complete: true,
      spending: [{ currency: 'MXN', points: [{ date: '2026-01-10', value: 165000 }] }],
    })
    expect(scopedReportSeries(withFx, 'native')).toMatchObject({
      complete: true,
      spending: [
        { currency: 'EUR', points: [{ date: '2026-01-10', value: 7000 }] },
        { currency: 'MXN', points: [{ date: '2026-01-10', value: 25000 }] },
      ],
    })
  })

  it('buckets NET refunds at recognition date and keeps earned income distinct', async () => {
    state.db!.exec(`
      INSERT INTO transactions (id,account_id,category_id,type,amount,currency,date,description)
      VALUES ('refund','bank','other','income',5000,'MXN','2026-01-15','Refund'),
             ('income','bank',NULL,'income',40000,'MXN','2026-01-16','Income');
      INSERT INTO transaction_consumption_classifications (id,transaction_id,role,referenced_purchase_id)
      VALUES ('purchase','expense','purchase',NULL), ('return','refund','refund','purchase'),
             ('wages','income','earned_income',NULL);
      INSERT INTO source_coverage (id,account_id,source_namespace,period_start,period_end,status)
      VALUES ('coverage','bank','bank-source','2026-01-01','2026-01-31','verified');
    `)
    const { result } = await report({ basis: 'net_consumption' })
    if (result.basis === 'recurring_estimate') throw new Error('Expected recorded allocations')
    const series = scopedReportSeries(result)
    expect(series).toEqual({
      complete: true,
      basis: 'net_consumption',
      consumption: [
        {
          currency: 'MXN',
          points: [
            { date: '2026-01-10', value: 25000 },
            { date: '2026-01-15', value: -5000 },
          ],
        },
      ],
      earnedIncome: [{ currency: 'MXN', points: [{ date: '2026-01-16', value: 40000 }] }],
    })
    expect(result.totals).toMatchObject({ consumptionCentavos: 20000, earnedIncomeCentavos: 40000 })
  })

  it('unions budget allocations by ID, keeps independent limits separate, and separates plan periods', async () => {
    state.db!.exec(`
      INSERT INTO transactions (id,account_id,category_id,type,amount,currency,date,description)
      VALUES ('more','bank','other','expense',7000,'MXN','2026-01-16','More');
      UPDATE budgets SET amount=20000 WHERE id='plan';
      INSERT INTO budgets (id,name,category_id,amount,currency,period,basis)
      VALUES ('all','All',NULL,62000,'MXN','monthly','gross_cashflow'),
             ('week','Weekly food','food',1000,'MXN','weekly','gross_cashflow'),
             ('net','NET food','food',1000,'MXN','monthly','net_consumption'),
             ('euro','Euro food','food',1000,'EUR','monthly','gross_cashflow');
    `)
    const snapshot = await readScopedSnapshot()
    const budgets = snapshot.budgets.map((budget) => projectBudget(snapshot, budget, window))
    const groups = budgetPeriodTotals(budgets)
    expect(groups).toHaveLength(4)
    const month = groups.find(
      (group) =>
        group.period === 'monthly' && group.currency === 'MXN' && group.basis === 'gross_cashflow'
    )
    expect(month).toMatchObject({
      currency: 'MXN',
      basis: 'gross_cashflow',
      spentCentavos: 32000,
      overBudgetCount: 1,
      series: {
        complete: true,
        byCurrency: [
          {
            currency: 'MXN',
            points: [
              { date: '2026-01-10', value: 25000 },
              { date: '2026-01-16', value: 7000 },
            ],
          },
        ],
      },
    })
    expect(month?.series.complete && month.series.byCurrency[0].guide).toBeUndefined()
    expect(month?.plans.find((plan) => plan.id === 'all')).toMatchObject({
      remainingCentavos: 30000,
      guide: [
        { date: '2026-01-01', value: 2000 },
        { date: '2026-01-20', value: 40000 },
      ],
    })
    const week = groups.find((group) => group.period === 'weekly')
    expect(week).toMatchObject({ spentCentavos: 0, overBudgetCount: 0 })
    expect(groups.find((group) => group.basis === 'net_consumption')).toMatchObject({
      spentCentavos: null,
      overBudgetCount: null,
      series: { complete: false, reason: 'budget' },
    })
    expect(groups.find((group) => group.currency === 'EUR')).toMatchObject({
      spentCentavos: null,
      overBudgetCount: null,
      series: { complete: false, reason: 'budget' },
    })
  })
})
