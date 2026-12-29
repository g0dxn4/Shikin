// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import dayjs from 'dayjs'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type * as OsModule from 'node:os'
import type * as DatabaseModule from './database.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { parseToolInput } from './tool-input.js'

type ToolResult = Record<string, unknown> & { success?: boolean; reason?: string; message?: string }
type Run = (name: string, input?: Record<string, unknown>) => Promise<ToolResult>

const tempDirs = new Set<string>()
const cleanupCallbacks = new Set<() => void>()

function createLedger(seed: (db: Database.Database) => void = () => {}) {
  const tempHome = mkdtempSync(join(tmpdir(), 'shikin-currency-honesty-'))
  tempDirs.add(tempHome)
  const dataDir = join(tempHome, '.local', 'share', 'com.asf.shikin')
  mkdirSync(dataDir, { recursive: true })
  const dbPath = join(dataDir, 'shikin.db')
  const db = new Database(dbPath)
  try {
    db.pragma('foreign_keys = ON')
    runHostedTestMigrations(db)
    seed(db)
  } finally {
    db.close()
  }
  return { tempHome, dbPath }
}

async function loadTools(tempHome: string): Promise<Run> {
  vi.resetModules()
  vi.stubEnv('HOME', tempHome)
  vi.stubEnv('XDG_DATA_HOME', '')
  vi.doMock('node:os', async () => {
    const actual = await vi.importActual<typeof OsModule>('node:os')
    return { ...actual, homedir: () => tempHome }
  })
  // Dynamic import on purpose: each temp HOME needs a fresh module graph bound to its database path.
  const { tools } = await import('./tools.js')
  const databaseModule = await import('./database.js')
  cleanupCallbacks.add(() => databaseModule.close())
  return async (name, input = {}) => {
    const tool = tools.find((candidate) => candidate.name === name)
    if (!tool) throw new Error(`Unknown tool ${name}`)
    return (await tool.execute(parseToolInput(tool.schema, input))) as ToolResult
  }
}

function readRows<T>(dbPath: string, sql: string): T[] {
  const db = new Database(dbPath, { readonly: true })
  try {
    return db.prepare(sql).all() as T[]
  } finally {
    db.close()
  }
}

function countRows(dbPath: string, tables: string[]) {
  return Object.fromEntries(
    tables.map((table) => [
      table,
      readRows<{ count: number }>(dbPath, `SELECT COUNT(*) AS count FROM ${table}`)[0].count,
    ])
  )
}

const today = () => dayjs().format('YYYY-MM-DD')

function seedCards(db: Database.Database, cards: Array<[string, string, string, number, number]>) {
  const insert = db.prepare(
    `INSERT INTO accounts (id, name, type, currency, balance, credit_limit)
     VALUES (?, ?, 'credit_card', ?, ?, ?)`
  )
  for (const card of cards) insert.run(...card)
}

const MIXED_CARDS: Array<[string, string, string, number, number]> = [
  ['cc-usd', 'USD Card', 'USD', -10_000, 50_000],
  ['cc-mxn', 'MXN Card', 'MXN', -20_000, 100_000],
]

afterEach(() => {
  for (const cleanup of cleanupCallbacks) cleanup()
  cleanupCallbacks.clear()
  vi.doUnmock('node:os')
  vi.unstubAllEnvs()
  vi.resetModules()
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
  tempDirs.clear()
})

