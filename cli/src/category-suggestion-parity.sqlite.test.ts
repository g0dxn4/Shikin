// @vitest-environment node
import Database from 'better-sqlite3'
import {
  CATEGORY_HISTORY_SQL,
  normalizeCategoryHistoryText,
  suggestCategory,
  type CategoryHistoryCandidate,
  type CategoryRuleCandidate,
} from '@shikin/finance-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { categoryRulesTools } from './tools/category-rules.js'

const sqlite = vi.hoisted(() => {
  const state = { db: null as unknown as Database.Database }
  const prepare = (sql: string) => state.db.prepare(sql.replace(/\$\d+/g, '?'))
  return {
    state,
    query: <T>(sql: string, params: unknown[] = []) => prepare(sql).all(...params) as T[],
    execute: (sql: string, params: unknown[] = []) => {
      const result = prepare(sql).run(...params)
      return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
    },
    transaction: (fn: () => unknown) => state.db.transaction(fn).immediate(),
  }
})
vi.mock('./database.js', () => ({
  query: sqlite.query,
  execute: sqlite.execute,
  transaction: sqlite.transaction,
}))
vi.mock('@/lib/database', () => ({
  query: async (sql: string, params?: unknown[]) => sqlite.query(sql, params),
  execute: async (sql: string, params?: unknown[]) => sqlite.execute(sql, params),
}))

// Vitest resolves the frontend alias; CLI's TypeScript project does not include app source.
const app = await vi.importActual<{
  suggestCategory(description: string): Promise<unknown>
  learnFromTransaction(description: string, categoryId: string, subcategoryId?: string): Promise<void>
}>('@/lib/auto-categorize')

const run = (name: string, input: Record<string, unknown>) => {
  const tool = categoryRulesTools.find((item) => item.name === name)!
  return tool.execute(tool.schema.parse(input))
}

const changes = () => sqlite.query('SELECT total_changes() AS count')

beforeEach(() => {
  sqlite.state.db = new Database(':memory:')
  sqlite.state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(sqlite.state.db)
  sqlite.state.db.exec(`
    INSERT INTO accounts(id, name, type, currency) VALUES ('a', 'Probe cash', 'cash', 'MXN');
    INSERT INTO categories(id, name, type) VALUES
      ('food', 'Probe Food', 'expense'), ('transport', 'Probe Transport', 'expense'),
      ('groceries', 'Probe Groceries', 'expense'), ('entertainment', 'Probe Entertainment', 'expense');
    INSERT INTO subcategories(id, category_id, name) VALUES ('takeout', 'food', 'Probe Takeout');
    INSERT INTO category_rules(id, pattern, category_id, subcategory_id, hit_count) VALUES
      ('uber', 'uber', 'transport', NULL, 50),
      ('uber-eats', 'uber eats', 'food', 'takeout', 1),
      ('amazon', 'amazon', 'groceries', NULL, 200),
      ('prime', 'amazon prime video annual', 'entertainment', NULL, 1),
      ('metro-z', 'metro', 'transport', NULL, 5),
      ('metro-a', 'metro', 'food', NULL, 5),
      ('literal', '100%_market\\shop', 'groceries', NULL, 1),
      ('legacy', '  CAFÉ   LOCAL  ', 'food', NULL, 1),
      ('blank', '   ', 'transport', NULL, 100);
    INSERT INTO transactions
      (id, account_id, category_id, type, amount, currency, description, date, reporting_treatment, is_archived)
    VALUES
      ('t1', 'a', 'groceries', 'expense', 1500, 'MXN', 'Café Oxxo', '2026-05-01', 'normal', 0),
      ('t2', 'a', 'groceries', 'expense', 1700, 'MXN', 'Café Oxxo Plaza', '2026-05-02', 'normal', 0),
      ('t3', 'a', 'food', 'expense', 1700, 'MXN', 'Café Oxxo', '2026-05-03', 'normal', 0),
      ('t4', 'a', 'food', 'expense', 700, 'MXN', 'Café Oxxo', '2026-05-04', 'normal', 1),
      ('t5', 'a', 'food', 'expense', 800, 'MXN', 'Café Oxxo', '2026-05-05', 'exclude_from_cashflow', 0),
      ('t6', 'a', NULL, 'expense', 900, 'MXN', 'No category', '2026-05-06', 'normal', 0),
      ('t7', 'a', 'food', 'expense', 800, 'MXN', 'Hist100X', '2026-05-06', 'normal', 0),
      ('t8', 'a', 'food', 'expense', 800, 'MXN', 'Hist100Z', '2026-05-06', 'normal', 0),
      ('t9', 'a', 'groceries', 'expense', 800, 'MXN', 'Hist100%_ Centro', '2026-05-06', 'normal', 0),
      ('t10', 'a', 'groceries', 'expense', 800, 'MXN', 'Cafe\u0301 Central', '2026-05-06', 'normal', 0);
  `)
})
afterEach(() => sqlite.state.db.close())

