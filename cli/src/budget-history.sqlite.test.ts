// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => state.db.transaction(fn).immediate(),
  close: vi.fn(),
}))
import { createProgram } from './cli.js'
import { builtInTools as tools } from './tools/index.js'

const run = (name: string, input: Record<string, unknown> = {}) => {
  const tool = tools.find((item) => item.name === name)!
  return tool.execute(tool.schema.parse(input))
}
const upsert = (patch: Record<string, unknown>) =>
  run('upsert-budget', { budgetId: 'plan', timeZone: 'UTC', ...patch })
const status = (detail: 'summary' | 'full' = 'summary', asOf = '2026-11-30') =>
  run('get-budget-status', { budgetId: 'plan', asOf, timeZone: 'UTC', detail })
const snapshot = () =>
  ['budgets', 'budget_revisions', 'audit_log', 'app_data_state'].map((table) =>
    state.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
  )
const revisionSource = { kind: 'revision', provenance: 'recorded', supersededOn: '2026-12-20' }
const currentSource = { kind: 'current', provenance: 'recorded', supersededOn: null }
const original = { amount: 30, currency: 'USD', categoryId: 'food', period: 'monthly' }
const updated = { amount: 90, currency: 'EUR', categoryId: 'travel', period: 'monthly' }

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-20T18:00:00Z'))
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT OR REPLACE INTO settings (key,value) VALUES ('main_currency','USD');
    INSERT INTO accounts (id,name,type,currency) VALUES
      ('usd','USD account','checking','USD'), ('eur','EUR account','checking','EUR');
    INSERT INTO categories (id,name,type) VALUES ('food','Groceries','expense'), ('travel','Travel','expense');
    INSERT INTO transactions (id,account_id,category_id,type,amount,currency,description,date) VALUES
      ('food-nov','usd','food','expense',4500,'USD','November food','2026-11-04'),
      ('travel-nov','eur','travel','expense',2000,'EUR','November travel','2026-11-04'),
      ('travel-dec','eur','travel','expense',3500,'EUR','December travel','2026-12-03');
  `)
  await upsert({ name: 'Plan', ...original })
})
afterEach(() => {
  state.db.close()
  vi.useRealTimers()
})

describe('dated budget tool operations', () => {
  it('keeps the previous definition in status, contributors and insights without writing on read', async () => {
    const beforePreview = snapshot()
    expect(await upsert({ ...updated, dryRun: true, timeZone: 'Pacific/Kiritimati' })).toMatchObject({
      wouldRecordRevision: { supersededOn: '2026-12-21', superseded: original },
      wouldOverrideRevisions: [],
    })
    expect(snapshot()).toEqual(beforePreview)
    expect(await upsert(updated)).toMatchObject({
      revision: { recorded: true, supersededOn: '2026-12-20' },
      appliedToPastPeriods: { requested: false, overriddenRevisionCount: 0 },
    })
    const beforeRead = snapshot()
    expect(await status()).toMatchObject({
      budgets: [{ currency: 'USD', budgetAmount: 30, spentAmount: 45, remaining: -15, limitSource: revisionSource }],
    })
    const full = await status('full')
    expect(full).toMatchObject({
      budgets: [{
        ...original, amountCentavos: 3000, categoryName: 'Groceries', basis: 'gross_cashflow',
        scope: { categoryIds: ['food'] }, currentDefinition: updated,
        limitSource: revisionSource, definitionPolicy: 'definition_in_force_at_plan_period_end',
        mainComparison: { complete: true, remainingCentavos: -1500 },
      }],
    })
    expect(await run('query-transactions', full.budgets[0].contributorQuery)).toMatchObject({
      transactions: [{ id: 'food-nov' }],
      scopedDefinition: {
        budget: { amount: 30, amountCentavos: 3000, currency: 'USD', limitSource: revisionSource },
        scope: { categoryIds: ['food'] },
      },
    })
    expect(await run('get-budget-status', { categoryId: 'food', asOf: '2026-11-30' })).toMatchObject({
      budgets: [{ id: 'plan', remaining: -15 }],
    })
    expect(await status('full', '2026-12-15')).toMatchObject({
      budgets: [{ ...updated, spentAmount: 35, limitSource: currentSource }],
    })
    expect(await run('get-spending-recap', { type: 'monthly', period: '2026-11-30' })).toMatchObject({
      budgetComparisons: [{ budgetCentavos: 3000, currency: 'USD', isOverBudget: true, limitSource: revisionSource }],
    })
    expect(await run('automation-context', { detail: 'full' })).toMatchObject({
      budgets: { active: [{ definitionChangedOn: '2026-12-20', historyBaselineOn: null }] },
    })
    vi.setSystemTime(new Date('2026-11-18T12:00:00Z'))
    expect(await run('get-financial-health-score')).toMatchObject({
      mainConversion: {
        budgetComparisons: [
          { budgetCentavos: 3000, currency: 'USD', isOverBudget: true, limitSource: revisionSource },
        ],
      },
    })
    expect(snapshot()).toEqual(beforeRead)
  })

  it('does not use a weekly NET limit for an earlier monthly gross window across a cadence change', async () => {
    expect(await upsert({ ...updated, period: 'weekly', basis: 'net_consumption' })).toMatchObject({
      success: true,
    })
    expect(await status('full')).toMatchObject({
      budgets: [{ ...original, basis: 'gross_cashflow', budgetAmount: 30, remaining: -15 }],
    })
    const partial = await status('full', '2026-12-15')
    expect(partial).toMatchObject({
      budgets: [{
        period: 'monthly', currency: 'USD', basis: 'gross_cashflow', spentAmount: 0,
        budgetAmount: null, remaining: null, percentUsed: null, isOverBudget: null,
        comparison: { reason: 'plan_period_changed_within_window' },
        mainComparison: { complete: false, remainingCentavos: null },
      }],
    })
    expect(await run('get-spending-recap', { type: 'monthly', period: '2026-11-30' })).toMatchObject({
      budgetComparisons: [{ budgetCentavos: 3000, isOverBudget: true, limitSource: revisionSource }],
    })
    expect(await upsert({ applyToPastPeriods: true })).toMatchObject({
      appliedToPastPeriods: { requested: true, overriddenRevisionCount: 1 },
    })
    expect(await status('full')).toMatchObject({
      budgets: [{
        currency: 'EUR', period: 'weekly', basis: 'net_consumption', budgetAmount: 90,
        scope: { categoryIds: ['travel'] }, remaining: null, complete: false, limitSource: currentSource,
      }],
    })
    expect(await run('get-spending-recap', { type: 'monthly', period: '2026-11-30' })).toMatchObject({
      budgetComparisons: [{ isOverBudget: null, spending: { reason: 'plan_period_mismatch' } }],
    })
  })

  it('does not compare a December window that started weekly and ends monthly against one limit', async () => {
    vi.setSystemTime(new Date('2026-10-01T12:00:00Z'))
    await run('create-budget', {
      ...original,
      budgetId: 'changing-period',
      name: 'Changing period',
      period: 'weekly',
      timeZone: 'UTC',
    })
    vi.setSystemTime(new Date('2026-12-20T18:00:00Z'))
    await run('upsert-budget', {
      budgetId: 'changing-period',
      period: 'monthly',
      timeZone: 'UTC',
    })
    expect(
      await run('get-budget-status', {
        budgetId: 'changing-period',
        start: '2026-12-01',
        end: '2026-12-22',
        asOf: '2026-12-22',
        timeZone: 'UTC',
        detail: 'full',
      })
    ).toMatchObject({
      budgets: [
        {
          budgetAmount: null,
          remaining: null,
          comparison: { limitComparable: false, reason: 'plan_period_changed_within_window' },
          mainComparison: { remainingCentavos: null },
        },
      ],
    })
  })

  it('keeps a deleted category in historical scope instead of reporting an unrestricted limit', async () => {
    await upsert(updated)
    state.db.exec("DELETE FROM categories WHERE id='food'")
    expect(await status('full')).toMatchObject({
      budgets: [{
        categoryId: 'food', currency: 'USD', scope: { categoryIds: ['food'] },
        complete: false, spentAmount: null, limitSource: revisionSource,
      }],
    })
  })

  it('audits the original definition and explicit intent on the first retroactive edit', async () => {
    expect(await upsert({ ...updated, applyToPastPeriods: true })).toMatchObject({
      success: true,
      changed: true,
      revision: { recorded: false },
      appliedToPastPeriods: { requested: true, overriddenRevisionCount: 0 },
    })
    expect(await run('audit-list', { entity: 'budget', entityId: 'plan', action: 'update' })).toMatchObject({
      rows: [
        {
          before: { budget: original, revisions: [] },
          after: { budget: updated, appliedToPastPeriods: true },
        },
      ],
    })
    expect(await status()).toMatchObject({
      budgets: [{ budgetAmount: 90, remaining: 70, limitSource: currentSource }],
    })
  })

  it('previews without writes, rejects stale reviewed retroactive edits and applies a fresh override-only edit', async () => {
    await upsert(updated)
    const beforePreview = snapshot()
    const ordinary = await upsert({ amount: 95, dryRun: true })
    expect(ordinary).toMatchObject({ changed: true, wouldRecordRevision: null, wouldOverrideRevisions: [] })
    const preview = await upsert({ amount: 95, dryRun: true, applyToPastPeriods: true })
    expect(preview).toMatchObject({
      changed: true, previewToken: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      wouldRecordRevision: null,
      wouldOverrideRevisions: [{ supersededOn: '2026-12-20', origin: 'recorded', definition: original }],
    })
    expect(snapshot()).toEqual(beforePreview)
    await upsert({ name: 'Renamed plan' })
    const beforeStale = snapshot()
    expect(await upsert({ amount: 95, applyToPastPeriods: true, previewToken: preview.previewToken })).toMatchObject({
      success: false, reason: 'budget_preview_stale',
    })
    expect(snapshot()).toEqual(beforeStale)
    const reviewed = await upsert({ dryRun: true, applyToPastPeriods: true })
    expect(await upsert({ applyToPastPeriods: true, previewToken: reviewed.previewToken })).toMatchObject({
      success: true, changed: true, appliedToPastPeriods: { requested: true, overriddenRevisionCount: 1 },
    })
    expect(await status()).toMatchObject({
      budgets: [{ currency: 'EUR', budgetAmount: 90, spentAmount: 20, remaining: 70, limitSource: currentSource }],
    })
    const revision = state.db.prepare('SELECT * FROM budget_revisions').get() as { override_audit_id: string }
    expect(await run('audit-show', { id: revision.override_audit_id })).toMatchObject({
      entry: {
        before: { revisions: [{ amount: 3000, currency: 'USD', category_id: 'food' }] },
        after: { appliedToPastPeriods: true, budget: updated },
      },
    })
    expect(await run('automation-context')).toMatchObject({
      budgets: { active: [{ definitionChangedOn: null, historyBaselineOn: null }] },
    })
  })

  it('rolls back a revision on failed budget update and rolls back the audit on failed override marking', async () => {
    state.db.exec(`CREATE TRIGGER reject_budget_update BEFORE UPDATE ON budgets
      BEGIN SELECT RAISE(ABORT, 'budget update failed'); END`)
    const beforeUpdate = snapshot()
    await expect(upsert(updated)).rejects.toThrow('budget update failed')
    expect(snapshot()).toEqual(beforeUpdate)
    state.db.exec('DROP TRIGGER reject_budget_update')
    await upsert(updated)
    state.db.exec(`CREATE TRIGGER reject_revision_override BEFORE UPDATE OF overridden_at ON budget_revisions
      BEGIN SELECT RAISE(ABORT, 'override failed'); END`)
    const beforeOverride = snapshot()
    await expect(upsert({ amount: 95, applyToPastPeriods: true })).rejects.toThrow('override failed')
    expect(snapshot()).toEqual(beforeOverride)
  })

  it('supports direct explicit overrides of the upgrade baseline and records a later edit on that same civil date', async () => {
    state.db.exec(`INSERT INTO budget_revisions
      (id,budget_id,superseded_on,amount,currency,period,basis,scope_json,category_id,origin,recorded_at)
      SELECT 'baseline',id,'2026-12-20',amount,currency,period,basis,scope_json,category_id,'upgrade_baseline','2026-12-20T15:00:00Z'
      FROM budgets WHERE id='plan'`)
    expect(await status()).toMatchObject({
      budgets: [{ budgetAmount: 30, limitSource: { ...revisionSource, provenance: 'upgrade_baseline' } }],
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const budgetTool = tools.find(({ name }) => name === 'get-budget-status')!
      await createProgram([budgetTool]).parseAsync([
        'node',
        'shikin',
        'get-budget-status',
        '--budget-id',
        'plan',
        '--as-of',
        '2026-11-30',
        '--redacted',
        '--json',
      ])
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
        detail: 'summary',
        budgets: [
          { limitSource: { ...revisionSource, provenance: 'upgrade_baseline' } },
        ],
      })
    } finally {
      log.mockRestore()
    }
    expect(await run('automation-context')).toMatchObject({
      budgets: { active: [{ definitionChangedOn: null, historyBaselineOn: '2026-12-20' }] },
    })
    expect(
      await upsert({
        amount: 90,
        currency: 'EUR',
        scope: { categoryIds: ['travel'] },
        applyToPastPeriods: true,
      })
    ).toMatchObject({
      appliedToPastPeriods: { overriddenRevisionCount: 1 },
      budget: { categoryId: 'travel', categoryName: 'Travel' },
    })
    expect(
      await run('audit-list', { entity: 'budget', entityId: 'plan', action: 'update' })
    ).toMatchObject({
      rows: [{
        before: { budget: { categoryName: 'Groceries' }, revisions: [{ id: 'baseline' }] },
        after: { budget: { categoryId: 'travel', categoryName: 'Travel' } },
      }],
    })
    expect(await upsert({ amount: 100 })).toMatchObject({
      revision: { recorded: true, supersededOn: '2026-12-20' },
    })
    expect(await status()).toMatchObject({ budgets: [{ budgetAmount: 90, limitSource: revisionSource }] })
    const deletion = await run('delete-budget', { budgetId: 'plan' })
    expect(deletion).toMatchObject({ wouldDelete: { revisionCount: 2, overriddenRevisionCount: 1 } })
    expect(await run('delete-budget', { budgetId: 'plan', apply: true })).toMatchObject({
      success: true, budgetRevisions: 'deleted_by_foreign_key_cascade_not_restorable_by_generic_undo',
    })
    expect(state.db.prepare('SELECT * FROM budget_revisions').all()).toEqual([])
    expect(await run('audit-list', { entity: 'budget', entityId: 'plan', action: 'delete' })).toMatchObject({
      rows: [{
        before: {
          revisions: expect.arrayContaining([
            expect.objectContaining({
              id: 'baseline',
              origin: 'upgrade_baseline',
              override_audit_id: expect.any(String),
            }),
            expect.objectContaining({ origin: 'recorded', override_audit_id: null }),
          ]),
        },
      }],
    })
  })
})