describe('credit card status never adds unlike currencies', () => {
  it('reports per-currency totals and an incomplete main-currency balance without a direct rate', async () => {
    const { tempHome } = createLedger((db) => seedCards(db, MIXED_CARDS))
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'MXN' })

    const result = await run('get-credit-card-status')

    expect(result.summary).toMatchObject({
      totalCards: 2,
      currency: null,
      mixedCurrency: true,
      totalBalance: null,
      totalLimit: null,
      totalAvailable: null,
      overallUtilization: null,
      totalAmountToPay: null,
      totalMinimumDue: null,
      unknownCurrencyCards: [],
      totalsByCurrency: [
        expect.objectContaining({
          currency: 'MXN',
          cardCount: 1,
          totalBalance: 200,
          totalLimit: 1000,
          totalAvailable: 800,
          overallUtilization: 20,
        }),
        expect.objectContaining({
          currency: 'USD',
          cardCount: 1,
          totalBalance: 100,
          totalLimit: 500,
          totalAvailable: 400,
          overallUtilization: 20,
        }),
      ],
    })
    expect(result.mainConversion).toMatchObject({
      balance: {
        complete: false,
        reason: 'missing_direct_rate',
        toCurrency: 'MXN',
        totalCentavos: null,
        unresolvedIds: ['cc-usd'],
      },
    })
    expect(result.message).not.toContain('$')
    expect(result.message).toContain('MXN: balance 200.00')
    expect(result.message).toContain('USD: balance 100.00')
    expect(result.message).toContain('No combined main-currency balance: incomplete')
  })

  it('combines into the main currency only when dated FX coverage is complete', async () => {
    const { tempHome } = createLedger((db) => seedCards(db, MIXED_CARDS))
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'MXN' })
    await run('set-exchange-rate', {
      fromCurrency: 'USD',
      toCurrency: 'MXN',
      rateDecimal: '17',
      effectiveFrom: today(),
    })

    const result = await run('get-credit-card-status')

    expect(result.summary).toMatchObject({ totalBalance: null, mixedCurrency: true })
    expect(result.mainConversion).toMatchObject({
      balance: { complete: true, toCurrency: 'MXN', totalCentavos: 190_000, unresolvedIds: [] },
    })
    expect(result.message).toContain('Combined balance in main currency: MXN 1900.00')
  })

  it('marks the combination incomplete when no main currency is configured', async () => {
    const { tempHome } = createLedger((db) => seedCards(db, MIXED_CARDS))
    const run = await loadTools(tempHome)

    const result = await run('get-credit-card-status')

    expect(result.mainConversion).toMatchObject({
      balance: { complete: false, reason: 'main_currency_unconfigured', totalCentavos: null },
    })
    expect(result.summary).toMatchObject({ totalBalance: null })
  })

  it('reports a card without a currency as unknown instead of counting it as dollars', async () => {
    const { tempHome } = createLedger((db) =>
      seedCards(db, [
        ['cc-usd', 'USD Card', 'USD', -10_000, 50_000],
        ['cc-blank', 'Blank Card', '', -5_000, 20_000],
      ])
    )
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'USD' })

    const result = await run('get-credit-card-status')

    expect(result.summary).toMatchObject({
      totalBalance: null,
      totalsByCurrency: [expect.objectContaining({ currency: 'USD', totalBalance: 100 })],
      unknownCurrencyCards: [{ id: 'cc-blank', name: 'Blank Card' }],
    })
    expect(result.cards).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'cc-blank', currency: null })])
    )
    expect(result.mainConversion).toMatchObject({
      balance: { complete: false, reason: 'unknown_currency', totalCentavos: null },
    })
    expect(result.message).not.toContain('$')
  })

  it('keeps scalar totals for a single-currency ledger and labels them with the currency code', async () => {
    const { tempHome } = createLedger((db) =>
      seedCards(db, [['cc-mxn', 'MXN Card', 'MXN', -20_000, 100_000]])
    )
    const run = await loadTools(tempHome)

    const result = await run('get-credit-card-status')

    expect(result.summary).toMatchObject({
      currency: 'MXN',
      mixedCurrency: false,
      totalBalance: 200,
      totalLimit: 1000,
      overallUtilization: 20,
    })
    expect(result.message).toContain('Total balance: MXN 200.00')
    expect(result.message).not.toContain('$')
  })
})