describe('category suggestions on one SQLite ledger', () => {
  it('agrees with core on the same rows and never writes on direct reads', async () => {
    await app.learnFromTransaction('Corner Deli', 'food', 'takeout')
    expect(
      await run('manage-category-rules', {
        action: 'create',
        pattern: '  NETFLIX   Premium  ',
        categoryId: 'entertainment',
      })
    ).toMatchObject({ success: true })

    const rules = sqlite.query<CategoryRuleCandidate>('SELECT * FROM category_rules')
    expect(rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pattern: 'corner deli', category_id: 'food' }),
        expect.objectContaining({ pattern: 'netflix premium', category_id: 'entertainment' }),
        expect.objectContaining({ id: 'legacy', pattern: '  CAFÉ   LOCAL  ' }),
      ])
    )
    const before = changes()
    const probes = [
      ['UBER EATS 1234', 'food', 'Probe Food', 0.8],
      ['Uber', 'transport', 'Probe Transport', 1],
      ['ub', 'transport', 'Probe Transport', 0.8],
      ['amaz', 'groceries', 'Probe Groceries', 0.8],
      ['amazon prime', 'groceries', 'Probe Groceries', 0.8],
      ['Metro Centro', 'food', 'Probe Food', 0.8],
      ['netf', 'entertainment', 'Probe Entertainment', 0.8],
      ['Café Oxxo', 'groceries', 'Probe Groceries', 0.6],
      ['Cafe\u0301 Central', 'groceries', 'Probe Groceries', 0.6],
      ['Hist100%_', 'groceries', 'Probe Groceries', 0.6],
      ['Hist100_', null, null, null],
      ['uber  eats', 'food', 'Probe Food', 1],
      ['100%_MARKET\\SHOP #42', 'groceries', 'Probe Groceries', 0.8],
      ['100X_market\\shop', null, null, null],
      ['100%Xmarket\\shop', null, null, null],
      ['100%_marketshop', null, null, null],
      ['CAFE\u0301 LOCAL', 'food', 'Probe Food', 1],
      ['Corner Deli', 'food', 'Probe Food', 1],
      ['Netflix Premium', 'entertainment', 'Probe Entertainment', 1],
      ['No category', null, null, null],
      ['Unknown merchant', null, null, null],
    ] as const

    for (const [description, categoryId, categoryName, confidence] of probes) {
      const history = sqlite.query<CategoryHistoryCandidate>(CATEGORY_HISTORY_SQL, [
        normalizeCategoryHistoryText(description),
      ])
      const core = suggestCategory({ description, rules, history })
      expect(core?.categoryId ?? null, description).toBe(categoryId)
      expect(core?.confidence ?? null, description).toBe(confidence)
      expect(await app.suggestCategory(description), description).toEqual(
        core && {
          category_id: core.categoryId,
          subcategory_id: core.subcategoryId,
          confidence: core.confidence,
          ...(core.ruleId !== null ? { rule_id: core.ruleId } : {}),
        }
      )
      const cliSuggestion = core && {
        categoryId: core.categoryId,
        categoryName,
        confidence: core.confidence,
      }
      expect(await run('suggest-category', { description }), description).toMatchObject({
        success: true,
        suggestion: cliSuggestion,
      })
      expect(
        await run('manage-category-rules', { action: 'suggest', pattern: description }),
        description
      ).toMatchObject({ success: true, suggestion: cliSuggestion })
    }
    expect(changes()).toEqual(before)
  })

  it('uses partial-rule and history confidence for queue previews and refuses blank rules', async () => {
    const before = changes()
    expect(
      await run('suggest-category', { description: 'ub', enqueue: true, dryRun: true })
    ).toMatchObject({
      success: true,
      directSuggestion: { categoryId: 'transport', confidence: 0.8 },
      wouldEnqueue: { suggestedCategoryId: 'transport', confidence: 0.8 },
    })
    expect(
      await run('suggest-category', { description: 'Café Oxxo', enqueue: true, dryRun: true })
    ).toMatchObject({
      success: true,
      directSuggestion: { categoryId: 'groceries', confidence: 0.6 },
      wouldEnqueue: { suggestedCategoryId: 'groceries', confidence: 0.6 },
    })
    expect(
      await run('manage-category-rules', { action: 'create', pattern: ' \t ', categoryId: 'food' })
    ).toEqual({
      success: false,
      message: 'A non-blank pattern is required to create a rule.',
    })
    expect(changes()).toEqual(before)
  })

  it.each([
    ['ub', 'food', undefined, undefined, 0],
    ['Café Oxxo', 'groceries', undefined, undefined, 0.6],
    ['UBER EATS 1234', 'food', undefined, undefined, 0.8],
    ['Uber Eats', 'food', 'takeout', undefined, 1],
    ['Uber Eats', 'food', 'dine-in', undefined, 0],
    ['Uber Eats', 'food', 'dine-in', 0.3, 0.3],
    ['Unknown merchant', 'food', undefined, undefined, 0],
  ] as const)(
    'only inherits automatic confidence from a matching suggestion for %s',
    async (description, categoryId, subcategoryId, confidence, expected) => {
      sqlite.state.db.exec(
        "INSERT INTO subcategories(id, category_id, name) VALUES ('dine-in', 'food', 'Probe Dine In')"
      )
      expect(
        await run('suggest-category', {
          description,
          enqueue: true,
          categoryId,
          subcategoryId,
          confidence,
        })
      ).toMatchObject({
        success: true,
        suggestion: { confidence: expected },
      })
      expect(sqlite.query('SELECT confidence FROM category_suggestions')).toEqual([
        { confidence: expected },
      ])
      if (description === 'Uber Eats') {
        const result = await run('suggest-category', { description })
        expect(result.suggestion).toEqual({
          categoryId: 'food',
          categoryName: 'Probe Food',
          confidence: 1,
        })
      }
    }
  )

  it('refuses mismatched subcategories and missing transactions before queueing', async () => {
    const before = changes()
    const input = { description: 'Uber', enqueue: true, categoryId: 'transport' }
    expect(
      await run('suggest-category', { ...input, subcategoryId: 'takeout' })
    ).toMatchObject({ success: false, reason: 'subcategory_category_mismatch' })
    expect(
      await run('suggest-category', { ...input, transactionId: 'tx-missing' })
    ).toMatchObject({ success: false, reason: 'transaction_not_found' })
    expect(changes()).toEqual(before)
  })

  it('reuses a legacy pattern when learning, creating, or approving without rewriting it', async () => {
    const description = 'Cafe\u0301 Local'
    await app.learnFromTransaction(description, 'food', 'takeout')
    const findLegacy = () =>
      sqlite.query(
        'SELECT id, pattern, category_id, hit_count, subcategory_id FROM category_rules WHERE id = ?',
        ['legacy']
      )
    expect(findLegacy()).toEqual([
      {
        id: 'legacy',
        pattern: '  CAFÉ   LOCAL  ',
        category_id: 'food',
        hit_count: 2,
        subcategory_id: 'takeout',
      },
    ])

    expect(
      await run('manage-category-rules', {
        action: 'create',
        pattern: description,
        categoryId: 'groceries',
      })
    ).toMatchObject({ success: true })
    expect(findLegacy()).toMatchObject([{ category_id: 'groceries' }])

    await run('suggest-category', { description, enqueue: true, categoryId: 'food' })
    const [queued] = sqlite.query<{ id: string }>('SELECT id FROM category_suggestions')
    expect(await run('approve-suggestion', { id: queued.id, createRule: true })).toMatchObject({
      success: true,
      rule: { action: 'updated', ruleId: 'legacy' },
    })
    expect(findLegacy()).toEqual([
      {
        id: 'legacy',
        pattern: '  CAFÉ   LOCAL  ',
        category_id: 'food',
        hit_count: 2,
        subcategory_id: null,
      },
    ])
    expect(sqlite.query('SELECT id FROM category_rules WHERE pattern = ?', ['café local'])).toEqual([])
  })

  it.each([
    ['uber', 'groceries', 1],
    ['  UBER  ', 'food', 1],
    ['  UBER  ', 'food', 50],
  ])('can repoint %j with a second rule for %s (%i hits)', async (pattern, secondCategory, hits) => {
    sqlite.execute('UPDATE category_rules SET pattern = ? WHERE id = ?', [pattern, 'uber'])
    sqlite.execute(
      'INSERT INTO category_rules(id, pattern, category_id, hit_count) VALUES (?, ?, ?, ?)',
      ['zzz-uber', 'uber', secondCategory, hits]
    )
    expect(
      await run('manage-category-rules', {
        action: 'create',
        pattern: 'Uber',
        categoryId: 'food',
        subcategoryId: 'takeout',
      })
    ).toMatchObject({ success: true })
    expect(await app.suggestCategory('Uber')).toMatchObject({
      category_id: 'food',
      subcategory_id: 'takeout',
      rule_id: 'uber',
    })
    expect(await run('suggest-category', { description: 'Uber' })).toMatchObject({
      suggestion: { categoryId: 'food', confidence: 1 },
    })
    expect(
      sqlite.query(
        "SELECT id, pattern, category_id, hit_count FROM category_rules WHERE id IN ('uber', 'zzz-uber') ORDER BY id"
      )
    ).toEqual([
      { id: 'uber', pattern, category_id: 'food', hit_count: 50 },
      { id: 'zzz-uber', pattern: 'uber', category_id: secondCategory, hit_count: hits },
    ])
  })

  it('inserts a new rule and overwrites a single rule without changing its identity or hits', async () => {
    const create = (pattern: string, categoryId: string) =>
      run('manage-category-rules', { action: 'create', pattern, categoryId })
    expect(await create('First Market', 'groceries')).toMatchObject({ success: true })
    expect(await run('suggest-category', { description: 'First Market' })).toMatchObject({
      suggestion: { categoryId: 'groceries', confidence: 1 },
    })
    expect(await create('Uber', 'food')).toMatchObject({ success: true })
    expect(await run('suggest-category', { description: 'Uber' })).toMatchObject({
      suggestion: { categoryId: 'food', confidence: 1 },
    })
    expect(sqlite.query('SELECT hit_count FROM category_rules WHERE id = ?', ['uber'])).toEqual([
      { hit_count: 50 },
    ])
  })

  it('refuses an exact stored-pattern collision in create, approval preview, and approval', async () => {
    await app.learnFromTransaction('Uber', 'food')
    const queued = await run('suggest-category', {
      description: 'Uber',
      enqueue: true,
      categoryId: 'food',
    })
    expect(queued).toMatchObject({ success: true })
    const before = changes()
    const refusal = {
      success: false,
      reason: 'category_rule_conflict',
      conflictingRuleId: expect.any(String),
      conflictingCategoryId: 'food',
      message:
        'Cannot save a rule for "uber" → Probe Food: another rule already stores that exact pattern for Probe Food. Change or remove that rule first.',
    }
    expect(
      await run('manage-category-rules', { action: 'create', pattern: ' UBER ', categoryId: 'food' })
    ).toEqual(refusal)
    for (const dryRun of [true, false]) {
      expect(
        await run('approve-suggestion', { id: queued.suggestion.id, createRule: true, dryRun })
      ).toEqual(refusal)
    }
    expect(changes()).toEqual(before)
    expect(await run('suggest-category', { description: 'Uber' })).toMatchObject({
      success: true,
      suggestion: { categoryId: 'transport', confidence: 1 },
    })
  })

  it('preserves an orphaned rule in core and frontend but does not offer it via the CLI', async () => {
    sqlite.state.db.exec(`
      INSERT INTO categories(id, name, type) VALUES ('deleted', 'Probe Deleted', 'expense');
      INSERT INTO category_rules(id, pattern, category_id) VALUES ('orphan', 'corner shop', 'deleted');
      PRAGMA foreign_keys = OFF;
      DELETE FROM categories WHERE id = 'deleted';
      PRAGMA foreign_keys = ON;
    `)
    const before = changes()
    const description = 'Corner Shop'
    const rules = sqlite.query<CategoryRuleCandidate>('SELECT * FROM category_rules')
    expect(suggestCategory({ description, rules, history: [] })).toMatchObject({
      categoryId: 'deleted',
      confidence: 1,
      ruleId: 'orphan',
    })
    expect(await app.suggestCategory(description)).toEqual({
      category_id: 'deleted',
      subcategory_id: null,
      confidence: 1,
      rule_id: 'orphan',
    })
    expect(await run('suggest-category', { description })).toMatchObject({
      success: true,
      suggestion: null,
    })
    expect(changes()).toEqual(before)
  })
})