describe('debt payoff plans never add unlike currencies', () => {
  it('plans each currency separately and reports an incomplete main-currency total', async () => {
    const { tempHome } = createLedger((db) => seedCards(db, MIXED_CARDS))
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'MXN' })

    const result = await run('get-debt-payoff-plan')

    expect(result).toMatchObject({
      success: true,
      currency: null,
      totalDebt: null,
      monthsToPayoff: null,
      estimatedTotalMinimumPayment: null,
      payoffOrder: null,
      unknownCurrencyDebts: [],
      plansByCurrency: [
        expect.objectContaining({
          currency: 'MXN',
          totalDebt: 200,
          estimatedTotalMinimumPayment: 25,
        }),
        expect.objectContaining({
          currency: 'USD',
          totalDebt: 100,
          estimatedTotalMinimumPayment: 25,
        }),
      ],
      mainConversion: {
        complete: false,
        reason: 'missing_direct_rate',
        toCurrency: 'MXN',
        totalCentavos: null,
      },
    })
    expect(result.debts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'USD Card', currency: 'USD', balance: 100 }),
        expect.objectContaining({ name: 'MXN Card', currency: 'MXN', balance: 200 }),
      ])
    )
    expect(result.message).not.toContain('$')
  })

  it('combines debt into the main currency only with complete dated FX coverage', async () => {
    const { tempHome } = createLedger((db) => seedCards(db, MIXED_CARDS))
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'MXN' })
    await run('set-exchange-rate', {
      fromCurrency: 'USD',
      toCurrency: 'MXN',
      rateDecimal: '17',
      effectiveFrom: today(),
    })

    const result = await run('get-debt-payoff-plan')

    expect(result).toMatchObject({
      totalDebt: null,
      mainConversion: { complete: true, toCurrency: 'MXN', totalCentavos: 190_000 },
    })
  })

  it('refuses an extra payment across currencies until a plan currency is chosen', async () => {
    const { tempHome } = createLedger((db) => seedCards(db, MIXED_CARDS))
    const run = await loadTools(tempHome)

    const refused = await run('get-debt-payoff-plan', { extraPayment: 50 })
    expect(refused).toMatchObject({
      success: false,
      reason: 'currency_required_for_extra_payment',
      currencies: ['MXN', 'USD'],
    })

    const planned = await run('get-debt-payoff-plan', { extraPayment: 25, currency: 'USD' })
    expect(planned).toMatchObject({
      success: true,
      currency: 'USD',
      totalDebt: 100,
      estimatedTotalMinimumPayment: 25,
      monthsToPayoff: 2,
      payoffOrder: ['USD Card'],
    })
    expect(planned.message).toContain('USD 100.00')
    expect(planned.message).not.toContain('$')
  })
})

describe('creating records without a currency uses the configured main currency', () => {
  const tables = ['accounts', 'cashflow_buckets', 'investments', 'receivables', 'subscriptions']

  async function createEverything(run: Run, currency?: string) {
    const explicit = currency ? { currency } : {}
    return {
      account: await run('create-account', { name: 'Wallet', ...explicit }),
      upsertDryRun: await run('upsert-account', { name: 'Upserted', dryRun: true, ...explicit }),
      upsert: await run('upsert-account', { name: 'Upserted', ...explicit }),
      bucket: await run('create-bucket', { name: 'Rent', ...explicit }),
      investment: await run('manage-investment', {
        action: 'add',
        name: 'Treasury',
        symbol: 'CETES',
        type: 'cetes',
        shares: 1,
        avgCost: 10,
        ...explicit,
      }),
      receivable: await run('manage-receivable', {
        action: 'create',
        payer: 'Client',
        amount: 100,
        dueDate: '2030-01-01',
        apply: true,
        ...explicit,
      }),
      subscription: await run('create-subscription', {
        name: 'Streaming',
        amount: 99,
        nextBillingDate: '2030-01-01',
        ...explicit,
      }),
    }
  }

  function storedCurrencies(dbPath: string) {
    return {
      accounts: readRows(dbPath, 'SELECT name, currency FROM accounts ORDER BY name'),
      buckets: readRows(dbPath, 'SELECT name, currency FROM cashflow_buckets'),
      investments: readRows(dbPath, 'SELECT symbol, currency FROM investments'),
      receivables: readRows(dbPath, 'SELECT payer, currency FROM receivables'),
      subscriptions: readRows(dbPath, 'SELECT name, currency FROM subscriptions'),
    }
  }

  it('stores the main currency, never USD, when currency is omitted', async () => {
    const { tempHome, dbPath } = createLedger()
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'MXN' })

    const results = await createEverything(run)

    for (const result of Object.values(results)) expect(result.success).not.toBe(false)
    expect(results.upsertDryRun).toMatchObject({ dryRun: true })
    expect(JSON.stringify(results.upsertDryRun)).toContain('"currency":"MXN"')
    expect(results.account.message).not.toContain('$')
    expect(storedCurrencies(dbPath)).toEqual({
      accounts: [
        { name: 'Upserted', currency: 'MXN' },
        { name: 'Wallet', currency: 'MXN' },
      ],
      buckets: [{ name: 'Rent', currency: 'MXN' }],
      investments: [{ symbol: 'CETES', currency: 'MXN' }],
      receivables: [{ payer: 'Client', currency: 'MXN' }],
      subscriptions: [{ name: 'Streaming', currency: 'MXN' }],
    })
  })

  it('refuses and writes nothing when currency is omitted and no main currency is configured', async () => {
    const { tempHome, dbPath } = createLedger()
    const run = await loadTools(tempHome)
    const before = countRows(dbPath, [...tables, 'audit_log'])

    const results = await createEverything(run)

    const subjects: Record<string, string> = {
      account: 'account',
      upsertDryRun: 'account',
      upsert: 'account',
      bucket: 'cashflow bucket',
      investment: 'investment',
      receivable: 'receivable',
      subscription: 'subscription',
    }
    for (const [name, result] of Object.entries(results)) {
      expect({ name, ...result }).toEqual({
        name,
        success: false,
        complete: false,
        reason: 'main_currency_unconfigured',
        message: `No currency was given for the new ${subjects[name]} and no main currency is configured. Pass currency explicitly, or set the main currency first (set-main-currency). Nothing was written.`,
      })
    }
    expect(countRows(dbPath, [...tables, 'audit_log'])).toEqual(before)
  })

  it('still accepts an explicit currency without a configured main currency', async () => {
    const { tempHome, dbPath } = createLedger()
    const run = await loadTools(tempHome)

    const results = await createEverything(run, 'EUR')

    for (const result of Object.values(results)) expect(result.success).not.toBe(false)
    expect(storedCurrencies(dbPath)).toEqual({
      accounts: [
        { name: 'Upserted', currency: 'EUR' },
        { name: 'Wallet', currency: 'EUR' },
      ],
      buckets: [{ name: 'Rent', currency: 'EUR' }],
      investments: [{ symbol: 'CETES', currency: 'EUR' }],
      receivables: [{ payer: 'Client', currency: 'EUR' }],
      subscriptions: [{ name: 'Streaming', currency: 'EUR' }],
    })
  })

  it('keeps inheriting the linked account currency for receivables and subscriptions', async () => {
    const { tempHome, dbPath } = createLedger((db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance) VALUES ('acct-usd', 'Dollars', 'checking', 'USD', 0)`
      ).run()
    })
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'MXN' })

    await run('manage-receivable', {
      action: 'create',
      payer: 'Client',
      amount: 100,
      dueDate: '2030-01-01',
      accountId: 'acct-usd',
      apply: true,
    })
    await run('create-subscription', {
      name: 'Streaming',
      amount: 9,
      nextBillingDate: '2030-01-01',
      accountId: 'acct-usd',
    })

    expect(readRows(dbPath, 'SELECT currency FROM receivables')).toEqual([{ currency: 'USD' }])
    expect(readRows(dbPath, 'SELECT currency FROM subscriptions')).toEqual([{ currency: 'USD' }])
  })
})

describe("the shipped 022 DEFAULT 'USD' on budgets and goals is never relied on", () => {
  const SOURCE_ROOTS = ['cli/src', 'src', 'scripts', 'packages/finance-core/src']
  const isWritePathSource = (path: string) =>
    /\.(ts|tsx|mjs|js)$/.test(path) &&
    !/\.test\.|test-schema|test-helper|fixtures|node_modules|dist\//.test(path)

  function sourceFiles(): string[] {
    return SOURCE_ROOTS.flatMap((root) =>
      readdirSync(resolve(process.cwd(), root), { recursive: true, encoding: 'utf8' })
        .map((entry) => join(root, entry))
        .filter(isWritePathSource)
    )
  }

  it('documents that the migrated columns still carry the legacy default', () => {
    const { dbPath } = createLedger()
    for (const table of ['budgets', 'goals']) {
      expect(
        readRows<{ name: string; dflt_value: string | null }>(
          dbPath,
          `SELECT name, dflt_value FROM pragma_table_info('${table}') WHERE name = 'currency'`
        )
      ).toEqual([{ name: 'currency', dflt_value: "'USD'" }])
    }
  })

  it('names the currency column in every budgets and goals insert', () => {
    const inserts: Array<{ file: string; table: string; columns: string | null }> = []
    for (const file of sourceFiles()) {
      const text = readFileSync(resolve(process.cwd(), file), 'utf8')
      for (const match of text.matchAll(
        /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+(budgets|goals)\b\s*(\(([^)]*)\))?/gi
      )) {
        inserts.push({ file: relative('.', file), table: match[1], columns: match[3] ?? null })
      }
    }

    expect(new Set(inserts.map((insert) => insert.file))).toEqual(
      new Set([
        'cli/src/tools/budgets-and-net-worth.ts',
        'cli/src/tools/goals.ts',
        'src/stores/budget-store.ts',
        'src/stores/goal-store.ts',
      ])
    )
    for (const insert of inserts) {
      expect({ ...insert, namesCurrency: /\bcurrency\b/.test(insert.columns ?? '') }).toEqual({
        ...insert,
        namesCurrency: true,
      })
    }
  })

  it('stores the main currency on new budgets and goals and refuses without one', async () => {
    const seedCategory = (db: Database.Database) =>
      db.prepare(`INSERT INTO categories (id, name, type) VALUES ('food', 'Food', 'expense')`).run()
    const unconfigured = createLedger(seedCategory)
    const runUnconfigured = await loadTools(unconfigured.tempHome)
    const before = countRows(unconfigured.dbPath, ['budgets', 'goals', 'audit_log'])

    expect(
      await runUnconfigured('create-budget', { categoryId: 'food', name: 'Food', amount: 100 })
    ).toMatchObject({ success: false, reason: 'main_currency_unconfigured' })
    expect(await runUnconfigured('create-goal', { name: 'Trip', targetAmount: 500 })).toMatchObject(
      { success: false, reason: 'main_currency_unconfigured' }
    )
    expect(countRows(unconfigured.dbPath, ['budgets', 'goals', 'audit_log'])).toEqual(before)

    const configured = createLedger(seedCategory)
    const run = await loadTools(configured.tempHome)
    await run('set-main-currency', { currency: 'MXN' })
    await run('create-budget', { categoryId: 'food', name: 'Food', amount: 100 })
    await run('upsert-budget', { budgetId: 'budget-upserted', name: 'Upserted', amount: 50 })
    await run('create-goal', { name: 'Trip', targetAmount: 500 })

    expect(readRows(configured.dbPath, 'SELECT name, currency FROM budgets ORDER BY name')).toEqual(
      [
        { name: 'Food', currency: 'MXN' },
        { name: 'Upserted', currency: 'MXN' },
      ]
    )
    expect(readRows(configured.dbPath, 'SELECT name, currency FROM goals')).toEqual([
      { name: 'Trip', currency: 'MXN' },
    ])
  })
})

describe('the main currency changing between planning and the write', () => {
  async function loadToolsWithMainCurrencyChange(tempHome: string, dbPath: string) {
    const trigger = { armed: false }
    vi.resetModules()
    vi.stubEnv('HOME', tempHome)
    vi.stubEnv('XDG_DATA_HOME', '')
    vi.doMock('node:os', async () => {
      const actual = await vi.importActual<typeof OsModule>('node:os')
      return { ...actual, homedir: () => tempHome }
    })
    vi.doMock('./database.js', async () => {
      const actual = await vi.importActual<typeof DatabaseModule>('./database.js')
      return {
        ...actual,
        // Another writer changes the main currency just before the create's write transaction.
        transaction: <T>(fn: () => T): T => {
          if (trigger.armed) {
            trigger.armed = false
            const other = new Database(dbPath)
            try {
              other.prepare("UPDATE settings SET value = 'USD' WHERE key = 'main_currency'").run()
            } finally {
              other.close()
            }
          }
          return actual.transaction(fn)
        },
      }
    })
    // Dynamic import on purpose: the mocked database module must be bound per temp HOME.
    const { tools } = await import('./tools.js')
    const databaseModule = await import('./database.js')
    cleanupCallbacks.add(() => databaseModule.close())
    const run: Run = async (name, input = {}) => {
      const tool = tools.find((candidate) => candidate.name === name)
      if (!tool) throw new Error(`Unknown tool ${name}`)
      return (await tool.execute(parseToolInput(tool.schema, input))) as ToolResult
    }
    return { run, arm: () => (trigger.armed = true) }
  }

  afterEach(() => vi.doUnmock('./database.js'))

  it('rolls back an account opening and a bucket instead of storing the stale currency', async () => {
    const { tempHome, dbPath } = createLedger()
    const { run, arm } = await loadToolsWithMainCurrencyChange(tempHome, dbPath)
    await run('set-main-currency', { currency: 'MXN' })
    const tables = [
      'accounts',
      'transactions',
      'cashflow_buckets',
      'investments',
      'subscriptions',
      'audit_log',
    ]
    const before = countRows(dbPath, tables)

    arm()
    await expect(run('create-account', { name: 'Opening', balance: 25 })).rejects.toThrow(
      'The main currency changed while this record was being created. Nothing was written; retry.'
    )
    await run('set-main-currency', { currency: 'MXN' })
    const beforeBucket = countRows(dbPath, tables)
    arm()
    await expect(run('create-bucket', { name: 'Rent' })).rejects.toThrow(
      'The main currency changed while this record was being created.'
    )

    expect(countRows(dbPath, tables)).toEqual({ ...beforeBucket })
    expect(beforeBucket).toEqual({ ...before, audit_log: before.audit_log + 1 })
  })
})

describe('review follow-ups: currency edge cases', () => {
  it('keeps single-number card totals null when a zero-balance card is in another currency', async () => {
    const { tempHome } = createLedger((db) =>
      seedCards(db, [
        ['cc-usd', 'USD Card', 'USD', -10_000, 50_000],
        ['cc-mxn', 'MXN Card', 'MXN', 0, 100_000],
      ])
    )
    const run = await loadTools(tempHome)

    const result = await run('get-credit-card-status')

    expect(result.summary).toMatchObject({
      currency: null,
      totalBalance: null,
      totalsByCurrency: [
        expect.objectContaining({ currency: 'MXN', cardCount: 1, totalBalance: 0 }),
        expect.objectContaining({ currency: 'USD', cardCount: 1, totalBalance: 100 }),
      ],
    })
  })

  it('groups statement amounts by statement currency even when it differs from the card', async () => {
    const asOf = dayjs()
    const { tempHome } = createLedger((db) => {
      seedCards(db, [['cc-usd', 'USD Card', 'USD', -10_000, 50_000]])
      db.prepare(
        `INSERT INTO credit_card_statements (id, account_id, statement_start_date, statement_end_date, due_date, statement_balance, minimum_payment, currency)
         VALUES ('st-mxn', 'cc-usd', ?, ?, ?, 30000, 5000, 'MXN')`
      ).run(
        asOf.subtract(1, 'month').format('YYYY-MM-DD'),
        asOf.subtract(1, 'day').format('YYYY-MM-DD'),
        asOf.add(10, 'day').format('YYYY-MM-DD')
      )
    })
    const run = await loadTools(tempHome)

    const result = await run('get-credit-card-status')

    expect(result.summary).toMatchObject({
      totalBalance: null,
      totalAmountToPay: null,
      totalsByCurrency: [
        expect.objectContaining({ currency: 'MXN', cardCount: 0, totalStatementBalance: 300 }),
        expect.objectContaining({ currency: 'USD', cardCount: 1, totalStatementBalance: 0 }),
      ],
    })
  })

  it('says the extra payment skips debts with no stored currency', async () => {
    const { tempHome } = createLedger((db) =>
      seedCards(db, [
        ['cc-usd', 'USD Card', 'USD', -10_000, 50_000],
        ['cc-blank', 'Blank Card', '', -5_000, 20_000],
      ])
    )
    const run = await loadTools(tempHome)

    const result = await run('get-debt-payoff-plan', { extraPayment: 25 })

    expect(result).toMatchObject({
      success: true,
      totalDebt: null,
      plansByCurrency: [
        expect.objectContaining({ currency: 'USD', totalDebt: 100, extraMonthlyPayment: 25 }),
      ],
      unknownCurrencyDebts: [{ id: 'cc-blank', name: 'Blank Card', balance: 50 }],
    })
    expect(result.message).toContain('USD 100.00 with USD 25.00/month extra')
    expect(result.message).toContain('the extra payment is not applied to them')
  })

  it('keeps an existing account currency when upsert-account omits currency', async () => {
    const { tempHome, dbPath } = createLedger((db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance) VALUES ('acct-mxn', 'Pesos', 'checking', 'MXN', 0)`
      ).run()
    })
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'USD' })

    await run('upsert-account', { accountId: 'acct-mxn', name: 'Pesos renamed' })

    expect(readRows(dbPath, "SELECT name, currency FROM accounts WHERE id = 'acct-mxn'")).toEqual([
      { name: 'Pesos renamed', currency: 'MXN' },
    ])
  })

  it.each([
    { saved: 9, target: 40, ratio: 23 },
    { saved: 29, target: 200, ratio: 15 },
    { saved: 199, target: 200, ratio: 100 },
    { saved: 250, target: 200, ratio: 125 },
  ])(
    'reports the fully rounded funding ratio for $saved of $target centavos',
    async ({ saved, target, ratio }) => {
      const { tempHome } = createLedger((db) => {
        db.prepare(
          "INSERT INTO goals (id, name, target_amount, current_amount, currency) VALUES ('g', 'Trip', ?, ?, 'USD')"
        ).run(target, saved)
      })
      const run = await loadTools(tempHome)
      const status = await run('get-goal-status')
      const context = await run('automation-context')
      expect.soft(status).toMatchObject({
        summary: { overallProgress: ratio },
        totalsByCurrency: [{ currency: 'USD', overallProgress: ratio }],
      })
      expect(context).toMatchObject({
        support: { goals: { summary: { overallProgressPercent: ratio } } },
      })
    }
  )

  it('totals goals per currency with null combined totals in goal status and automation context', async () => {
    const { tempHome } = createLedger((db) => {
      const insert = db.prepare(
        'INSERT INTO goals (id, name, target_amount, current_amount, currency) VALUES (?, ?, ?, ?, ?)'
      )
      insert.run('goal-usd', 'Trip', 100_000, 25_000, 'USD')
      insert.run('goal-mxn', 'Laptop', 2_000_000, 500_000, 'MXN')
    })
    const run = await loadTools(tempHome)

    const status = await run('get-goal-status')
    const context = (await run('automation-context')) as {
      support: { goals: { summary: Record<string, unknown> } }
    }

    expect(status).toMatchObject({
      currency: null,
      summary: { totalTarget: null, totalSaved: null, overallProgress: null },
      totalsByCurrency: [
        { currency: 'MXN', totalTarget: 20_000, totalSaved: 5_000, overallProgress: 25 },
        { currency: 'USD', totalTarget: 1_000, totalSaved: 250, overallProgress: 25 },
      ],
    })
    expect(context.support.goals.summary).toEqual({
      totalGoals: 2,
      completedGoals: 0,
      currency: null,
      totalTarget: null,
      totalTargetCentavos: null,
      totalSaved: null,
      totalSavedCentavos: null,
      overallProgressPercent: null,
      totalsByCurrency: [
        {
          currency: 'MXN',
          totalTarget: 20_000,
          totalTargetCentavos: 2_000_000,
          totalSaved: 5_000,
          totalSavedCentavos: 500_000,
          overallProgressPercent: 25,
        },
        {
          currency: 'USD',
          totalTarget: 1_000,
          totalTargetCentavos: 100_000,
          totalSaved: 250,
          totalSavedCentavos: 25_000,
          overallProgressPercent: 25,
        },
      ],
    })
  })

  it('reports an unsupported account currency under its own code instead of crashing the overview', async () => {
    const { tempHome } = createLedger((db) => {
      db.prepare(
        `INSERT INTO accounts (id, name, type, currency, balance) VALUES ('acct-usd', 'Dollars', 'checking', 'USD', 10000), ('acct-xyz', 'Points', 'other', 'XYZ', 500)`
      ).run()
    })
    const run = await loadTools(tempHome)
    await run('set-main-currency', { currency: 'USD' })

    const result = await run('get-balance-overview')

    expect(result.totalsByCurrency).toEqual(
      expect.arrayContaining([expect.objectContaining({ currency: 'XYZ' })])
    )
    expect(result.mainConversion).toMatchObject({
      balances: {
        complete: false,
        reason: 'unsupported_currency',
        totalCentavos: null,
        unsupportedCurrencyIds: ['acct-xyz'],
      },
    })
  })
})
