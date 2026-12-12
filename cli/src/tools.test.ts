// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import dayjs from 'dayjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const {
  mockQuery,
  mockExecute,
  mockGenerateId,
  mockTransaction,
  mockNoteExists,
  mockWriteNote,
  mockBackupDatabase,
  mockRestoreDatabase,
} = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockExecute: vi.fn(),
  mockGenerateId: vi.fn(() => 'tx_test_123'),
  mockTransaction: vi.fn((fn: () => unknown) => fn()),
  mockNoteExists: vi.fn(),
  mockWriteNote: vi.fn(),
  mockBackupDatabase: vi.fn(),
  mockRestoreDatabase: vi.fn(),
}))

vi.mock('./database.js', () => ({
  query: mockQuery,
  execute: mockExecute,
  transaction: mockTransaction,
  close: vi.fn(),
  backupDatabase: mockBackupDatabase,
  restoreDatabase: mockRestoreDatabase,
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

vi.mock('./ulid.js', () => ({ generateId: mockGenerateId }))

vi.mock('./notebook.js', () => ({
  readNote: vi.fn(),
  writeNote: mockWriteNote,
  writeNoteIfAbsent: vi.fn(async (...args: unknown[]) => {
    mockWriteNote(...args)
    return true
  }),
  appendNote: vi.fn(),
  noteExists: mockNoteExists,
  listNotes: vi.fn(async () => []),
  deleteNote: vi.fn(),
}))

const { tools } = await import('./tools.js')

import { getBalanceImpact } from './transaction-mutations.js'
import { transactionBalanceImpacts, transactionSnapshotFromAudit } from './transaction-audit.js'

describe('strict ledger adapter outputs', () => {
  beforeEach(() => {
    mockQuery.mockReset()
    mockQuery.mockImplementation((_sql: string, params: unknown[]) => [
      { id: params[0], currency: 'USD', account_mode: 'transactional' },
    ])
  })
  it.each([
    ['padded pending', { status: ' Pending ' }, []],
    ['Unicode pending', { status: '\u00a0PENDING\uFEFF' }, []],
    ['unknown status', { status: 'bogus' }, 'invalid_status'],
    ['unknown treatment', { ledger_treatment: 'normal ' }, 'Unsupported ledger treatment: normal '],
    ['staged', { ledger_treatment: 'staged_no_balance_impact' }, []],
    ['numeric archive', { is_archived: 1 }, []],
    ['boolean archive', { is_archived: true }, []],
    ['unknown archive', { is_archived: 2 }, 'Unsupported archive flag: 2'],
    ['same account', { type: 'transfer', transfer_to_account_id: 'a' }, 'same_account_transfer'],
    ['zero', { amount: 0 }, [['a', 0]]],
    ['negative', { amount: -1 }, 'amountCentavos must be a non-negative safe integer'],
    ['fractional', { amount: 0.5 }, 'amountCentavos must be a non-negative safe integer'],
    ['unknown type', { type: 'refund' }, 'Unsupported transaction type: refund'],
    ['empty account', { account_id: '' }, 'account.accountId must not be empty'],
    [
      'pending missing transfer',
      { type: 'transfer', status: 'pending' },
      'missing_transfer_destination',
    ],
  ])('%s follows the strict policy', (_name, patch, expected) => {
    const input = {
      id: 't',
      type: 'expense',
      amount: 1,
      currency: 'USD',
      account_id: 'a',
      transfer_to_account_id: null,
      status: 'posted',
      ...(patch as object),
    } as Parameters<typeof getBalanceImpact>[0]
    expect(getBalanceImpact(input)).toEqual(
      typeof expected === 'string'
        ? {
            success: false,
            message: `Invalid ledger transaction t: ${expected}. Use an audited financial correction to repair the transaction and account evidence before retrying; no historical balance inverse was inferred.`,
          }
        : {
            success: true,
            impacts: new Map(expected as [string, number][]),
          }
    )
  })

  it('keeps the exact missing destination failure', () => {
    expect(
      getBalanceImpact({
        id: 't',
        type: 'transfer',
        amount: 1,
        currency: 'USD',
        account_id: 'a',
        transfer_to_account_id: null,
        status: 'posted',
      })
    ).toEqual({
      success: false,
      message:
        'Invalid ledger transaction t: missing_transfer_destination. Use an audited financial correction to repair the transaction and account evidence before retrying; no historical balance inverse was inferred.',
    })
  })

  it.each([
    ['padded pending', { status: ' Pending ' }, [['a', -1]]],
    ['staged snapshot calculation', { ledgerTreatment: 'staged_no_balance_impact' }, [['a', -1]]],
    ['numeric archive calculation', { isArchived: 1 }, [['a', -1]]],
    ['same account', { type: 'transfer', transferToAccountId: 'a' }, 'same_account_transfer'],
    ['missing destination', { type: 'transfer' }, 'missing_transfer_destination'],
    ['zero', { amountCentavos: 0 }, [['a', 0]]],
  ])('%s retains its decoded undo Map', (_name, patch, expected) => {
    const decoded = transactionSnapshotFromAudit({
      transaction: {
        id: 't',
        type: 'expense',
        amountCentavos: 1,
        currency: 'USD',
        accountId: 'a',
        status: 'posted',
        description: 'x',
        date: '2026-01-01',
        ...(patch as object),
      },
    })
    expect(decoded).not.toBeNull()
    if (typeof expected === 'string')
      expect(() => transactionBalanceImpacts(decoded!)).toThrow(expected)
    else
      expect(transactionBalanceImpacts(decoded!)).toEqual(new Map(expected as [string, number][]))
  })
})

const addTransaction = tools.find((tool) => tool.name === 'add-transaction')!
const updateTransaction = tools.find((tool) => tool.name === 'update-transaction')!
const deleteTransaction = tools.find((tool) => tool.name === 'delete-transaction')!
const queryTransactions = tools.find((tool) => tool.name === 'query-transactions')!
const tagTransaction = tools.find((tool) => tool.name === 'tag-transaction')!
const untagTransaction = tools.find((tool) => tool.name === 'untag-transaction')!
const listTags = tools.find((tool) => tool.name === 'list-tags')!
const createPlaceholderTransaction = tools.find(
  (tool) => tool.name === 'create-placeholder-transaction'
)!
const listPlaceholderTransactions = tools.find(
  (tool) => tool.name === 'list-placeholder-transactions'
)!
const resolvePlaceholderTransaction = tools.find(
  (tool) => tool.name === 'resolve-placeholder-transaction'
)!
const splitPlaceholderTransaction = tools.find(
  (tool) => tool.name === 'split-placeholder-transaction'
)!
const createAccount = tools.find((tool) => tool.name === 'create-account')!
const upsertAccount = tools.find((tool) => tool.name === 'upsert-account')!
const updateAccount = tools.find((tool) => tool.name === 'update-account')!
const setAccountAlias = tools.find((tool) => tool.name === 'set-account-alias')!
const deleteAccount = tools.find((tool) => tool.name === 'delete-account')!
const getSpendingSummary = tools.find((tool) => tool.name === 'get-spending-summary')!
const writeNotebook = tools.find((tool) => tool.name === 'write-notebook')!
const listNotebook = tools.find((tool) => tool.name === 'list-notebook')!
const manageRecurringTransaction = tools.find(
  (tool) => tool.name === 'manage-recurring-transaction'
)!
const materializeRecurring = tools.find((tool) => tool.name === 'materialize-recurring')!
const getRecurringExpectedVsPaid = tools.find(
  (tool) => tool.name === 'get-recurring-expected-vs-paid'
)!
const manageCategoryRules = tools.find((tool) => tool.name === 'manage-category-rules')!
const suggestCategory = tools.find((tool) => tool.name === 'suggest-category')!
const reviewSuggestions = tools.find((tool) => tool.name === 'review-suggestions')!
const approveSuggestion = tools.find((tool) => tool.name === 'approve-suggestion')!
const rejectSuggestion = tools.find((tool) => tool.name === 'reject-suggestion')!
const getSpendingAnomalies = tools.find((tool) => tool.name === 'get-spending-anomalies')!
const listSubscriptions = tools.find((tool) => tool.name === 'list-subscriptions')!
const getUpcomingBills = tools.find((tool) => tool.name === 'get-upcoming-bills')!
const createSubscription = tools.find((tool) => tool.name === 'create-subscription')!
const createSubscriptionFromTransaction = tools.find(
  (tool) => tool.name === 'create-subscription-from-transaction'
)!
const updateSubscription = tools.find((tool) => tool.name === 'update-subscription')!
const deleteSubscription = tools.find((tool) => tool.name === 'delete-subscription')!
const getSubscriptionSpending = tools.find((tool) => tool.name === 'get-subscription-spending')!
const getBalanceOverview = tools.find((tool) => tool.name === 'get-balance-overview')!
const analyzeSpendingTrends = tools.find((tool) => tool.name === 'analyze-spending-trends')!
const getForecastedCashFlow = tools.find((tool) => tool.name === 'get-forecasted-cash-flow')!
const getFinancialHealthScore = tools.find((tool) => tool.name === 'get-financial-health-score')!
const getSpendingRecap = tools.find((tool) => tool.name === 'get-spending-recap')!
const getEducationTip = tools.find((tool) => tool.name === 'get-education-tip')!
const generatePortfolioReview = tools.find((tool) => tool.name === 'generate-portfolio-review')!
const manageInvestment = tools.find((tool) => tool.name === 'manage-investment')!
const listInvestments = tools.find((tool) => tool.name === 'list-investments')!
const convertCurrency = tools.find((tool) => tool.name === 'convert-currency')!
const createBudget = tools.find((tool) => tool.name === 'create-budget')!
const upsertBudget = tools.find((tool) => tool.name === 'upsert-budget')!
const deleteBudget = tools.find((tool) => tool.name === 'delete-budget')!
const backupDatabaseTool = tools.find((tool) => tool.name === 'backup-database')!
const restoreDatabaseTool = tools.find((tool) => tool.name === 'restore-database')!
const financeProfile = tools.find((tool) => tool.name === 'finance-profile')!
const importTransactions = tools.find((tool) => tool.name === 'import-transactions')!
const exportData = tools.find((tool) => tool.name === 'export-data')!
const setupStatus = tools.find((tool) => tool.name === 'setup-status')!
const undo = tools.find((tool) => tool.name === 'undo')!
const financeSanityCheck = tools.find((tool) => tool.name === 'finance-sanity-check')!
const auditList = tools.find((tool) => tool.name === 'audit-list')!
const auditShow = tools.find((tool) => tool.name === 'audit-show')!
const automationContext = tools.find((tool) => tool.name === 'automation-context')!
const getCreditCardStatus = tools.find((tool) => tool.name === 'get-credit-card-status')!
const recordCardPayment = tools.find((tool) => tool.name === 'record-card-payment')!
const creditCardCycleExplain = tools.find((tool) => tool.name === 'credit-card-cycle-explain')!
const createCreditCardStatement = tools.find(
  (tool) => tool.name === 'create-credit-card-statement'
)!
const updateCreditCardStatement = tools.find(
  (tool) => tool.name === 'update-credit-card-statement'
)!
const listCreditCardStatements = tools.find((tool) => tool.name === 'list-credit-card-statements')!
const deleteCreditCardStatement = tools.find(
  (tool) => tool.name === 'delete-credit-card-statement'
)!
const createBucket = tools.find((tool) => tool.name === 'create-bucket')!
const listBuckets = tools.find((tool) => tool.name === 'list-buckets')!
const allocateIncome = tools.find((tool) => tool.name === 'allocate-income')!
const lastSixMonthLabels = Array.from({ length: 6 }, (_, index) =>
  dayjs()
    .subtract(5 - index, 'month')
    .format('YYYY-MM')
)

const scopedFixtures: Database.Database[] = []
afterEach(() => {
  for (const db of scopedFixtures.splice(0)) db.close()
})

function scopedSummaryFixture() {
  const db = new Database(':memory:')
  scopedFixtures.push(db)
  db.pragma('foreign_keys = ON')
  runHostedTestMigrations(db)
  db.exec(`INSERT INTO settings (key,value,updated_at) VALUES ('main_currency','USD','2026-01-01');
    INSERT INTO accounts (id,name,type,currency,account_mode) VALUES ('bank','Bank','checking','USD','transactional');
    DELETE FROM categories;
    INSERT INTO categories (id,name,type) VALUES ('food','Food','expense'),('travel','Travel','expense'),('cat-uncat','Uncategorized','expense');`)
  mockQuery.mockImplementation((sql: string, params: unknown[] = []) =>
    db.prepare(sql.replace(/\$\d+/g, '?')).all(...params)
  )
  mockExecute.mockImplementation((sql: string, params: unknown[] = []) => ({
    rowsAffected: db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }))
  mockTransaction.mockImplementation((fn: () => unknown) => db.transaction(fn).immediate())
  return db
}
function scopedFixtureTransaction(
  db: Database.Database,
  id: string,
  amount: number,
  currency = 'USD',
  categoryId: string | null = 'food',
  type = 'expense'
) {
  db.prepare(
    `INSERT INTO transactions (id,account_id,type,amount,currency,description,date,category_id)
    VALUES (?, 'bank', ?, ?, ?, ?, ?, ?)`
  ).run(id, type, amount, currency, id, dayjs().format('YYYY-MM-DD'), categoryId)
}

describe('CLI tool validation regressions', () => {
  beforeEach(() => {
    mockQuery.mockReset()
    mockExecute.mockReset()
    mockGenerateId.mockReset()
    mockGenerateId.mockReturnValue('tx_test_123')
    mockTransaction.mockClear()
    mockNoteExists.mockReset()
    mockWriteNote.mockReset()
    mockBackupDatabase.mockReset()
    mockRestoreDatabase.mockReset()
    mockTransaction.mockImplementation((fn: () => unknown) => fn())
    mockQuery.mockImplementation((sql: string, params: unknown[] = []) =>
      sql.startsWith('SELECT id, currency, account_mode FROM accounts')
        ? [
            {
              id: params[0],
              currency: params[0] === 'acct-2' ? 'EUR' : 'USD',
              account_mode: 'transactional',
            },
          ]
        : []
    )
    mockExecute.mockReturnValue({ rowsAffected: 1, lastInsertId: 1 })
  })

  const appDataState = { database_id: 'test-db', data_revision: 1 }
  const checkingAccountRow = {
    id: 'acct-1',
    name: 'Checking',
    type: 'checking',
    currency: 'USD',
    balance: 0,
    is_archived: 0,
    credit_limit: null,
    statement_closing_day: null,
    payment_due_day: null,
    account_mode: 'transactional',
    valuation_mode: 'cash_plus_holdings',
  }
  function mockQueryDefault(handler: (sql: string, params?: unknown[]) => unknown[] | undefined) {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      const handled = handler(sql, params)
      if (handled !== undefined) return handled
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: params?.[0], currency: 'USD', account_mode: 'transactional' }]
      return []
    })
  }

  it('rejects impossible calendar dates', () => {
    const result = addTransaction.schema.safeParse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
      date: '2024-02-30',
    })

    expect(result.success).toBe(false)
    if (result.success) {
      throw new Error('Expected schema validation to fail for an impossible date')
    }
    expect(result.error.issues[0]?.message).toBe('Date must be a real calendar date')
  })

  it('rejects notebook traversal paths at the schema boundary', () => {
    const result = writeNotebook.schema.safeParse({
      path: '../outside.md',
      content: '# nope',
    })

    expect(result.success).toBe(false)
    if (result.success) {
      throw new Error('Expected notebook path validation to fail for traversal input')
    }
    expect(result.error.issues[0]?.message).toBe('Path must stay within the notebook')
  })

  it('allows root notebook listing but rejects absolute directory inputs', () => {
    expect(listNotebook.schema.safeParse({}).success).toBe(true)

    const result = listNotebook.schema.safeParse({ directory: '/etc' })

    expect(result.success).toBe(false)
    if (result.success) {
      throw new Error('Expected notebook path validation to fail for absolute input')
    }
    expect(result.error.issues[0]?.message).toBe('Path must stay within the notebook')
  })

  it('uses the explicit accountId for add-transaction', async () => {
    mockQuery.mockReturnValueOnce([{ id: 'acct-2', currency: 'EUR', is_archived: 0 }])

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
      accountId: 'acct-2',
    })

    const result = await addTransaction.execute(input)

    expect(mockQuery).toHaveBeenCalledTimes(5)
    expect(mockQuery).toHaveBeenNthCalledWith(
      1,
      'SELECT id, currency, is_archived, account_mode FROM accounts WHERE id = $1 LIMIT 1',
      ['acct-2']
    )
    expect(mockQuery).toHaveBeenNthCalledWith(
      5,
      'SELECT id, balance FROM accounts WHERE id IN ($1)',
      ['acct-2']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO transactions'),
      [
        'tx_test_123',
        'acct-2',
        null,
        null,
        'expense',
        1000,
        'EUR',
        'Coffee',
        null,
        'posted',
        null,
        null,
        null,
        'normal',
        'normal',
        null,
        expect.any(String),
      ]
    )
    expect(result.transaction.accountId).toBe('acct-2')
  })

  it('validates recurringRuleId during add-transaction dry-runs', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([])

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
      accountId: 'acct-1',
      recurringRuleId: 'missing-rule',
      dryRun: true,
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message: 'Recurring rule missing-rule not found.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('previews add-transaction balance impact and audit on dry-runs', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM accounts WHERE id = $1 LIMIT 1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      if (sql.includes('SELECT id, name FROM accounts') && !sql.includes('is_archived = 1')) {
        return [{ id: 'acct-1', name: 'Checking' }]
      }
      return []
    })

    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 12,
        type: 'expense',
        description: 'Lunch',
        accountId: 'acct-1',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      balanceImpact: {
        affectsBalances: true,
        accounts: [
          {
            accountId: 'acct-1',
            accountName: 'Checking',
            previousBalance: 50,
            newBalance: 38,
            delta: -12,
            previousBalanceCentavos: 5000,
            newBalanceCentavos: 3800,
            deltaCentavos: -1200,
          },
        ],
      },
      wouldCreate: {
        accountId: 'acct-1',
        amount: 12,
        type: 'expense',
        description: 'Lunch',
        balanceDeltas: [
          {
            accountId: 'acct-1',
            deltaCentavos: -1200,
            previousBalanceCentavos: 5000,
            newBalanceCentavos: 3800,
          },
        ],
        auditPreview: { entity: 'transaction', action: 'create' },
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('previews placeholder transaction creation with balance and audit impact', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM accounts WHERE id = $1 LIMIT 1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      if (sql.includes('SELECT id, name FROM accounts') && !sql.includes('is_archived = 1')) {
        return [{ id: 'acct-1', name: 'Checking' }]
      }
      return []
    })

    const result = await createPlaceholderTransaction.execute(
      createPlaceholderTransaction.schema.parse({
        amount: 23.45,
        description: 'Unknown card charge',
        accountId: 'acct-1',
        placeholderReason: 'Pending merchant name',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      wouldCreate: {
        id: 'tx_test_123',
        isPlaceholder: true,
        placeholderStatus: 'unresolved',
        placeholderReason: 'Pending merchant name',
      },
      balanceImpact: {
        affectsBalances: true,
        accounts: [
          {
            accountId: 'acct-1',
            accountName: 'Checking',
            previousBalance: 50,
            newBalance: 26.55,
            delta: -23.45,
            deltaCentavos: -2345,
          },
        ],
      },
      auditPreview: { entity: 'transaction', entityId: 'tx_test_123', action: 'create' },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('creates placeholder transactions with dryRun false on actual writes', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM accounts WHERE id = $1 LIMIT 1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      return []
    })

    const result = await createPlaceholderTransaction.execute(
      createPlaceholderTransaction.schema.parse({
        amount: 23.45,
        description: 'Unknown card charge',
        accountId: 'acct-1',
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      transaction: { id: 'tx_test_123', isPlaceholder: true },
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO transactions'),
      expect.any(Array)
    )
  })

  it('lists placeholder transactions with status metadata', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'ph-1',
        description: 'Unknown card charge',
        amount: 2345,
        currency: 'USD',
        type: 'expense',
        date: '2026-05-10',
        notes: null,
        status: 'posted',
        source: 'mcp',
        note: null,
        recurring_rule_id: null,
        transfer_to_account_id: null,
        is_placeholder: 1,
        placeholder_status: 'unresolved',
        resolved_at: null,
        resolved_by_transaction_id: null,
        placeholder_reason: 'Pending merchant name',
        placeholder_parent_transaction_id: null,
        category_name: 'Uncategorized',
        account_name: 'Checking',
        transfer_to_account_name: null,
      },
    ])

    const result = await listPlaceholderTransactions.execute(
      listPlaceholderTransactions.schema.parse({ status: 'unresolved' })
    )

    expect(result).toMatchObject({
      count: 1,
      placeholders: [
        {
          id: 'ph-1',
          amount: 23.45,
          amountCentavos: 2345,
          placeholderStatus: 'unresolved',
          placeholderReason: 'Pending merchant name',
        },
      ],
    })
  })

  it('resolves placeholders by mutating the original transaction without double counting', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('SELECT * FROM transactions WHERE id = $1 LIMIT 1')) {
        return [
          {
            id: 'ph-1',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            type: 'expense',
            amount: 2000,
            currency: 'USD',
            description: 'Unknown charge',
            notes: null,
            status: 'posted',
            source: 'mcp',
            note: null,
            recurring_rule_id: null,
            is_placeholder: 1,
            placeholder_status: 'unresolved',
            resolved_at: null,
            resolved_by_transaction_id: null,
            placeholder_reason: 'Pending merchant',
            placeholder_parent_transaction_id: null,
            date: '2026-05-10',
          },
        ]
      }
      if (sql.includes('SELECT id, name FROM categories')) {
        return [{ id: 'cat-food', name: 'Food' }]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      if (sql.includes('SELECT id, name FROM accounts') && !sql.includes('is_archived = 1')) {
        return [{ id: 'acct-1', name: 'Checking' }]
      }
      return []
    })

    const result = await resolvePlaceholderTransaction.execute(
      resolvePlaceholderTransaction.schema.parse({
        transactionId: 'ph-1',
        amount: 21,
        description: 'Cafe receipt',
        category: 'Food',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      wouldResolve: {
        before: { id: 'ph-1', isPlaceholder: true, placeholderStatus: 'unresolved' },
        after: {
          id: 'ph-1',
          amount: 21,
          categoryId: 'cat-food',
          description: 'Cafe receipt',
          isPlaceholder: true,
          placeholderStatus: 'resolved',
          resolvedByTransactionId: 'ph-1',
        },
      },
      balanceImpact: {
        accounts: [{ accountId: 'acct-1', accountName: 'Checking', deltaCentavos: -100 }],
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('resolves placeholders with dryRun false on actual writes', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('SELECT * FROM transactions WHERE id = $1 LIMIT 1')) {
        return [
          {
            id: 'ph-1',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            type: 'expense',
            amount: 2000,
            currency: 'USD',
            description: 'Unknown charge',
            notes: null,
            status: 'posted',
            source: null,
            note: null,
            recurring_rule_id: null,
            is_placeholder: 1,
            placeholder_status: 'unresolved',
            resolved_at: null,
            resolved_by_transaction_id: null,
            placeholder_reason: null,
            placeholder_parent_transaction_id: null,
            date: '2026-05-10',
          },
        ]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      return []
    })

    const result = await resolvePlaceholderTransaction.execute(
      resolvePlaceholderTransaction.schema.parse({
        transactionId: 'ph-1',
        description: 'Cafe receipt',
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      transaction: { id: 'ph-1', placeholderStatus: 'resolved' },
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE transactions'),
      expect.any(Array)
    )
  })

  it('requires placeholder split amounts to match exactly', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'ph-1',
        account_id: 'acct-1',
        category_id: null,
        transfer_to_account_id: null,
        type: 'expense',
        amount: 2000,
        currency: 'USD',
        description: 'Unknown charge',
        notes: null,
        status: 'posted',
        source: null,
        note: null,
        recurring_rule_id: null,
        is_placeholder: 1,
        placeholder_status: 'unresolved',
        resolved_at: null,
        resolved_by_transaction_id: null,
        placeholder_reason: null,
        placeholder_parent_transaction_id: null,
        date: '2026-05-10',
      },
    ])

    const result = await splitPlaceholderTransaction.execute(
      splitPlaceholderTransaction.schema.parse({
        transactionId: 'ph-1',
        splits: [{ amount: 5 }, { amount: 6 }],
        dryRun: true,
      })
    )

    expect(result).toEqual({
      success: false,
      reason: 'split_amount_mismatch',
      message: 'Split amounts must equal the original placeholder amount exactly (20.00).',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('splits placeholders with dryRun false on actual writes', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('SELECT * FROM transactions WHERE id = $1 LIMIT 1')) {
        return [
          {
            id: 'ph-1',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            type: 'expense',
            amount: 2000,
            currency: 'USD',
            description: 'Unknown charge',
            notes: null,
            status: 'posted',
            source: null,
            note: null,
            recurring_rule_id: null,
            is_placeholder: 1,
            placeholder_status: 'unresolved',
            resolved_at: null,
            resolved_by_transaction_id: null,
            placeholder_reason: null,
            placeholder_parent_transaction_id: null,
            date: '2026-05-10',
          },
        ]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      return []
    })

    const result = await splitPlaceholderTransaction.execute(
      splitPlaceholderTransaction.schema.parse({
        transactionId: 'ph-1',
        splits: [{ amount: 8 }, { amount: 12 }],
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      placeholder: { id: 'ph-1', placeholderStatus: 'split' },
      transactions: [{ amount: 8 }, { amount: 12 }],
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE transactions'),
      expect.any(Array)
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO transactions'),
      expect.any(Array)
    )
  })

  it('rejects recurringRuleId links for a different account', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([
        { id: 'rule-1', account_id: 'acct-2', type: 'expense', currency: 'USD' },
      ])

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
      accountId: 'acct-1',
      recurringRuleId: 'rule-1',
      dryRun: true,
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message: 'Recurring rule rule-1 belongs to account acct-2, not acct-1.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it.each([1, 2, null, undefined])(
    'rejects explicit account is_archived flag %s for new writes',
    async (isArchived) => {
      mockQuery.mockReturnValueOnce([
        { id: 'acct-archived', currency: 'USD', is_archived: isArchived },
      ])

      const input = addTransaction.schema.parse({
        amount: 10,
        type: 'expense',
        description: 'Coffee',
        accountId: 'acct-archived',
      })

      const result = await addTransaction.execute(input)

      expect(result).toEqual({
        success: false,
        message: 'Account acct-archived is archived. Unarchive it before using it for new writes.',
      })
      expect(mockExecute).not.toHaveBeenCalled()
    }
  )

  it('blocks direct add-transaction duplicates unless allowDuplicate is explicit', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM transactions') && params?.length === 7) {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            date: params[1],
            amount: 450,
            type: 'expense',
            status: 'posted',
            description: 'coffee',
          },
        ]
      }
      return []
    })

    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 4.5,
        type: 'expense',
        description: 'Coffee',
        accountId: 'acct-1',
        date: '2026-05-01',
      })
    )

    expect(result).toMatchObject({
      success: false,
      reason: 'duplicate_transaction',
      duplicate: { kind: 'exact_duplicate', existingTransactionId: 'tx-existing' },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('returns duplicate warnings during add-transaction dry-runs', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM transactions') && params?.length === 7) {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            transfer_to_account_id: null,
            date: params[1],
            amount: 450,
            type: 'expense',
            status: 'posted',
            description: 'coffee',
          },
        ]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      if (sql.includes('SELECT id, name FROM accounts') && !sql.includes('is_archived = 1')) {
        return [{ id: 'acct-1', name: 'Checking' }]
      }
      return []
    })

    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 4.5,
        type: 'expense',
        description: 'Coffee',
        accountId: 'acct-1',
        date: '2026-05-01',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      duplicateWarnings: [
        {
          type: 'exact_duplicate',
          reason: 'duplicate_transaction',
          existingTransactionId: 'tx-existing',
          amount: 4.5,
          amountCentavos: 450,
        },
      ],
      duplicatePolicy: { allowDuplicate: false, applyBlocked: true, reason: 'exact_duplicate' },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('treats pending add-transaction dry-runs as non-balance-impacting', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM transactions')) return []
      return []
    })

    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 4.5,
        type: 'expense',
        description: 'Pending coffee',
        accountId: 'acct-1',
        date: '2026-05-01',
        status: 'pending',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      balanceImpact: {
        affectsBalances: false,
        deltas: [],
        accounts: [],
      },
      wouldCreate: {
        status: 'pending',
        balanceImpact: {
          affectsBalances: false,
          deltas: [],
          accounts: [],
        },
      },
    })
    expect(mockQuery).not.toHaveBeenCalledWith(
      expect.stringContaining('SELECT id, balance FROM accounts'),
      expect.anything()
    )
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('blocks potential add-transaction duplicates unless allowDuplicate is explicit', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM transactions') && params?.length === 7) return []
      if (sql.includes('FROM transactions') && params?.length === 9) {
        return [
          {
            id: 'tx-nearby',
            account_id: 'acct-1',
            transfer_to_account_id: null,
            date: '2026-05-03',
            amount: 450,
            type: 'expense',
            status: 'posted',
            description: 'Coffee',
          },
        ]
      }
      return []
    })

    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 4.5,
        type: 'expense',
        description: 'Coffee',
        accountId: 'acct-1',
        date: '2026-05-01',
      })
    )

    expect(result).toMatchObject({
      success: false,
      reason: 'potential_duplicate_transaction',
      duplicate: {
        kind: 'potential_duplicate',
        existingTransactionId: 'tx-nearby',
        daysApart: 2,
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('allows direct add-transaction duplicates explicitly and records the override', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM transactions') && params?.length === 7) {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            transfer_to_account_id: null,
            date: params[1],
            amount: 450,
            type: 'expense',
            status: 'posted',
            description: 'coffee',
          },
        ]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      return []
    })

    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 4.5,
        type: 'expense',
        description: 'Coffee',
        accountId: 'acct-1',
        date: '2026-05-01',
        source: 'opaque-workflow-source',
        note: 'operator accepted duplicate',
        allowDuplicate: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      transaction: {
        id: 'tx_test_123',
        source: 'opaque-workflow-source',
        note: 'operator accepted duplicate',
      },
      duplicateOverride: {
        allowed: true,
        reason: 'allow_duplicate',
        duplicate: { kind: 'exact_duplicate', existingTransactionId: 'tx-existing' },
      },
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE accounts SET balance'),
      [-450, 'acct-1']
    )
  })

  it('includes transfer destination account when checking direct add duplicates', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM accounts WHERE id = $1') && params?.[0] === 'acct-source') {
        return [{ id: 'acct-source', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM accounts WHERE id = $1') && params?.[0] === 'acct-dest') {
        return [{ id: 'acct-dest', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM transactions') && params?.[5] === 'acct-other') {
        return [
          {
            id: 'tx-other-dest',
            account_id: 'acct-source',
            transfer_to_account_id: 'acct-other',
            date: params[1],
            amount: 2500,
            type: 'transfer',
            status: 'posted',
            description: 'Move cash',
          },
        ]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [
          { id: 'acct-source', balance: 10000 },
          { id: 'acct-dest', balance: 5000 },
        ]
      }
      return []
    })

    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 25,
        type: 'transfer',
        description: 'Move cash',
        accountId: 'acct-source',
        transferToAccountId: 'acct-dest',
        date: '2026-05-01',
      })
    )

    expect(result).toMatchObject({
      success: true,
      transaction: { transferToAccountId: 'acct-dest' },
    })
  })

  it('wraps add-transaction writes in a transaction', async () => {
    mockQuery.mockImplementation((sql: string) =>
      sql.startsWith('SELECT id, currency, account_mode FROM accounts')
        ? [{ id: 'acct-1', currency: 'BRL' }]
        : []
    )
    mockQuery.mockReturnValueOnce([{ id: 'acct-1', name: 'Primary', currency: 'BRL' }])

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
    })

    const result = await addTransaction.execute(input)

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledTimes(3)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO transactions'),
      [
        'tx_test_123',
        'acct-1',
        null,
        null,
        'expense',
        1000,
        'BRL',
        'Coffee',
        null,
        'posted',
        null,
        null,
        null,
        'normal',
        'normal',
        null,
        expect.any(String),
      ]
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [-1000, 'acct-1']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.any(Array)
    )
    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      transaction: {
        id: 'tx_test_123',
        accountId: 'acct-1',
        amount: 10,
        type: 'expense',
        description: 'Coffee',
      },
    })
  })

  it('requires accountId when multiple accounts exist for add-transaction', async () => {
    mockQuery.mockReturnValueOnce([
      { id: 'acct-1', name: 'Checking' },
      { id: 'acct-2', name: 'Savings' },
    ])

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Multiple accounts found. Provide accountId explicitly so Shikin does not guess the wrong account.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects unknown categories instead of silently using Uncategorized', async () => {
    mockQueryDefault(() => [])

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
      category: 'Missing category',
      accountId: 'acct-1',
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Category "Missing category" not found. Use list-categories to pick an existing category name.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects ambiguous category matches instead of guessing', async () => {
    mockQueryDefault((sql) =>
      sql.includes('LIKE') && sql.includes('AND type = $2')
        ? [
            { id: 'cat-1', name: 'Food' },
            { id: 'cat-2', name: 'Food & Dining' },
          ]
        : []
    )

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
      category: 'Food',
      accountId: 'acct-1',
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Category "Food" matches multiple categories (Food, Food & Dining). Use a more specific existing category name.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('creates transfer transactions and updates both account balances', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-checking', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([{ id: 'acct-savings', currency: 'USD', is_archived: 0 }])

    const input = addTransaction.schema.parse({
      amount: 25,
      type: 'transfer',
      description: 'Move cash',
      accountId: 'acct-checking',
      transferToAccountId: 'acct-savings',
    })

    const result = await addTransaction.execute(input)

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO transactions'),
      [
        'tx_test_123',
        'acct-checking',
        null,
        'acct-savings',
        'transfer',
        2500,
        'USD',
        'Move cash',
        null,
        'posted',
        null,
        null,
        null,
        'normal',
        'normal',
        null,
        expect.any(String),
      ]
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [-2500, 'acct-checking']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [2500, 'acct-savings']
    )
    expect(result).toMatchObject({
      success: true,
      transaction: {
        accountId: 'acct-checking',
        transferToAccountId: 'acct-savings',
        type: 'transfer',
      },
    })
  })

  it('requires a destination account for transfer creation', async () => {
    mockQuery.mockReturnValueOnce([{ id: 'acct-checking', currency: 'USD', is_archived: 0 }])

    const input = addTransaction.schema.parse({
      amount: 25,
      type: 'transfer',
      description: 'Move cash',
      accountId: 'acct-checking',
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message: 'transferToAccountId is required for transfer transactions.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects cross-currency transfer creation', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-usd', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([{ id: 'acct-eur', currency: 'EUR', is_archived: 0 }])

    const input = addTransaction.schema.parse({
      amount: 25,
      type: 'transfer',
      description: 'Move cash',
      accountId: 'acct-usd',
      transferToAccountId: 'acct-eur',
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Cannot transfer from USD to EUR. Cross-currency transfers are not supported because no FX conversion is applied.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it.each([
    [' usd ', 'transactional', null],
    [
      'EUR',
      'snapshot_only',
      'Cannot transfer from USD to EUR. Cross-currency transfers are not supported because no FX conversion is applied.',
    ],
  ])('normalizes currency comparison for %s/%s', async (currency, accountMode, message) => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-usd', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([
        { id: 'acct-other', currency, account_mode: accountMode, is_archived: 0 },
      ])
    const result = await addTransaction.execute(
      addTransaction.schema.parse({
        amount: 25,
        type: 'transfer',
        description: 'Move cash',
        accountId: 'acct-usd',
        transferToAccountId: 'acct-other',
      })
    )
    if (message === null) {
      expect(result).toMatchObject({ success: true })
      expect(mockExecute).toHaveBeenCalledTimes(4)
    } else {
      expect(result).toEqual({ success: false, message })
      expect(mockExecute).not.toHaveBeenCalled()
    }
  })

  it('rejects archived transfer destination accounts', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-usd', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([{ id: 'acct-old', currency: 'USD', is_archived: 1 }])

    const input = addTransaction.schema.parse({
      amount: 25,
      type: 'transfer',
      description: 'Move cash',
      accountId: 'acct-usd',
      transferToAccountId: 'acct-old',
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Transfer destination account acct-old is archived. Unarchive it before using it for new writes.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('returns native per-currency evidence without inventing a missing FX rate', async () => {
    const db = scopedSummaryFixture()
    scopedFixtureTransaction(db, 'usd-food', 12000)
    scopedFixtureTransaction(db, 'usd-income', 50000, 'USD', 'food', 'income')
    scopedFixtureTransaction(db, 'eur-travel', 9000, 'EUR', 'travel')
    const result = await getSpendingSummary.execute(
      getSpendingSummary.schema.parse({ period: 'month' })
    )
    expect(result).toMatchObject({
      mixedCurrency: true,
      complete: false,
      totalExpenses: null,
      totalIncome: null,
      netSavings: null,
      totalsByCurrency: [
        { currency: 'EUR', totalExpenses: 90, totalIncome: 0, netSavings: -90 },
        { currency: 'USD', totalExpenses: 120, totalIncome: 500, netSavings: 380 },
      ],
      byCategory: expect.arrayContaining([
        expect.objectContaining({
          currency: 'USD',
          category: 'Food',
          amount: 120,
          percentage: 100,
        }),
        expect.objectContaining({
          currency: 'EUR',
          category: 'Travel',
          amount: 90,
          percentage: 100,
        }),
      ]),
    })
    expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'fx' })]))
  })

  it('rejects missing currency at the current schema write boundary', async () => {
    const db = scopedSummaryFixture()
    expect(() => scopedFixtureTransaction(db, 'bad', 1200, null as never, null)).toThrow()
    const result = await getSpendingSummary.execute(
      getSpendingSummary.schema.parse({ period: 'month' })
    )
    expect(result).toMatchObject({ complete: true, totalExpenses: 0, totalsByCurrency: [] })
  })

  it('returns zero top-level spending totals for an empty period', async () => {
    scopedSummaryFixture()
    const result = await getSpendingSummary.execute(
      getSpendingSummary.schema.parse({ period: 'month' })
    )
    expect(result).toMatchObject({
      mixedCurrency: false,
      totalExpenses: 0,
      totalIncome: 0,
      netSavings: 0,
      totalsByCurrency: [],
      byCategory: [],
    })
  })

  it('fails fast when a custom spending summary omits one boundary date', async () => {
    const result = await getSpendingSummary.execute({ period: 'custom', startDate: '2026-01-01' })
    expect(result).toEqual({
      success: false,
      message: 'Custom spending summaries require both startDate and endDate.',
    })
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('fails fast when a custom spending summary range is inverted', async () => {
    const result = await getSpendingSummary.execute({
      period: 'custom',
      startDate: '2026-02-01',
      endDate: '2026-01-01',
    })
    expect(result).toEqual({
      success: false,
      message: 'Custom spending summaries require startDate to be on or before endDate.',
    })
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('uses a Sunday-start seven-day calendar week and caps default actuals at asOf', async () => {
    scopedSummaryFixture()
    const result = await getSpendingSummary.execute(
      getSpendingSummary.schema.parse({ period: 'week', asOf: '2026-02-18', timeZone: 'UTC' })
    )
    expect(dayjs(result.window.periodEnd).diff(dayjs(result.window.periodStart), 'day')).toBe(6)
    expect(result.period.end).toBe('2026-02-18')
    expect(result.window.weekStartsOn).toBe(0)
  })

  it('keeps real Uncategorized categories distinct from uncategorized transactions', async () => {
    const db = scopedSummaryFixture()
    scopedFixtureTransaction(db, 'no-cat', 1200, 'USD', null)
    scopedFixtureTransaction(db, 'real-cat', 800, 'USD', 'cat-uncat')
    const result = await getSpendingSummary.execute(
      getSpendingSummary.schema.parse({ period: 'month' })
    )
    expect(result.byCategory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'Uncategorized',
          categoryKey: '__uncategorized__',
          amount: 12,
        }),
        expect.objectContaining({
          category: 'Uncategorized (category)',
          categoryKey: 'cat-uncat',
          amount: 8,
        }),
      ])
    )
  })

  it('returns a per-currency balance overview for mixed-currency ledgers', async () => {
    mockQuery
      .mockReturnValueOnce([
        { id: 'acct-usd', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
        { id: 'acct-eur', name: 'Travel', type: 'cash', currency: 'EUR', balance: 50000 },
      ])
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([
        { currency: 'USD', total_income: 50000, total_expenses: 12000 },
        { currency: 'EUR', total_income: 0, total_expenses: 9000 },
      ])
      .mockReturnValueOnce([
        { currency: 'USD', total_income: 45000, total_expenses: 15000 },
        { currency: 'EUR', total_income: 0, total_expenses: 7000 },
      ])

    const result = await getBalanceOverview.execute({})

    expect(result).toMatchObject({
      mixedCurrency: true,
      totalBalance: null,
      totalsByCurrency: [
        { currency: 'EUR', totalBalance: 500 },
        { currency: 'USD', totalBalance: 1000 },
      ],
      monthlyChange: {
        current: null,
        previous: null,
        trend: null,
      },
      monthlyChangeByCurrency: [
        { currency: 'EUR', current: -90, previous: -70, trend: 'down' },
        { currency: 'USD', current: 380, previous: 300, trend: 'up' },
      ],
    })
    expect(result.message).toContain('no FX conversion was applied')
  })

  it('does not expose top-level monthlyChange when single balance and monthly-change currencies differ', async () => {
    mockQuery
      .mockReturnValueOnce([
        { id: 'acct-usd', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      ])
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([{ currency: 'EUR', total_income: 50000, total_expenses: 12000 }])
      .mockReturnValueOnce([])

    const result = await getBalanceOverview.execute({})

    expect(result).toMatchObject({
      mixedCurrency: true,
      totalBalance: 1000,
      monthlyChange: {
        current: null,
        previous: null,
        trend: null,
      },
      totalsByCurrency: [{ currency: 'USD', totalBalance: 1000 }],
    })
    expect(result.monthlyChangeByCurrency).toEqual(
      expect.arrayContaining([
        { currency: 'EUR', current: 380, previous: 0, trend: 'up' },
        { currency: 'USD', current: 0, previous: 0, trend: 'stable' },
      ])
    )
    expect(result.message).toContain('no FX conversion was applied')
  })

  it('fails balance overview when aggregate rows have missing currency', async () => {
    mockQuery
      .mockReturnValueOnce([
        { id: 'acct-1', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      ])
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([{ currency: null, total_income: 50000, total_expenses: 12000 }])
      .mockReturnValueOnce([])

    const result = await getBalanceOverview.execute({})

    expect(result).toEqual({
      success: false,
      reason: 'repair_needed_missing_currency',
      message:
        'Balance overview encountered rows with missing currency. Repair or recreate the affected data before using this summary.',
    })
  })

  it('returns 0/0/stable monthly change for a single-currency idle ledger', async () => {
    mockQuery.mockReturnValueOnce([
      { id: 'acct-usd', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
    ])
    mockQuery
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([])
      .mockReturnValueOnce([])

    const result = await getBalanceOverview.execute({})

    expect(result).toMatchObject({
      mixedCurrency: false,
      totalBalance: 1000,
      monthlyChange: {
        current: 0,
        previous: 0,
        trend: 'stable',
      },
      monthlyChangeByCurrency: [{ currency: 'USD', current: 0, previous: 0, trend: 'stable' }],
    })
  })

  it('includes idle currencies in monthlyChangeByCurrency with 0/0/stable defaults', async () => {
    mockQuery.mockReturnValueOnce([
      { id: 'acct-usd', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
      { id: 'acct-eur', name: 'Travel', type: 'cash', currency: 'EUR', balance: 50000 },
    ])
    mockQuery
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([{ currency: 'USD', total_income: 50000, total_expenses: 12000 }])
      .mockReturnValueOnce([{ currency: 'USD', total_income: 45000, total_expenses: 15000 }])

    const result = await getBalanceOverview.execute({})

    expect(result.monthlyChangeByCurrency).toEqual(
      expect.arrayContaining([
        { currency: 'EUR', current: 0, previous: 0, trend: 'stable' },
        { currency: 'USD', current: 380, previous: 300, trend: 'up' },
      ])
    )
  })

  it('ignores archived-account transaction currencies in balance overview monthly change', async () => {
    const currentMonthStart = dayjs().startOf('month').format('YYYY-MM-DD')

    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT * FROM accounts WHERE is_archived = 0 ORDER BY name')) {
        return [
          { id: 'acct-usd', name: 'Checking', type: 'checking', currency: 'USD', balance: 100000 },
        ]
      }
      if (sql.includes('JOIN accounts a ON a.id = t.account_id') && Array.isArray(params)) {
        if (params[0] === currentMonthStart) {
          return [{ currency: 'USD', total_income: 50000, total_expenses: 12000 }]
        }
        return []
      }

      return []
    })

    const result = await getBalanceOverview.execute({})

    const aggregateQueries = mockQuery.mock.calls
      .map(([sql]) => sql)
      .filter(
        (sql): sql is string =>
          typeof sql === 'string' && sql.includes('JOIN accounts a ON a.id = t.account_id')
      )
    expect(aggregateQueries).toHaveLength(2)
    expect(aggregateQueries[0]).toContain('t.currency')
    expect(aggregateQueries[0]).toContain('t.type')
    expect(aggregateQueries[0]).toContain('t.amount')
    expect(aggregateQueries[0]).toContain('t.date')

    expect(result).toMatchObject({
      mixedCurrency: false,
      totalBalance: 1000,
      monthlyChange: {
        current: 380,
        previous: 0,
        trend: 'up',
      },
      monthlyChangeByCurrency: [{ currency: 'USD', current: 380, previous: 0, trend: 'up' }],
    })
  })

  it('returns per-currency spending trends for mixed-currency ledgers', async () => {
    mockQuery.mockReturnValueOnce([]) // reporting integrity preflight
    mockQuery
      .mockReturnValueOnce([
        { month: '2026-03', currency: 'USD', category_name: 'Food', total: 10000 },
        { month: '2026-04', currency: 'USD', category_name: 'Food', total: 13000 },
        { month: '2026-03', currency: 'EUR', category_name: 'Travel', total: 5000 },
        { month: '2026-04', currency: 'EUR', category_name: 'Travel', total: 7000 },
      ])
      .mockReturnValueOnce([
        { month: '2026-03', currency: 'USD', total_expenses: 10000, total_income: 40000 },
        { month: '2026-04', currency: 'USD', total_expenses: 13000, total_income: 42000 },
        { month: '2026-03', currency: 'EUR', total_expenses: 5000, total_income: 0 },
        { month: '2026-04', currency: 'EUR', total_expenses: 7000, total_income: 0 },
      ])

    const result = await analyzeSpendingTrends.execute({ months: 2 })

    expect(result.mixedCurrency).toBe(true)
    expect(result.months).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ month: '2026-03', currency: 'EUR', totalExpenses: 50 }),
        expect.objectContaining({ month: '2026-03', currency: 'USD', totalExpenses: 100 }),
        expect.objectContaining({ month: '2026-04', currency: 'EUR', totalExpenses: 70 }),
        expect.objectContaining({ month: '2026-04', currency: 'USD', totalExpenses: 130 }),
      ])
    )
    expect(result.trends).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          currency: 'EUR',
          category: 'Travel',
          direction: 'up',
          changePercent: 40,
        }),
        expect.objectContaining({
          currency: 'USD',
          category: 'Food',
          direction: 'up',
          changePercent: 30,
        }),
      ])
    )
    expect(result.message).toContain('currency field on months and trends')
  })

  it('fails spending trends when aggregate rows have missing currency', async () => {
    mockQuery.mockReturnValueOnce([]) // reporting integrity preflight
    mockQuery
      .mockReturnValueOnce([
        {
          month: '2026-03',
          currency: null,
          category_id: null,
          category_name: 'Uncategorized',
          total: 10000,
        },
      ])
      .mockReturnValueOnce([])

    const result = await analyzeSpendingTrends.execute({ months: 2 })

    expect(result).toEqual({
      success: false,
      reason: 'repair_needed_missing_currency',
      message:
        'Spending trends encountered rows with missing currency. Repair or recreate the affected data before using this summary.',
    })
  })

  it('does not emit month-over-month trends when months are not consecutive', async () => {
    mockQuery.mockReturnValueOnce([]) // reporting integrity preflight
    mockQuery
      .mockReturnValueOnce([
        { month: '2026-02', currency: 'USD', category_name: 'Food', total: 10000 },
        { month: '2026-04', currency: 'USD', category_name: 'Food', total: 13000 },
      ])
      .mockReturnValueOnce([
        { month: '2026-02', currency: 'USD', total_expenses: 10000, total_income: 40000 },
        { month: '2026-04', currency: 'USD', total_expenses: 13000, total_income: 42000 },
      ])

    const result = await analyzeSpendingTrends.execute({ months: 3 })

    expect(result.mixedCurrency).toBe(false)
    expect(result.trends).toEqual([])
  })

  it('ignores a latest month that only contains transfers when selecting trend months', async () => {
    mockQuery.mockReturnValueOnce([]) // reporting integrity preflight
    mockQuery
      .mockReturnValueOnce([
        {
          month: '2026-03',
          currency: 'USD',
          category_id: 'cat-food',
          category_name: 'Food',
          total: 10000,
        },
        {
          month: '2026-04',
          currency: 'USD',
          category_id: 'cat-food',
          category_name: 'Food',
          total: 13000,
        },
      ])
      .mockReturnValueOnce([
        { month: '2026-03', currency: 'USD', total_expenses: 10000, total_income: 40000 },
        { month: '2026-04', currency: 'USD', total_expenses: 13000, total_income: 42000 },
      ])

    const result = await analyzeSpendingTrends.execute({ months: 3 })

    const aggregateQuery = mockQuery.mock.calls[2]?.[0]
    expect(aggregateQuery).toContain("type IN ('income', 'expense')")
    expect(result.months).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ month: '2026-03', currency: 'USD' }),
        expect.objectContaining({ month: '2026-04', currency: 'USD' }),
      ])
    )
    expect(result.months).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ month: '2026-05' })])
    )
    expect(result.trends).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          currency: 'USD',
          category: 'Food',
          direction: 'up',
          changePercent: 30,
        }),
      ])
    )
  })

  it('keeps real Uncategorized categories distinct from null-category rows in spending trends', async () => {
    mockQuery.mockReturnValueOnce([]) // reporting integrity preflight
    mockQuery
      .mockReturnValueOnce([
        {
          month: '2026-03',
          currency: 'USD',
          category_id: null,
          category_name: 'Uncategorized',
          total: 10000,
        },
        {
          month: '2026-04',
          currency: 'USD',
          category_id: 'cat-uncat',
          category_name: 'Uncategorized',
          total: 13000,
        },
      ])
      .mockReturnValueOnce([
        { month: '2026-03', currency: 'USD', total_expenses: 10000, total_income: 40000 },
        { month: '2026-04', currency: 'USD', total_expenses: 13000, total_income: 42000 },
      ])

    const result = await analyzeSpendingTrends.execute({ months: 2 })

    expect(result.trends).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'Uncategorized', changeType: 'disappeared' }),
        expect.objectContaining({ category: 'Uncategorized (category)', changeType: 'new' }),
      ])
    )
  })

  it('reports new and disappeared categories in spending trends', async () => {
    mockQuery.mockReturnValueOnce([]) // reporting integrity preflight
    mockQuery
      .mockReturnValueOnce([
        {
          month: '2026-03',
          currency: 'USD',
          category_id: 'cat-food',
          category_name: 'Food',
          total: 10000,
        },
        {
          month: '2026-04',
          currency: 'USD',
          category_id: 'cat-travel',
          category_name: 'Travel',
          total: 13000,
        },
      ])
      .mockReturnValueOnce([
        { month: '2026-03', currency: 'USD', total_expenses: 10000, total_income: 40000 },
        { month: '2026-04', currency: 'USD', total_expenses: 13000, total_income: 42000 },
      ])

    const result = await analyzeSpendingTrends.execute({ months: 2 })

    expect(result.trends).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          currency: 'USD',
          category: 'Travel',
          direction: 'up',
          changePercent: null,
          changeType: 'new',
        }),
        expect.objectContaining({
          currency: 'USD',
          category: 'Food',
          direction: 'down',
          changePercent: null,
          changeType: 'disappeared',
        }),
      ])
    )
    expect(result.message).toContain('Travel is new this month')
    expect(result.message).toContain('Food disappeared this month')
  })

  it('returns active subscriptions with monthly and yearly rollups', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'sub-1',
        name: 'Netflix',
        amount: 1599,
        currency: 'USD',
        billing_cycle: 'monthly',
        next_billing_date: '2026-05-01',
        is_active: 1,
        category_name: 'Subscriptions',
        account_name: 'Checking',
      },
    ])

    const result = await listSubscriptions.execute({ activeOnly: true })

    expect(result).toMatchObject({
      success: true,
      summary: {
        count: 1,
        activeCount: 1,
        inactiveCount: 0,
        monthlyTotal: 15.99,
        yearlyTotal: 191.88,
      },
      subscriptions: [
        expect.objectContaining({
          name: 'Netflix',
          amount: 15.99,
          monthlyAmount: 15.99,
          yearlyAmount: 191.88,
        }),
      ],
    })
  })

  it('totals subscription equivalents as the sum of the listed per-row amounts', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'sub-1',
        name: 'Quarterly A',
        amount: 1000,
        currency: 'USD',
        billing_cycle: 'quarterly',
        next_billing_date: '2026-05-01',
        is_active: 1,
        category_name: 'Subscriptions',
        account_name: 'Checking',
      },
      {
        id: 'sub-2',
        name: 'Quarterly B',
        amount: 1000,
        currency: 'USD',
        billing_cycle: 'quarterly',
        next_billing_date: '2026-05-01',
        is_active: 1,
        category_name: 'Subscriptions',
        account_name: 'Checking',
      },
      {
        id: 'sub-3',
        name: 'Quarterly C',
        amount: 1000,
        currency: 'USD',
        billing_cycle: 'quarterly',
        next_billing_date: '2026-05-01',
        is_active: 1,
        category_name: 'Subscriptions',
        account_name: 'Checking',
      },
    ])

    const result = await listSubscriptions.execute({ activeOnly: true })

    expect(result.subscriptions.map((row: { monthlyAmount: number }) => row.monthlyAmount)).toEqual(
      [3.33, 3.33, 3.33]
    )
    expect(result.summary).toMatchObject({
      monthlyTotal: 9.99,
      yearlyTotal: 120,
    })
  })

  it('keeps subscription spending rollups partitioned by currency', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'sub-usd',
        name: 'Netflix',
        amount: 1500,
        currency: 'USD',
        billing_cycle: 'monthly',
        next_billing_date: '2026-05-01',
        is_active: 1,
        category_name: 'Entertainment',
        account_name: 'Checking',
      },
      {
        id: 'sub-eur',
        name: 'Spotify',
        amount: 1200,
        currency: 'EUR',
        billing_cycle: 'monthly',
        next_billing_date: '2026-05-02',
        is_active: 1,
        category_name: 'Entertainment',
        account_name: 'Checking',
      },
    ])

    const result = await getSubscriptionSpending.execute({})

    expect(result).toMatchObject({
      success: true,
      categories: [
        expect.objectContaining({ currency: 'EUR', category: 'Entertainment', monthlyTotal: 12 }),
        expect.objectContaining({ currency: 'USD', category: 'Entertainment', monthlyTotal: 15 }),
      ],
      billingCycles: [
        expect.objectContaining({ currency: 'EUR', billingCycle: 'monthly', monthlyTotal: 12 }),
        expect.objectContaining({ currency: 'USD', billingCycle: 'monthly', monthlyTotal: 15 }),
      ],
      summary: {
        monthlyTotal: null,
        yearlyTotal: null,
        totalsByCurrency: [
          expect.objectContaining({ currency: 'EUR', monthlyTotal: 12 }),
          expect.objectContaining({ currency: 'USD', monthlyTotal: 15 }),
        ],
      },
    })
  })

  it('previews account upserts by alias without writing', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') {
        return [{ value: JSON.stringify({ main: 'acct-1' }) }]
      }
      if (sql.includes('FROM accounts WHERE id')) {
        return [{ ...checkingAccountRow, balance: 1000 }]
      }
      if (sql.includes('FROM transactions') || sql.includes('FROM account_reconciliations')) {
        return []
      }
      return []
    })

    const result = await upsertAccount.execute(
      upsertAccount.schema.parse({ alias: 'main', balance: 42, dryRun: true })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'updated',
      dryRun: true,
      matchedBy: 'alias',
      wouldUpdate: {
        after: expect.objectContaining({ id: 'acct-1', balance: 42 }),
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects account upserts that would reassign an existing alias', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM accounts WHERE id = $1 LIMIT 1') && params?.[0] === 'acct-1') {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            type: 'checking',
            currency: 'USD',
            balance: 0,
            is_archived: 0,
            credit_limit: null,
            statement_closing_day: null,
            payment_due_day: null,
          },
        ]
      }
      if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') {
        return [{ value: JSON.stringify({ main: 'acct-2' }) }]
      }
      return []
    })

    const result = await upsertAccount.execute(
      upsertAccount.schema.parse({ accountId: 'acct-1', alias: 'main', dryRun: true })
    )

    expect(result).toEqual({
      success: false,
      reason: 'alias_conflict',
      message:
        'Alias "main" already points to account acct-2. Remove or choose a different alias before reassigning it.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('performs every authoritative non-dry-run upsert read inside its transaction', async () => {
    let transactionStarted = false
    const authorityReads: string[] = []
    const accountRow = {
      id: 'acct-1',
      name: 'Checking',
      type: 'checking',
      currency: 'USD',
      balance: 0,
      is_archived: 0,
      credit_limit: null,
      statement_closing_day: null,
      payment_due_day: null,
      account_mode: 'transactional',
    }
    mockTransaction.mockImplementation((fn: () => unknown) => {
      transactionStarted = true
      return fn()
    })
    mockQuery.mockImplementation((sql: string) => {
      expect(transactionStarted).toBe(true)
      authorityReads.push(sql)
      if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) return [accountRow]
      if (sql.includes('FROM transactions') && sql.includes('COUNT(*)')) return [{ count: 1 }]
      if (sql.includes('COUNT(*) as count')) return [{ count: 0 }]
      if (sql.includes('SELECT balance FROM accounts')) return [{ balance: 0 }]
      return []
    })

    const result = await upsertAccount.execute(
      upsertAccount.schema.parse({ accountId: 'acct-1', currency: 'EUR' })
    )

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(authorityReads[0]).toContain('SELECT * FROM accounts WHERE id = $1 LIMIT 1')
    expect(result).toMatchObject({
      success: false,
      message: expect.stringContaining('1 linked monetary reference'),
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects aliases for archived accounts', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'acct-archived',
        name: 'Old Checking',
        type: 'checking',
        currency: 'USD',
        balance: 0,
        is_archived: 1,
        credit_limit: null,
        statement_closing_day: null,
        payment_due_day: null,
      },
    ])

    const result = await setAccountAlias.execute(
      setAccountAlias.schema.parse({
        accountId: 'acct-archived',
        alias: 'old-checking',
        dryRun: true,
      })
    )

    expect(result).toEqual({
      success: false,
      message:
        'Account "Old Checking" (acct-archived) is archived. Unarchive it before using it for new writes.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('removes aliases when deleting otherwise unreferenced accounts', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT * FROM accounts WHERE id = $1')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            type: 'checking',
            currency: 'USD',
            balance: 0,
            is_archived: 0,
            credit_limit: null,
            statement_closing_day: null,
            payment_due_day: null,
          },
        ]
      }
      if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') {
        return [{ value: JSON.stringify({ main: 'acct-1', savings: 'acct-2' }) }]
      }
      if (sql.includes('COUNT(*) as count')) return [{ count: 0 }]
      return []
    })

    const result = await deleteAccount.execute(
      deleteAccount.schema.parse({ accountId: 'acct-1', apply: true })
    )

    expect(result).toMatchObject({ success: true, action: 'deleted', aliasesRemoved: ['main'] })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO settings (key, value, updated_at)'),
      ['account_aliases', JSON.stringify({ savings: 'acct-2' })]
    )
    expect(mockExecute).toHaveBeenCalledWith('DELETE FROM accounts WHERE id = $1', ['acct-1'])
  })

  it('writes account audit rows for metadata-only updates', async () => {
    const accountRow = { ...checkingAccountRow, balance: 1000 }
    let afterWrite = false
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT * FROM accounts WHERE id')) {
        return afterWrite
          ? [{ ...accountRow, name: 'Everyday Checking', type: 'savings' }]
          : [accountRow]
      }
      return []
    })
    mockExecute.mockImplementation((sql: string) => {
      if (String(sql).includes('UPDATE accounts')) afterWrite = true
      return { rowsAffected: 1, lastInsertId: 1 }
    })

    const result = await updateAccount.execute(
      updateAccount.schema.parse({
        accountId: 'acct-1',
        name: 'Everyday Checking',
        type: 'savings',
      })
    )

    expect(result).toMatchObject({ success: true })
    expect(mockExecute).toHaveBeenCalledTimes(2)
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['account', 'acct-1', 'update'])
    )
    const auditParams = mockExecute.mock.calls[1]?.[1] as unknown[]
    const before = JSON.parse(String(auditParams[4]))
    const after = JSON.parse(String(auditParams[5]))
    expect(before.account).toMatchObject({ name: 'Checking', type: 'checking' })
    expect(after.account).toMatchObject({ name: 'Everyday Checking', type: 'savings' })
  })

  it('requires a name for a new category budget without writing', async () => {
    const db = scopedSummaryFixture()
    const before = db.prepare('SELECT * FROM budgets').all()
    await expect(
      upsertBudget.execute(
        upsertBudget.schema.parse({ categoryName: 'Food', amount: 500, dryRun: true })
      )
    ).rejects.toThrow('A budget name is required.')
    expect(db.prepare('SELECT * FROM budgets').all()).toEqual(before)
    expect(db.prepare("SELECT * FROM audit_log WHERE entity='budget'").all()).toEqual([])
  })

  it('previews named category budget upserts with the default monthly period', async () => {
    const db = scopedSummaryFixture()
    const before = db.prepare('SELECT * FROM budgets').all()
    expect(
      await upsertBudget.execute(
        upsertBudget.schema.parse({
          categoryName: 'Food',
          name: 'Food Budget',
          amount: 500,
          dryRun: true,
        })
      )
    ).toMatchObject({
      success: true,
      action: 'created',
      dryRun: true,
      wouldCreate: { name: 'Food Budget', amount: 500, period: 'monthly', categoryId: 'food' },
    })
    expect(db.prepare('SELECT * FROM budgets').all()).toEqual(before)
    expect(db.prepare("SELECT * FROM audit_log WHERE entity='budget'").all()).toEqual([])
  })

  it('matches category budgets without defaulting the lookup period', async () => {
    const db = scopedSummaryFixture()
    db.exec(
      "INSERT INTO budgets(id,name,amount,period,category_id,currency) VALUES ('budget-yearly','Annual Food',120000,'yearly','food','USD')"
    )
    const result = await upsertBudget.execute(
      upsertBudget.schema.parse({ categoryName: 'Food', amount: 1500, dryRun: true })
    )
    expect(result).toMatchObject({
      success: true,
      action: 'updated',
      dryRun: true,
      matchedBy: 'category',
      wouldUpdate: {
        budgetId: 'budget-yearly',
        after: expect.objectContaining({ period: 'yearly', amount: 1500 }),
      },
    })
    expect(db.prepare('SELECT amount FROM budgets WHERE id=?').get('budget-yearly')).toEqual({
      amount: 120000,
    })
  })

  it('writes audit rows for budget create, update, and delete writes', async () => {
    const db = scopedSummaryFixture()
    mockGenerateId
      .mockReturnValueOnce('tx_test_123')
      .mockReturnValueOnce('audit-create')
      .mockReturnValueOnce('budget-revision')
      .mockReturnValueOnce('audit-update')
      .mockReturnValueOnce('audit-delete')
    await createBudget.execute(
      createBudget.schema.parse({ name: 'Monthly Food', amount: 500, period: 'monthly' })
    )
    await upsertBudget.execute(upsertBudget.schema.parse({ name: 'Monthly Food', amount: 600 }))
    await deleteBudget.execute(deleteBudget.schema.parse({ budgetId: 'tx_test_123', apply: true }))
    expect(
      db
        .prepare(
          "SELECT entity,entity_id,action FROM audit_log WHERE entity='budget' ORDER BY rowid"
        )
        .all()
    ).toEqual([
      { entity: 'budget', entity_id: 'tx_test_123', action: 'create' },
      { entity: 'budget', entity_id: 'tx_test_123', action: 'update' },
      { entity: 'budget', entity_id: 'tx_test_123', action: 'delete' },
    ])
    expect(db.prepare('SELECT * FROM budgets').all()).toEqual([])
  })

  it('requires a stable match key for budget upserts', async () => {
    const result = await upsertBudget.execute(upsertBudget.schema.parse({ amount: 500 }))

    expect(result).toEqual({
      success: false,
      reason: 'budget_stable_match_required',
      message:
        'Provide budgetId, name, categoryId, or categoryName so upsert-budget has a stable match key.',
    })
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('previews credit-card payments as transfers with balance and statement impact', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT value FROM settings')) return []
      if (sql.includes('WHERE LOWER(name) = LOWER($1) AND is_archived = 0')) {
        if (params?.[0] === 'Rewards Card') {
          return [{ id: 'cc-1', name: 'Rewards Card', currency: 'USD', is_archived: 0 }]
        }
        if (params?.[0] === 'Checking') {
          return [{ id: 'acct-1', name: 'Checking', currency: 'USD', is_archived: 0 }]
        }
      }
      if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) {
        if (params?.[0] === 'cc-1') {
          return [
            {
              id: 'cc-1',
              name: 'Rewards Card',
              type: 'credit_card',
              currency: 'USD',
              balance: -12345,
              credit_limit: 500000,
              statement_closing_day: 15,
              payment_due_day: 5,
              is_archived: 0,
            },
          ]
        }
        if (params?.[0] === 'acct-1') {
          return [
            {
              id: 'acct-1',
              name: 'Checking',
              type: 'checking',
              currency: 'USD',
              balance: 100000,
              is_archived: 0,
            },
          ]
        }
      }
      if (sql.includes('FROM credit_card_statements s') && sql.includes('WHERE s.id = $1')) {
        return [
          {
            id: 'stmt-1',
            account_id: 'cc-1',
            statement_start_date: '2026-04-16',
            statement_end_date: '2026-05-15',
            due_date: '2026-06-05',
            statement_balance: 12345,
            minimum_payment: 2500,
            paid_amount: 2000,
            currency: 'USD',
            status: 'partial',
            source: null,
            note: null,
            account_name: 'Rewards Card',
            account_currency: 'USD',
            account_type: 'credit_card',
            account_is_archived: 0,
          },
        ]
      }
      if (sql.includes('FROM transactions')) return []
      return []
    })

    const result = await recordCardPayment.execute(
      recordCardPayment.schema.parse({
        fromAccount: 'Checking',
        cardAccount: 'Rewards Card',
        amount: 50,
        date: '2026-05-20',
        statementId: 'stmt-1',
        source: 'mcp',
        note: 'Paid card statement',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      mode: 'transfer',
      wouldCreateTransactions: [
        expect.objectContaining({
          accountId: 'acct-1',
          transferToAccountId: 'cc-1',
          type: 'transfer',
          amount: 50,
          source: 'mcp',
          note: 'Paid card statement',
        }),
      ],
      balanceImpact: {
        affectsBalances: true,
        accounts: [
          expect.objectContaining({
            accountId: 'acct-1',
            accountName: 'Checking',
            previousBalance: 1000,
            newBalance: 950,
            delta: -50,
          }),
          expect.objectContaining({
            accountId: 'cc-1',
            accountName: 'Rewards Card',
            previousBalance: -123.45,
            newBalance: -73.45,
            delta: 50,
          }),
        ],
      },
      statementImpact: expect.objectContaining({
        statementId: 'stmt-1',
        previousPaidAmount: 20,
        newPaidAmount: 70,
        amountToPay: 53.45,
        paymentStatus: 'overdue',
      }),
      duplicatePolicy: { allowDuplicate: false, applyBlocked: false, reason: null },
      warnings: [],
      auditPreview: [
        expect.objectContaining({
          entity: 'transaction',
          source: 'mcp',
          note: 'Paid card statement',
        }),
        expect.objectContaining({
          entity: 'card_statement_payment_link',
          action: 'record-payment',
          source: 'mcp',
          note: 'Paid card statement',
        }),
      ],
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects unknown credit-card payment modes at the schema boundary', () => {
    const result = recordCardPayment.schema.safeParse({
      fromAccount: 'Checking',
      cardAccount: 'Rewards Card',
      amount: 50,
      mode: 'cash',
    })

    expect(result.success).toBe(false)
    if (result.success) {
      throw new Error('Expected schema validation to fail for an unknown card payment mode')
    }
    expect(result.error.issues[0]?.path).toEqual(['mode'])
  })

  it('blocks duplicate credit-card payment transactions unless allowDuplicate is explicit', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT value FROM settings')) return []
      if (sql.includes('WHERE LOWER(name) = LOWER($1) AND is_archived = 0')) {
        if (params?.[0] === 'Rewards Card') {
          return [{ id: 'cc-1', name: 'Rewards Card', currency: 'USD', is_archived: 0 }]
        }
        if (params?.[0] === 'Checking') {
          return [{ id: 'acct-1', name: 'Checking', currency: 'USD', is_archived: 0 }]
        }
      }
      if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) {
        if (params?.[0] === 'cc-1') {
          return [
            {
              id: 'cc-1',
              name: 'Rewards Card',
              type: 'credit_card',
              currency: 'USD',
              balance: -12345,
              credit_limit: 500000,
              statement_closing_day: 15,
              payment_due_day: 5,
              is_archived: 0,
            },
          ]
        }
        if (params?.[0] === 'acct-1') {
          return [
            {
              id: 'acct-1',
              name: 'Checking',
              type: 'checking',
              currency: 'USD',
              balance: 100000,
              is_archived: 0,
            },
          ]
        }
      }
      if (sql.includes('FROM transactions')) {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            date: '2026-05-20',
            amount: 5000,
            type: 'transfer',
            status: 'posted',
            transfer_to_account_id: 'cc-1',
            description: 'Credit card payment: Rewards Card',
          },
        ]
      }
      return []
    })

    const result = await recordCardPayment.execute(
      recordCardPayment.schema.parse({
        fromAccount: 'Checking',
        cardAccount: 'Rewards Card',
        amount: 50,
        date: '2026-05-20',
      })
    )

    expect(result).toMatchObject({
      success: false,
      reason: 'duplicate_transaction',
      duplicate: expect.objectContaining({
        kind: 'exact_duplicate',
        existingTransactionId: 'tx-existing',
      }),
      duplicateWarnings: [
        expect.objectContaining({
          type: 'exact_duplicate',
          reason: 'duplicate_transaction',
          existingTransactionId: 'tx-existing',
        }),
      ],
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('allows duplicate credit-card payments explicitly and preserves alias audit provenance', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT value FROM settings')) {
        return [{ value: JSON.stringify({ 'checking-main': 'acct-1', 'rewards-card': 'cc-1' }) }]
      }
      if (
        sql.includes(
          'SELECT id, currency, is_archived, account_mode FROM accounts WHERE id = $1 LIMIT 1'
        )
      ) {
        const id = params?.[0]
        return id === 'acct-1' || id === 'cc-1' ? [{ id, currency: 'USD', is_archived: 0 }] : []
      }
      if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) {
        if (params?.[0] === 'cc-1') {
          return [
            {
              id: 'cc-1',
              name: 'Rewards Card',
              type: 'credit_card',
              currency: 'USD',
              balance: -12345,
              credit_limit: 500000,
              statement_closing_day: 15,
              payment_due_day: 5,
              is_archived: 0,
            },
          ]
        }
        if (params?.[0] === 'acct-1') {
          return [
            {
              id: 'acct-1',
              name: 'Checking',
              type: 'checking',
              currency: 'USD',
              balance: 100000,
              is_archived: 0,
            },
          ]
        }
      }
      if (sql.includes('FROM transactions')) {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            date: '2026-05-20',
            amount: 5000,
            type: 'transfer',
            status: 'posted',
            transfer_to_account_id: 'cc-1',
            description: 'Credit card payment: Rewards Card',
          },
        ]
      }
      return []
    })

    const result = await recordCardPayment.execute(
      recordCardPayment.schema.parse({
        fromAccount: 'checking-main',
        cardAccount: 'rewards-card',
        amount: 50,
        date: '2026-05-20',
        source: 'mcp',
        note: 'Operator confirmed duplicate',
        allowDuplicate: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      mode: 'transfer',
      transactions: [
        expect.objectContaining({
          accountId: 'acct-1',
          transferToAccountId: 'cc-1',
          source: 'mcp',
          note: 'Operator confirmed duplicate',
        }),
      ],
      duplicateWarnings: [expect.objectContaining({ type: 'exact_duplicate' })],
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO transactions'),
      expect.arrayContaining([
        'acct-1',
        null,
        'cc-1',
        'transfer',
        5000,
        'USD',
        'Credit card payment: Rewards Card',
        null,
        'posted',
        'mcp',
        'Operator confirmed duplicate',
        '2026-05-20',
      ])
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining([
        'transaction',
        'tx_test_123',
        'create',
        'mcp',
        'Operator confirmed duplicate',
      ])
    )
    expect(mockTransaction).toHaveBeenCalledTimes(1)
  })

  it('records cleanup card payments with category and latest statement update', async () => {
    const statement = {
      id: 'stmt-1',
      account_id: 'cc-1',
      statement_start_date: null,
      statement_end_date: '2026-05-15',
      due_date: '2026-06-05',
      statement_balance: 10000,
      minimum_payment: 2500,
      paid_amount: 0,
      unattributed_paid_amount: 0,
      currency: 'USD',
      status: 'open',
      source: null,
      note: null,
    }
    let insertedTransaction: Record<string, unknown> | null = null
    const paymentLinks: Array<{ id: string; transaction_id: string; amount: number }> = []

    mockExecute.mockImplementation((sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO transactions')) {
        insertedTransaction = {
          id: params[0],
          account_id: params[1],
          category_id: params[2],
          transfer_to_account_id: params[3],
          type: params[4],
          amount: params[5],
          currency: params[6],
          description: params[7],
          notes: params[8],
          status: params[9],
          source: params[10],
          note: params[11],
          date: params[12],
          ledger_treatment: 'normal',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
          is_placeholder: 0,
        }
      }
      if (sql.includes('INSERT INTO card_statement_payment_links')) {
        paymentLinks.push({
          id: String(params[0]),
          transaction_id: String(params[4]),
          amount: Number(params[5]),
        })
      }
      if (sql.includes('UPDATE credit_card_statements')) {
        statement.unattributed_paid_amount = Number(params[0])
        statement.paid_amount = Number(params[1])
        statement.status = String(params[2])
      }
      return { rowsAffected: 1, lastInsertId: 1 }
    })
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT value FROM settings')) return []
      if (sql.includes('SELECT id, currency, is_archived, account_mode FROM accounts WHERE id =')) {
        if (params?.[0] === 'cc-1')
          return [{ id: 'cc-1', name: 'Rewards Card', currency: 'USD', is_archived: 0 }]
        if (params?.[0] === 'acct-1')
          return [{ id: 'acct-1', name: 'Checking', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) {
        if (params?.[0] === 'cc-1') {
          return [
            {
              id: 'cc-1',
              name: 'Rewards Card',
              type: 'credit_card',
              currency: 'USD',
              balance: -10000,
              credit_limit: 500000,
              statement_closing_day: 15,
              payment_due_day: 5,
              is_archived: 0,
            },
          ]
        }
        if (params?.[0] === 'acct-1') {
          return [
            {
              id: 'acct-1',
              name: 'Checking',
              type: 'checking',
              currency: 'USD',
              balance: 100000,
              is_archived: 0,
            },
          ]
        }
      }
      if (sql.includes('FROM categories WHERE LOWER(name)')) return [{ id: 'cat-fees', name: 'Fees' }]
      if (
        sql.includes('FROM credit_card_statements s') &&
        sql.includes('ORDER BY s.statement_end_date')
      ) {
        return [statement]
      }
      if (sql.includes('FROM credit_card_statements WHERE id = $1')) return [statement]
      if (sql.includes('SELECT id, type, currency, account_mode, is_archived FROM accounts')) {
        return [
          {
            id: 'acct-1',
            type: 'checking',
            currency: 'USD',
            account_mode: 'transactional',
            is_archived: 0,
          },
          {
            id: 'cc-1',
            type: 'credit_card',
            currency: 'USD',
            account_mode: 'transactional',
            is_archived: 0,
          },
        ]
      }
      if (sql.includes('SELECT * FROM transactions')) {
        return insertedTransaction ? [insertedTransaction] : []
      }
      if (sql.includes('FROM transactions')) return []
      if (sql.includes('SELECT * FROM transaction_splits')) return []
      if (sql.includes('SELECT * FROM transaction_consumption_classifications')) return []
      if (sql.includes('FROM card_statement_payment_links')) return paymentLinks
      return []
    })

    const result = await recordCardPayment.execute(
      recordCardPayment.schema.parse({
        fromAccount: 'acct-1',
        cardAccount: 'cc-1',
        amount: 100,
        mode: 'cleanup-expense',
        applyToLatestStatement: true,
        category: 'Fees',
        source: 'bank-import',
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      mode: 'cleanup-expense',
      transactions: [expect.objectContaining({ type: 'expense', categoryId: 'cat-fees' })],
      updatedStatements: [
        expect.objectContaining({ statementId: 'stmt-1', paymentStatus: 'paid' }),
      ],
      balanceImpact: {
        accounts: [expect.objectContaining({ accountId: 'acct-1', delta: -100 })],
      },
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO transactions'),
      expect.arrayContaining(['acct-1', 'cat-fees', null, 'expense', 10000])
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE credit_card_statements'),
      [0, 10000, 'paid', 'stmt-1', 0, 0]
    )
    expect(mockTransaction).toHaveBeenCalledTimes(1)
  })

  it('requires statements for statement-only card payment mode', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT value FROM settings')) return []
      if (
        sql.includes('SELECT id, currency, is_archived, account_mode FROM accounts WHERE id =') &&
        params?.[0] === 'cc-1'
      ) {
        return [{ id: 'cc-1', name: 'Rewards Card', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) {
        return [
          {
            id: 'cc-1',
            name: 'Rewards Card',
            type: 'credit_card',
            currency: 'USD',
            balance: -10000,
            credit_limit: 500000,
            statement_closing_day: 15,
            payment_due_day: 5,
            is_archived: 0,
          },
        ]
      }
      if (sql.includes('FROM credit_card_statements s')) return []
      return []
    })

    const result = await recordCardPayment.execute(
      recordCardPayment.schema.parse({
        cardAccount: 'cc-1',
        amount: 25,
        mode: 'statement-payment-only',
        applyToLatestStatement: true,
      })
    )

    expect(result).toEqual({
      success: false,
      reason: 'statement_required',
      message:
        'statement-payment-only mode requires statementId or applyToLatestStatement with an existing statement.',
      warnings: [
        {
          type: 'statement_not_found',
          message:
            'No latest statement exists for this card account; no statement paid amount will be updated.',
        },
      ],
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('explains credit-card cycles with clear latest and current due-date fields', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) {
        return [
          {
            id: 'cc-1',
            name: 'Rewards Card',
            type: 'credit_card',
            currency: 'MXN',
            balance: -10000,
            credit_limit: 500000,
            statement_closing_day: 13,
            payment_due_day: 4,
            is_archived: 0,
          },
        ]
      }
      if (
        sql.includes('FROM credit_card_statements s') &&
        sql.includes('ORDER BY s.statement_end_date')
      ) {
        return [
          {
            id: 'stmt-1',
            account_id: 'cc-1',
            statement_start_date: '2026-03-14',
            statement_end_date: '2026-04-13',
            due_date: '2026-05-04',
            statement_balance: 10000,
            minimum_payment: 1000,
            paid_amount: 0,
            currency: 'MXN',
            status: 'open',
            source: null,
            note: null,
          },
        ]
      }
      return []
    })

    const result = await creditCardCycleExplain.execute(
      creditCardCycleExplain.schema.parse({
        accountId: 'cc-1',
        asOf: '2026-05-12',
        purchaseDate: '2026-05-12',
      })
    )

    expect(result).toMatchObject({
      success: true,
      asOf: '2026-05-12',
      latestStatementDueDate: '2026-05-04',
      latestStatementPaymentStatus: 'overdue',
      latestStatementDuePassed: true,
      currentCycleStartDate: '2026-04-14',
      currentCycleClosingDate: '2026-05-13',
      currentCycleExpectedDueDate: '2026-06-04',
      nextUpcomingDueDate: '2026-06-04',
      purchaseClassification: expect.objectContaining({
        purchaseDate: '2026-05-12',
        cycleClosingDate: '2026-05-13',
        expectedDueDate: '2026-06-04',
        classification: 'current_or_future_cycle',
      }),
    })
    expect(result).not.toHaveProperty('nextPaymentDueDate')
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('explains credit-card cycles for exact account names and aliases', async () => {
    const cardRow = {
      id: 'cc-1',
      name: 'Rewards Card',
      type: 'credit_card',
      currency: 'MXN',
      balance: -10000,
      credit_limit: 500000,
      statement_closing_day: 13,
      payment_due_day: 4,
      is_archived: 0,
    }
    const mockCycleAccountResolution = (aliases: Record<string, string>) => {
      mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes('SELECT value FROM settings')) {
          return Object.keys(aliases).length > 0 ? [{ value: JSON.stringify(aliases) }] : []
        }
        if (
          sql.includes(
            'SELECT id, currency, is_archived, account_mode FROM accounts WHERE id = $1 LIMIT 1'
          )
        ) {
          return params?.[0] === 'cc-1' ? [{ id: 'cc-1', currency: 'MXN', is_archived: 0 }] : []
        }
        if (sql.includes('WHERE LOWER(name) = LOWER($1) AND is_archived = 0')) {
          return params?.[0] === 'Rewards Card'
            ? [{ id: 'cc-1', name: 'Rewards Card', currency: 'MXN', is_archived: 0 }]
            : []
        }
        if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) {
          return params?.[0] === 'cc-1' ? [cardRow] : []
        }
        if (sql.includes('FROM credit_card_statements s')) return []
        return []
      })
    }

    mockCycleAccountResolution({})
    const byName = await creditCardCycleExplain.execute(
      creditCardCycleExplain.schema.parse({ account: 'Rewards Card', asOf: '2026-05-12' })
    )

    expect(byName).toMatchObject({
      success: true,
      account: { id: 'cc-1', name: 'Rewards Card' },
      currentCycleClosingDate: '2026-05-13',
      currentCycleExpectedDueDate: '2026-06-04',
      nextUpcomingDueDate: '2026-06-04',
    })
    expect(byName).not.toHaveProperty('nextPaymentDueDate')

    mockQuery.mockReset()
    mockCycleAccountResolution({ 'rewards-card': 'cc-1' })
    const byAlias = await creditCardCycleExplain.execute(
      creditCardCycleExplain.schema.parse({ account: 'rewards-card', asOf: '2026-05-12' })
    )

    expect(byAlias).toMatchObject({
      success: true,
      account: { id: 'cc-1', name: 'Rewards Card' },
      currentCycleClosingDate: '2026-05-13',
      currentCycleExpectedDueDate: '2026-06-04',
      nextUpcomingDueDate: '2026-06-04',
    })
    expect(byAlias).not.toHaveProperty('nextPaymentDueDate')
  })

  it('previews credit-card statement creation and rejects duplicate statement periods', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'cc-1',
          name: 'Rewards Card',
          type: 'credit_card',
          currency: 'USD',
          balance: -12345,
          credit_limit: 500000,
          statement_closing_day: 15,
          payment_due_day: 5,
          is_archived: 0,
        },
      ])
      .mockReturnValueOnce([])

    const preview = await createCreditCardStatement.execute(
      createCreditCardStatement.schema.parse({
        accountId: 'cc-1',
        statementStartDate: '2026-04-16',
        closingDate: '2026-05-15',
        dueDate: '2026-06-05',
        statementBalance: 123.45,
        minimumPayment: 25,
        dryRun: true,
      })
    )

    expect(preview).toMatchObject({
      success: true,
      action: 'created',
      dryRun: true,
      wouldCreate: expect.objectContaining({
        accountId: 'cc-1',
        statementBalance: 123.45,
        minimumPayment: 25,
        amountToPay: 123.45,
        paymentStatus: 'overdue',
      }),
    })
    expect(mockExecute).not.toHaveBeenCalled()

    mockQuery.mockReset()
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'cc-1',
          name: 'Rewards Card',
          type: 'credit_card',
          currency: 'USD',
          balance: -12345,
          credit_limit: 500000,
          statement_closing_day: 15,
          payment_due_day: 5,
          is_archived: 0,
        },
      ])
      .mockReturnValueOnce([{ id: 'stmt-existing' }])

    const duplicate = await createCreditCardStatement.execute(
      createCreditCardStatement.schema.parse({
        accountId: 'cc-1',
        statementEndDate: '2026-05-15',
        dueDate: '2026-06-05',
        statementBalance: 123.45,
      })
    )

    expect(duplicate).toEqual({
      success: false,
      reason: 'statement_exists',
      message:
        'A statement already exists for account cc-1 ending 2026-05-15. Update stmt-existing instead.',
      statementId: 'stmt-existing',
    })
  })

  it('updates credit-card statement paid amounts and writes an audit row', async () => {
    const statement = {
      id: 'stmt-1',
      account_id: 'cc-1',
      statement_start_date: '2026-04-16',
      statement_end_date: '2026-05-15',
      due_date: '2026-06-05',
      statement_balance: 12345,
      minimum_payment: 2500,
      paid_amount: 0,
      unattributed_paid_amount: 0,
      currency: 'USD',
      status: 'open',
      source: null,
      note: null,
      account_name: 'Rewards Card',
      account_currency: 'USD',
      account_type: 'credit_card',
      account_is_archived: 0,
    }
    mockQuery
      .mockReturnValueOnce([statement])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([statement])
      .mockReturnValueOnce([])

    const result = await updateCreditCardStatement.execute(
      updateCreditCardStatement.schema.parse({
        statementId: 'stmt-1',
        paidAmount: 25,
        source: 'bank-import',
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'updated',
      changed: true,
      statement: expect.objectContaining({
        paidAmount: 25,
        amountToPay: 98.45,
        minimumPaymentDue: 0,
        paymentStatus: 'overdue',
      }),
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE credit_card_statements SET'),
      [2500, 2500, 'partial', 'bank-import', 'stmt-1']
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['credit_card_statement', 'stmt-1', 'update'])
    )
  })

  it('rejects paid credit-card statement status while money remains unpaid', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'stmt-1',
        account_id: 'cc-1',
        statement_start_date: '2026-04-16',
        statement_end_date: '2026-05-15',
        due_date: '2026-06-05',
        statement_balance: 12345,
        minimum_payment: 2500,
        paid_amount: 0,
        currency: 'USD',
        status: 'open',
        source: null,
        note: null,
        account_name: 'Rewards Card',
        account_currency: 'USD',
        account_type: 'credit_card',
        account_is_archived: 0,
      },
    ])

    const result = await updateCreditCardStatement.execute(
      updateCreditCardStatement.schema.parse({
        statementId: 'stmt-1',
        status: 'paid',
        dryRun: true,
      })
    )

    expect(result).toEqual({
      success: false,
      reason: 'statement_status_inconsistent',
      message: 'Statement status cannot be paid while 123.45 USD remains unpaid.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('reports no-op credit-card statement dry-runs as unchanged', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'stmt-1',
        account_id: 'cc-1',
        statement_start_date: '2026-04-16',
        statement_end_date: '2026-05-15',
        due_date: '2026-06-05',
        statement_balance: 12345,
        minimum_payment: 2500,
        paid_amount: 0,
        currency: 'USD',
        status: 'open',
        source: null,
        note: null,
        account_name: 'Rewards Card',
        account_currency: 'USD',
        account_type: 'credit_card',
        account_is_archived: 0,
      },
    ])

    const result = await updateCreditCardStatement.execute(
      updateCreditCardStatement.schema.parse({ statementId: 'stmt-1', dryRun: true })
    )

    expect(result).toMatchObject({ success: true, dryRun: true, changed: false })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('lists and deletes credit-card statements with stable action metadata', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'stmt-1',
        account_id: 'cc-1',
        statement_start_date: null,
        statement_end_date: '2026-05-15',
        due_date: '2026-06-05',
        statement_balance: 10000,
        minimum_payment: 2000,
        paid_amount: 0,
        currency: 'USD',
        status: 'open',
        source: null,
        note: null,
        account_name: 'Rewards Card',
      },
    ])

    const listResult = await listCreditCardStatements.execute(
      listCreditCardStatements.schema.parse({ status: 'overdue', limit: 10 })
    )
    expect(listResult).toMatchObject({
      success: true,
      count: 1,
      statements: [expect.objectContaining({ id: 'stmt-1', amountToPay: 100 })],
    })
    expect(mockQuery.mock.calls[0]?.[0]).toContain('LIMIT $')

    mockQuery.mockReset()
    mockQuery.mockReturnValueOnce([
      {
        id: 'stmt-1',
        account_id: 'cc-1',
        statement_start_date: null,
        statement_end_date: '2026-05-15',
        due_date: '2026-06-05',
        statement_balance: 10000,
        minimum_payment: 2000,
        paid_amount: 0,
        currency: 'USD',
        status: 'open',
        source: null,
        note: null,
        account_name: 'Rewards Card',
        account_is_archived: 0,
      },
    ])

    const deleteResult = await deleteCreditCardStatement.execute(
      deleteCreditCardStatement.schema.parse({ statementId: 'stmt-1', dryRun: true })
    )
    expect(deleteResult).toMatchObject({ success: true, action: 'would_delete', dryRun: true })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('filters credit-card statements by effective overdue status', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'stmt-overdue',
        account_id: 'cc-1',
        statement_start_date: null,
        statement_end_date: '2026-01-15',
        due_date: '2000-01-01',
        statement_balance: 10000,
        minimum_payment: 2000,
        paid_amount: 0,
        currency: 'USD',
        status: 'open',
        source: null,
        note: null,
        account_name: 'Rewards Card',
      },
    ])

    const result = await listCreditCardStatements.execute(
      listCreditCardStatements.schema.parse({ status: 'overdue', limit: 10 })
    )

    expect(result).toMatchObject({
      success: true,
      count: 1,
      statements: [expect.objectContaining({ id: 'stmt-overdue', paymentStatus: 'overdue' })],
    })
    expect(mockQuery.mock.calls[0]?.[0]).not.toContain('s.status =')
  })

  it('can list statements for archived credit-card accounts when explicitly included', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'cc-archived', type: 'credit_card', is_archived: 1 }])
      .mockReturnValueOnce([
        {
          id: 'stmt-archived',
          account_id: 'cc-archived',
          statement_start_date: null,
          statement_end_date: '2026-05-15',
          due_date: '2026-06-05',
          statement_balance: 10000,
          minimum_payment: 2000,
          paid_amount: 0,
          currency: 'USD',
          status: 'open',
          source: null,
          note: null,
          account_name: 'Archived Rewards Card',
          account_is_archived: 1,
        },
      ])

    const result = await listCreditCardStatements.execute(
      listCreditCardStatements.schema.parse({
        accountId: 'cc-archived',
        includeArchivedAccounts: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      count: 1,
      statements: [expect.objectContaining({ id: 'stmt-archived', accountId: 'cc-archived' })],
    })
  })

  describe('statement display/read characterization', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 4, 20, 12))
    })

    afterEach(() => vi.useRealTimers())

    const card = {
      id: 'cc-display',
      name: 'Private Card',
      type: 'credit_card',
      currency: 'USD',
      balance: -10000,
      credit_limit: 50000,
      statement_closing_day: 15,
      payment_due_day: 25,
      is_archived: 0,
    }
    const statement = {
      id: 'stmt-display',
      account_id: card.id,
      account_name: card.name,
      statement_start_date: '2026-04-16',
      statement_end_date: '2026-05-15',
      due_date: '2026-05-25',
      statement_balance: 10000,
      minimum_payment: 2000,
      paid_amount: 0,
      unattributed_paid_amount: 0,
      currency: 'USD',
      status: 'open',
      source: 'private import',
      note: 'private note',
    }

    function mockStatements(rows: Array<typeof statement>, cards = [card]) {
      mockQuery.mockImplementation((sql: string) => {
        if (sql.includes('sqlite_master')) return [{ count: 1 }]
        if (sql.includes('PRAGMA table_info(credit_card_statements)')) {
          return Object.keys(statement).map((name) => ({ name }))
        }
        if (sql.includes('FROM credit_card_statements s')) return rows
        if (sql.includes("FROM accounts WHERE type = 'credit_card'")) return cards
        return []
      })
    }

    /** Statement reads as in mockStatements, plus the assistant-context card query. */
    function mockContextCards(rows: Array<typeof statement>, cards: object[]) {
      mockStatements(rows)
      const statementReads = mockQuery.getMockImplementation()!
      mockQuery.mockImplementation((sql: string, params?: unknown[]) =>
        /FROM accounts\s+WHERE type = 'credit_card'/.test(sql) ? cards : statementReads(sql, params)
      )
    }

    /** Upcoming bills read rules, unpaid statements (with link totals) and owed cards separately. */
    function mockBills(rows: Array<typeof statement>, cards: unknown[] = []) {
      mockQuery.mockImplementation((sql: string) => {
        if (sql.includes('JOIN card_statement_payment_links')) {
          return rows.map((row) => ({ ...row, active_linked_amount: 0, invalid_link_count: 0 }))
        }
        if (sql.includes('a.balance < 0')) return cards
        return []
      })
    }

    it.each([
      {
        name: 'future minimum is capped at the balance',
        changes: { minimum_payment: 15000 },
        paymentStatus: 'open',
        amountToPay: 100,
        minimumPaymentDue: 100,
      },
      {
        name: 'persisted overdue overrides a future due date and positive payment',
        changes: { status: 'overdue', paid_amount: 1000 },
        paymentStatus: 'overdue',
        amountToPay: 90,
        minimumPaymentDue: 10,
      },
      {
        name: 'persisted partial overrides zero payment on a future statement',
        changes: { status: 'partial' },
        paymentStatus: 'partial',
        amountToPay: 100,
        minimumPaymentDue: 20,
      },
      {
        name: 'past due overrides persisted partial and clamps a satisfied minimum',
        changes: { status: 'partial', due_date: '2026-05-19', paid_amount: 3000 },
        paymentStatus: 'overdue',
        amountToPay: 70,
        minimumPaymentDue: 0,
      },
      {
        name: 'past due overrides open without payment',
        changes: { due_date: '2026-05-19' },
        paymentStatus: 'overdue',
        amountToPay: 100,
        minimumPaymentDue: 20,
      },
      {
        name: 'due today is not overdue',
        changes: { due_date: '2026-05-20' },
        paymentStatus: 'open',
        amountToPay: 100,
        minimumPaymentDue: 20,
      },
      {
        name: 'due today with payment is partial',
        changes: { due_date: '2026-05-20', paid_amount: 1000 },
        paymentStatus: 'partial',
        amountToPay: 90,
        minimumPaymentDue: 10,
      },
      {
        name: 'zero balance overrides persisted overdue and a past due date',
        changes: { statement_balance: 0, status: 'overdue', due_date: '2026-05-19' },
        paymentStatus: 'paid',
        amountToPay: 0,
        minimumPaymentDue: 0,
      },
      {
        name: 'full payment overrides persisted overdue',
        changes: { paid_amount: 10000, status: 'overdue', due_date: '2026-05-19' },
        paymentStatus: 'paid',
        amountToPay: 0,
        minimumPaymentDue: 0,
      },
      {
        name: 'overpayment overrides persisted partial and clamps both dues',
        changes: { paid_amount: 12000, status: 'partial', due_date: '2026-05-19' },
        paymentStatus: 'paid',
        amountToPay: 0,
        minimumPaymentDue: 0,
      },
      {
        name: 'persisted paid does not hide an unpaid future statement',
        changes: { status: 'paid' },
        paymentStatus: 'open',
        amountToPay: 100,
        minimumPaymentDue: 20,
      },
    ])(
      'pairs card, context, and bills displays: $name',
      async ({ changes, paymentStatus, amountToPay, minimumPaymentDue }) => {
        const row = { ...statement, ...changes }
        row.unattributed_paid_amount = row.paid_amount
        mockStatements([row])

        const listed = await listCreditCardStatements.execute(
          listCreditCardStatements.schema.parse({})
        )
        const context = await automationContext.execute(
          automationContext.schema.parse({ redacted: true, detail: 'full' })
        )
        mockBills([row])
        const upcoming = await getUpcomingBills.execute(getUpcomingBills.schema.parse({}))
        const display = {
          id: row.id,
          status: row.status,
          paymentStatus,
          amountToPay,
          amountToPayCentavos: amountToPay * 100,
          minimumPaymentDue,
          minimumPaymentDueCentavos: minimumPaymentDue * 100,
          legacyOverpaid: row.paid_amount > row.statement_balance,
        }

        expect(listed).toMatchObject({ success: true, count: 1, statements: [display] })
        expect(context.creditCards.statements).toMatchObject([display])
        expect(listed.statements[0]).toMatchObject({
          accountName: 'Private Card',
          source: 'private import',
          note: 'private note',
        })
        expect(context.creditCards.statements[0]).toMatchObject({
          accountName: '[REDACTED]',
          source: '[REDACTED]',
          note: '[REDACTED]',
        })
        expect(context.creditCards.dues.map((due: { id: string }) => due.id)).toEqual(
          amountToPay > 0 ? [row.id] : []
        )
        expect(upcoming.bills).toEqual(
          amountToPay > 0
            ? [
                {
                  id: row.id,
                  name: 'Private Card payment',
                  source: 'card_statement',
                  status: row.due_date < '2026-05-20' ? 'overdue' : 'unpaid',
                  dueDate: row.due_date,
                  daysUntilDue: Math.round(
                    (Date.parse(`${row.due_date}T00:00:00Z`) -
                      Date.parse(`${dayjs().format('YYYY-MM-DD')}T00:00:00Z`)) /
                      86_400_000
                  ),
                  amount: amountToPay,
                  amountCentavos: amountToPay * 100,
                  currency: 'USD',
                  accountId: card.id,
                  ruleId: null,
                  statementId: row.id,
                },
              ]
            : []
        )
        expect(mockExecute).not.toHaveBeenCalled()
      }
    )

    it('preserves public statement key order and effective-status limits and ordering', async () => {
      mockStatements([
        { ...statement, id: 'paid', paid_amount: 10000, unattributed_paid_amount: 10000 },
        { ...statement, id: 'first', status: 'partial' },
        { ...statement, id: 'second', status: 'partial' },
        { ...statement, id: 'third', status: 'partial' },
      ])
      const listed = await listCreditCardStatements.execute(
        listCreditCardStatements.schema.parse({ status: 'partial', limit: 2 })
      )
      expect(listed.statements.map((row: { id: string }) => row.id)).toEqual(['first', 'second'])
      expect(mockQuery.mock.calls[0]?.[0]).toContain(
        'ORDER BY s.statement_end_date DESC, s.due_date DESC, s.id DESC'
      )
      expect(mockQuery.mock.calls[0]?.[0]).toContain('COALESCE(a.is_archived, 0) = 0')
      expect(Object.keys(listed.statements[0])).toEqual([
        'id',
        'accountId',
        'accountName',
        'statementPeriod',
        'statementStartDate',
        'statementEndDate',
        'closingDate',
        'dueDate',
        'statementBalance',
        'statementBalanceCentavos',
        'minimumPayment',
        'minimumPaymentCentavos',
        'paidAmount',
        'paidAmountCentavos',
        'unattributedPaidAmount',
        'unattributedPaidAmountCentavos',
        'linkedPaidAmount',
        'linkedPaidAmountCentavos',
        'legacyOverpaid',
        'amountToPayCentavos',
        'amountToPay',
        'minimumPaymentDueCentavos',
        'minimumPaymentDue',
        'currency',
        'status',
        'paymentStatus',
        'source',
        'note',
        'createdAt',
        'updatedAt',
      ])

      const context = await automationContext.execute(
        automationContext.schema.parse({ detail: 'full' })
      )
      expect(context.creditCards.statements.map((row: { id: string }) => row.id)).toEqual([
        'paid',
        'first',
        'second',
        'third',
      ])
      expect(context.creditCards.dues.map((row: { id: string }) => row.id)).toEqual([
        'first',
        'second',
        'third',
      ])
      const [contextSql] = mockQuery.mock.calls.find(
        ([sql]) => sql.includes('FROM credit_card_statements s') && sql.includes('LIMIT 50')
      )!
      expect(contextSql).toContain("a.type = 'credit_card'")
      expect(contextSql).toContain('a.is_archived = 0')
      expect(contextSql).toContain(
        'ORDER BY CASE WHEN s.statement_balance > s.paid_amount THEN 0 ELSE 1 END ASC,'
      )
      expect(contextSql).toContain('s.due_date ASC, s.statement_end_date DESC, s.id ASC')
    })

    it('marks the context due unknown when the newest statement is older than the last closing date', async () => {
      // Today is 2026-05-20 and the card closes on the 15th: a statement that ended 2026-04-15 is stale.
      const stale = {
        ...statement,
        id: 'stale-paid',
        statement_end_date: '2026-04-15',
        due_date: '2026-04-25',
        paid_amount: 10000,
        unattributed_paid_amount: 10000,
      }
      mockContextCards([stale], [{ ...card, balance: -3931319 }])
      const context = await automationContext.execute(
        automationContext.schema.parse({ redacted: true, detail: 'full' })
      )
      expect(context.creditCards.cards[0]).toMatchObject({
        dueKnown: false,
        dueNote: expect.stringContaining('older than the last closing date'),
        currentBalance: 39313.19,
      })
      expect(context.creditCards.summary).toMatchObject({
        dueComplete: false,
        cardsWithUnknownDue: [{ id: card.id, name: '[REDACTED]', reason: 'statement_outdated' }],
        totalDueByCurrency: [
          { currency: 'USD', amount: null, amountCentavos: null, dueComplete: false },
        ],
      })
    })

    it('marks the context due known when the newest statement closed on the last closing date', async () => {
      const current = {
        ...statement,
        id: 'current-paid',
        paid_amount: 10000,
        unattributed_paid_amount: 10000,
      }
      mockContextCards([current], [{ ...card, balance: -3931319 }])
      const context = await automationContext.execute(
        automationContext.schema.parse({ redacted: true, detail: 'full' })
      )
      expect(context.creditCards.cards[0]).toMatchObject({ dueKnown: true, dueNote: null })
      expect(context.creditCards.summary).toMatchObject({
        dueComplete: true,
        cardsWithUnknownDue: [],
        totalDueByCurrency: [{ currency: 'USD', amount: 0, amountCentavos: 0, dueComplete: true }],
      })
    })

    it('without a closing day, marks a paid past-due newest statement unknown only while the card owes', async () => {
      const pastDuePaid = {
        ...statement,
        id: 'past-due-paid',
        due_date: '2026-05-01',
        paid_amount: 10000,
        unattributed_paid_amount: 10000,
      }
      mockContextCards([pastDuePaid], [{ ...card, statement_closing_day: null, balance: -5000 }])
      const owing = await automationContext.execute(
        automationContext.schema.parse({ redacted: true, detail: 'full' })
      )
      expect(owing.creditCards.cards[0]).toMatchObject({ dueKnown: false })
      expect(owing.creditCards.summary.cardsWithUnknownDue).toMatchObject([
        { id: card.id, reason: 'statement_outdated' },
      ])

      mockContextCards([pastDuePaid], [{ ...card, statement_closing_day: null, balance: 0 }])
      const settled = await automationContext.execute(
        automationContext.schema.parse({ redacted: true, detail: 'full' })
      )
      expect(settled.creditCards.cards[0]).toMatchObject({ dueKnown: true })
      expect(settled.creditCards.summary.cardsWithUnknownDue).toEqual([])
    })

    it('lists unpaid statements by due date and keeps the owed-card estimate out of the totals', async () => {
      const fallback = { ...card, id: 'cc-estimated', name: 'Estimated Card', balance: -12345 }
      mockBills(
        [
          { ...statement, id: 'overdue', due_date: '2026-05-19', status: 'partial' },
          { ...statement, id: 'later' },
          {
            ...statement,
            id: 'settled',
            account_id: 'cc-settled',
            paid_amount: 10000,
            unattributed_paid_amount: 10000,
          },
        ],
        [fallback]
      )
      const result = await getUpcomingBills.execute(getUpcomingBills.schema.parse({ daysAhead: 5 }))
      expect(result.window).toEqual({ from: '2026-05-20', to: '2026-05-25', daysAhead: 5 })
      expect(result.bills).toEqual([
        expect.objectContaining({
          statementId: 'overdue',
          status: 'overdue',
          daysUntilDue: -1,
          amountCentavos: 10000,
        }),
        expect.objectContaining({ statementId: 'later', status: 'unpaid', daysUntilDue: 5 }),
      ])
      expect(result.estimated).toEqual([
        {
          name: 'Estimated Card payment',
          basis: 'card_balance',
          dueDate: '2026-05-25',
          daysUntilDue: 5,
          amount: 123.45,
          amountCentavos: 12345,
          currency: 'USD',
          accountId: 'cc-estimated',
        },
      ])
      expect(result.summary).toMatchObject({
        count: 2,
        complete: true,
        totalsByCurrency: [
          { currency: 'USD', totalAmount: 200, totalCentavos: 20000, complete: true },
        ],
        bySource: { cardStatement: 2, savedSchedule: 0 },
        estimatedCount: 1,
      })
      expect(result.summary).not.toHaveProperty('totalAmount')
      const [, statementParams] = mockQuery.mock.calls.find(([sql]) =>
        sql.includes('JOIN card_statement_payment_links')
      )!
      expect(statementParams).toEqual(['2026-05-25', '2026-05-25'])
    })

    it('reports an unpaid statement whose paid amount is not fully explained as unknown, never zero', async () => {
      mockBills([{ ...statement, paid_amount: 4000, unattributed_paid_amount: 1000 }])
      const result = await getUpcomingBills.execute(getUpcomingBills.schema.parse({ daysAhead: 5 }))
      expect(result.bills).toEqual([
        expect.objectContaining({
          statementId: 'stmt-display',
          amount: null,
          amountCentavos: null,
        }),
      ])
      expect(result.summary).toMatchObject({
        complete: false,
        totalsByCurrency: [{ currency: 'USD', totalAmount: null, complete: false }],
      })
    })

    it('keeps per-call default dates separate from explicit cycle as-of dates', async () => {
      const row = { ...statement, due_date: '2026-05-20' }
      mockStatements([row])
      const before = await listCreditCardStatements.execute(
        listCreditCardStatements.schema.parse({})
      )
      const contextBefore = await automationContext.execute(
        automationContext.schema.parse({ detail: 'full' })
      )
      vi.setSystemTime(new Date(2026, 4, 21, 12))
      const after = await listCreditCardStatements.execute(
        listCreditCardStatements.schema.parse({})
      )
      const contextAfter = await automationContext.execute(
        automationContext.schema.parse({ detail: 'full' })
      )
      expect(before.statements[0].paymentStatus).toBe('open')
      expect(contextBefore.creditCards.statements[0].paymentStatus).toBe('open')
      expect(after.statements[0].paymentStatus).toBe('overdue')
      expect(contextAfter.creditCards.statements[0].paymentStatus).toBe('overdue')

      mockQuery.mockImplementation((sql: string) => {
        if (sql.includes('SELECT * FROM accounts WHERE id = $1 LIMIT 1')) return [card]
        if (sql.includes('FROM credit_card_statements s')) return [row]
        return []
      })
      const explicit = await creditCardCycleExplain.execute(
        creditCardCycleExplain.schema.parse({ accountId: card.id, asOf: '2026-05-20' })
      )
      expect(explicit).toMatchObject({
        success: true,
        asOf: '2026-05-20',
        latestStatementPaymentStatus: 'open',
        latestStatementDuePassed: false,
      })
    })

    it('reports B-02 mixed-currency card summary totals per currency, never added together', async () => {
      const usd = { ...card, id: 'cc-usd', name: 'USD Card' }
      const mxn = {
        ...card,
        id: 'cc-mxn',
        name: 'MXN Card',
        currency: 'MXN',
        balance: -20000,
        credit_limit: 100000,
      }
      mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes("FROM accounts WHERE type = 'credit_card'")) return [mxn, usd]
        if (sql.includes('FROM credit_card_statements s')) {
          const selected = params?.[0] === mxn.id ? mxn : usd
          return [
            {
              ...statement,
              account_id: selected.id,
              currency: selected.currency,
              statement_balance: selected.id === mxn.id ? 20000 : 10000,
              minimum_payment: selected.id === mxn.id ? 3000 : 2000,
              paid_amount: selected.id === mxn.id ? 1000 : 0,
              unattributed_paid_amount: selected.id === mxn.id ? 1000 : 0,
            },
          ]
        }
        if (sql.includes('COALESCE(SUM(t.amount), 0)')) return [{ total: 0 }]
        return []
      })
      const result = await getCreditCardStatus.execute(getCreditCardStatus.schema.parse({}))
      expect(result.cards.map((row: { id: string }) => row.id)).toEqual(['cc-mxn', 'cc-usd'])
      expect(result.summary).toEqual({
        totalCards: 2,
        currency: null,
        mixedCurrency: true,
        totalBalance: null,
        totalCreditBalance: null,
        totalLimit: null,
        totalAvailable: null,
        overallUtilization: null,
        totalStatementBalance: null,
        totalAmountToPay: null,
        totalMinimumDue: null,
        dueComplete: true,
        cardsWithUnknownDue: [],
        paymentStatusCounts: { open: 1, partial: 1, paid: 0, overdue: 0 },
        unknownCurrencyCards: [],
        totalsByCurrency: [
          {
            currency: 'MXN',
            cardCount: 1,
            totalBalance: 200,
            totalCreditBalance: 0,
            totalLimit: 1000,
            totalAvailable: 800,
            overallUtilization: 20,
            totalStatementBalance: 200,
            totalAmountToPay: 190,
            totalMinimumDue: 20,
            dueComplete: true,
            cardsWithUnknownDue: [],
          },
          {
            currency: 'USD',
            cardCount: 1,
            totalBalance: 100,
            totalCreditBalance: 0,
            totalLimit: 500,
            totalAvailable: 400,
            overallUtilization: 20,
            totalStatementBalance: 100,
            totalAmountToPay: 100,
            totalMinimumDue: 20,
            dueComplete: true,
            cardsWithUnknownDue: [],
          },
        ],
      })
      expect(result.mainConversion.balance).toMatchObject({
        complete: false,
        reason: 'main_currency_unconfigured',
        totalCentavos: null,
      })
      expect(result.message).toBe(
        '2 credit card(s); totals are kept per currency and never added across currencies. MXN: balance 200.00. Statements due: 190.00 total, 20.00 minimum. USD: balance 100.00. Statements due: 100.00 total, 20.00 minimum. No combined main-currency balance: incomplete (main_currency_unconfigured).'
      )
    })
  })

  it('uses canonical eligibility for current-period card spending', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes("FROM accounts WHERE type = 'credit_card'")) {
        return [
          {
            id: 'cc-1',
            name: 'Rewards Card',
            type: 'credit_card',
            currency: 'USD',
            balance: -20000,
            credit_limit: 500000,
            statement_closing_day: 15,
            is_archived: 0,
          },
        ]
      }
      if (sql.includes('AS split_count')) return []
      if (sql.includes('SUM(t.amount) AS total')) return [{ currency: 'USD', total: 1000 }]
      return []
    })

    const result = await getCreditCardStatus.execute(getCreditCardStatus.schema.parse({}))
    expect(result).toMatchObject({
      success: true,
      cards: [
        expect.objectContaining({
          currentPeriodSpending: 10,
          currentPeriod: expect.objectContaining({ complete: true, spendingCentavos: 1000 }),
        }),
      ],
    })
    const spendingSql = mockQuery.mock.calls
      .map(([sql]) => sql as string)
      .find((sql) => sql.includes('SUM(t.amount) AS total'))!
    expect(spendingSql).toContain("COALESCE(t.ledger_treatment, 'normal') = 'normal'")
    expect(spendingSql).toContain("COALESCE(t.transaction_kind, 'standard') = 'standard'")
  })

  it('integrates statement data into credit-card status and upcoming bills', async () => {
    // The statement closed recently, so it is not outdated against the card's closing day.
    const closedOn = dayjs().subtract(3, 'day')
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes("FROM accounts WHERE type = 'credit_card'")) {
        return [
          {
            id: 'cc-1',
            name: 'Rewards Card',
            type: 'credit_card',
            currency: 'USD',
            balance: -20000,
            credit_limit: 500000,
            statement_closing_day: closedOn.date(),
            payment_due_day: 5,
            is_archived: 0,
          },
        ]
      }
      if (
        sql.includes('FROM credit_card_statements s') &&
        sql.includes('WHERE s.account_id = $1')
      ) {
        return [
          {
            id: 'stmt-1',
            account_id: 'cc-1',
            statement_start_date: '2026-04-16',
            statement_end_date: closedOn.format('YYYY-MM-DD'),
            due_date: dayjs().add(5, 'day').format('YYYY-MM-DD'),
            statement_balance: 12345,
            minimum_payment: 2500,
            paid_amount: 500,
            currency: 'USD',
            status: 'partial',
            source: 'import',
            note: 'May statement',
          },
        ]
      }
      if (sql.includes('AS split_count') && sql.includes('account_id = $3')) return []
      if (sql.includes('FROM transactions') && sql.includes('account_id = $1')) {
        return [{ currency: 'USD', total: 4567 }]
      }
      if (sql.includes('JOIN card_statement_payment_links')) {
        return [
          {
            id: 'stmt-1',
            account_id: 'cc-1',
            account_name: 'Rewards Card',
            due_date: dayjs().add(5, 'day').format('YYYY-MM-DD'),
            statement_balance: 12345,
            paid_amount: 500,
            unattributed_paid_amount: 500,
            currency: 'USD',
            active_linked_amount: 0,
            invalid_link_count: 0,
          },
        ]
      }
      if (sql.includes('JOIN accounts a ON s.account_id = a.id')) {
        return [
          {
            id: 'stmt-1',
            account_id: 'cc-1',
            account_name: 'Rewards Card',
            statement_start_date: '2026-04-16',
            statement_end_date: closedOn.format('YYYY-MM-DD'),
            due_date: dayjs().add(5, 'day').format('YYYY-MM-DD'),
            statement_balance: 12345,
            minimum_payment: 2500,
            paid_amount: 500,
            currency: 'USD',
            status: 'partial',
            source: 'import',
            note: 'May statement',
          },
        ]
      }
      if (sql.includes('payment_due_day IS NOT NULL')) return []
      if (sql.includes('FROM transactions') && sql.includes('is_recurring = 1')) return []
      return []
    })

    const statusResult = await getCreditCardStatus.execute(getCreditCardStatus.schema.parse({}))
    const billsResult = await getUpcomingBills.execute(
      getUpcomingBills.schema.parse({ daysAhead: 30 })
    )

    expect(statusResult).toMatchObject({
      success: true,
      cards: [
        expect.objectContaining({
          statementBalance: 123.45,
          minimumPayment: 25,
          minimumPaymentDue: 20,
          amountToPay: 118.45,
          paymentStatus: 'partial',
          currentPeriodSpending: 45.67,
        }),
      ],
      summary: expect.objectContaining({ totalAmountToPay: 118.45, totalMinimumDue: 20 }),
    })
    expect(billsResult).toMatchObject({
      success: true,
      bills: [
        expect.objectContaining({
          source: 'card_statement',
          statementId: 'stmt-1',
          amount: 118.45,
          status: 'unpaid',
        }),
      ],
    })
  })

  it('lists saved recurring bills on their saved dates, totaled per native currency', async () => {
    const nextDate = dayjs().add(10, 'day').format('YYYY-MM-DD')
    const rule = {
      description: 'Hosting',
      amount: 5000,
      type: 'expense',
      frequency: 'yearly',
      next_date: nextDate,
      end_date: null,
      anchor_kind: null,
      anchor_day: null,
      active: 1,
      account_id: 'acc-1',
      account_is_archived: 0,
    }
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM recurring_rules')) {
        return [
          { ...rule, id: 'rule-eur', currency: 'EUR' },
          { ...rule, id: 'rule-usd', currency: 'USD' },
          { ...rule, id: 'rule-income', type: 'income', currency: 'USD' },
        ]
      }
      return []
    })

    const result = await getUpcomingBills.execute(getUpcomingBills.schema.parse({ daysAhead: 30 }))

    expect(result).toMatchObject({
      success: true,
      bills: [
        expect.objectContaining({
          source: 'saved_schedule',
          status: 'scheduled',
          currency: 'EUR',
          amount: 50,
          dueDate: nextDate,
          daysUntilDue: 10,
        }),
        expect.objectContaining({ source: 'saved_schedule', currency: 'USD', amount: 50 }),
      ],
      summary: {
        count: 2,
        complete: true,
        totalsByCurrency: [
          { currency: 'EUR', totalAmount: 50, complete: true },
          { currency: 'USD', totalAmount: 50, complete: true },
        ],
      },
    })
    expect(result.message).toContain('no FX conversion was applied')
  })

  it('reports expected recurring bills with linked and fallback paid matches', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'rule-linked',
          description: 'Rent',
          amount: 100000,
          type: 'expense',
          frequency: 'monthly',
          next_date: '2026-05-01',
          end_date: null,
          account_id: 'acct-1',
          category_id: null,
          notes: null,
          active: 1,
          currency: 'USD',
          account_name: 'Checking',
          account_currency: 'USD',
          account_is_archived: 0,
          category_name: null,
        },
        {
          id: 'rule-fallback',
          description: 'Gym Membership',
          amount: 3000,
          type: 'expense',
          frequency: 'monthly',
          next_date: '2026-05-10',
          end_date: null,
          account_id: 'acct-1',
          category_id: null,
          notes: null,
          active: 1,
          currency: 'USD',
          account_name: 'Checking',
          account_currency: 'USD',
          account_is_archived: 0,
          category_name: null,
        },
      ])
      .mockReturnValueOnce([
        {
          id: 'tx-rent-staged',
          recurring_rule_id: 'rule-linked',
          account_id: 'acct-1',
          type: 'expense',
          amount: 100000,
          currency: 'USD',
          description: 'Rent',
          date: '2026-05-01',
          status: 'posted',
          ledger_treatment: 'staged_no_balance_impact',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
        },
        {
          id: 'tx-rent-technical',
          recurring_rule_id: 'rule-linked',
          account_id: 'acct-1',
          type: 'expense',
          amount: 100000,
          currency: 'USD',
          description: 'Rent',
          date: '2026-05-01',
          status: 'posted',
          ledger_treatment: 'normal',
          reporting_treatment: 'normal',
          transaction_kind: 'reconciliation_bridge',
          is_archived: 0,
        },
        {
          id: 'tx-rent',
          recurring_rule_id: 'rule-linked',
          account_id: 'acct-1',
          type: 'expense',
          amount: 100000,
          currency: 'USD',
          description: 'Rent',
          date: '2026-05-01',
          status: 'posted',
        },
        {
          id: 'tx-gym',
          recurring_rule_id: null,
          account_id: 'acct-1',
          type: 'expense',
          amount: 3000,
          currency: 'USD',
          description: 'Gym Membership May',
          date: '2026-05-11',
          status: 'cleared',
        },
      ])

    const result = await getRecurringExpectedVsPaid.execute(
      getRecurringExpectedVsPaid.schema.parse({
        startDate: '2026-05-01',
        endDate: '2026-05-31',
        asOfDate: '2026-05-31',
      })
    )

    expect(result).toMatchObject({
      success: true,
      summary: { expectedCount: 2, paidCount: 2, linkedMatches: 1, fallbackMatches: 1 },
      expected: expect.arrayContaining([
        expect.objectContaining({ ruleId: 'rule-linked', status: 'paid', fallbackMatched: false }),
        expect.objectContaining({
          ruleId: 'rule-fallback',
          status: 'paid',
          fallbackMatched: true,
          match: expect.objectContaining({ method: 'fallback_heuristic', fallback: true }),
        }),
      ]),
    })
    const paidReadSql = mockQuery.mock.calls[1][0] as string
    expect(paidReadSql).toContain("COALESCE(t.ledger_treatment, 'normal') = 'normal'")
    expect(paidReadSql).toContain("COALESCE(t.transaction_kind, 'standard') = 'standard'")
    expect(paidReadSql).toContain("IN ('pending', 'posted', 'cleared')")
    expect(
      result.expected.find((item: { ruleId: string }) => item.ruleId === 'rule-linked')
    ).toMatchObject({
      match: expect.objectContaining({ transactionId: 'tx-rent' }),
      status: 'paid',
    })
  })

  it('keeps ordinary pending recurring matches visible as unpaid', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'rule-pending',
          description: 'Pending utility',
          amount: 5000,
          type: 'expense',
          frequency: 'monthly',
          next_date: '2026-05-10',
          end_date: null,
          account_id: 'acct-1',
          category_id: null,
          notes: null,
          active: 1,
          currency: 'USD',
          account_name: 'Checking',
          account_currency: 'USD',
          category_name: null,
        },
      ])
      .mockReturnValueOnce([
        {
          id: 'tx-pending',
          recurring_rule_id: 'rule-pending',
          account_id: 'acct-1',
          type: 'expense',
          amount: 5000,
          currency: 'USD',
          description: 'Pending utility',
          date: '2026-05-10',
          status: 'pending',
          ledger_treatment: 'normal',
          reporting_treatment: 'normal',
          transaction_kind: 'standard',
          is_archived: 0,
        },
      ])

    const result = await getRecurringExpectedVsPaid.execute(
      getRecurringExpectedVsPaid.schema.parse({
        startDate: '2026-05-01',
        endDate: '2026-05-31',
        asOfDate: '2026-05-10',
      })
    )

    expect(result).toMatchObject({
      success: true,
      summary: { expectedCount: 1, paidCount: 0, unpaidCount: 1 },
      expected: [
        expect.objectContaining({
          ruleId: 'rule-pending',
          status: 'unpaid',
          match: expect.objectContaining({ transactionId: 'tx-pending', status: 'pending' }),
        }),
      ],
    })
  })

  it('allocates income to cashflow buckets with source transaction validation and audit', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'bucket-1',
          name: 'Rent',
          description: null,
          target_amount: 150000,
          balance: 10000,
          currency: 'USD',
          sort_order: 1,
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([
        {
          id: 'tx-income',
          account_id: 'acct-1',
          type: 'income',
          amount: 200000,
          currency: 'USD',
          description: 'Paycheck',
          date: '2026-05-01',
          status: 'posted',
          account_name: 'Checking',
          account_is_archived: 0,
        },
      ])
      .mockReturnValueOnce([{ total: 25000 }])
      .mockReturnValueOnce([
        {
          id: 'bucket-1',
          name: 'Rent',
          description: null,
          target_amount: 150000,
          balance: 10000,
          currency: 'USD',
          sort_order: 1,
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([
        {
          id: 'tx-income',
          account_id: 'acct-1',
          type: 'income',
          amount: 200000,
          currency: 'USD',
          description: 'Paycheck',
          date: '2026-05-01',
          status: 'posted',
          account_name: 'Checking',
          account_is_archived: 0,
        },
      ])
      .mockReturnValueOnce([{ total: 25000 }])

    const result = await allocateIncome.execute(
      allocateIncome.schema.parse({
        bucketId: 'bucket-1',
        transactionId: 'tx-income',
        amount: 50,
        allocationDate: '2026-05-02',
        source: 'paycheck-plan',
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'allocated',
      allocation: expect.objectContaining({
        bucketId: 'bucket-1',
        transactionId: 'tx-income',
        amount: 50,
      }),
      bucket: expect.objectContaining({ balance: 150 }),
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO cashflow_bucket_allocations'),
      ['tx_test_123', 'bucket-1', 'tx-income', 5000, 'USD', '2026-05-02', 'paycheck-plan', null]
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE cashflow_buckets SET balance = balance + $1'),
      [5000, 'bucket-1']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['cashflow_bucket_allocation', 'tx_test_123', 'allocate'])
    )
  })

  it('rechecks source income allocation limits inside the write transaction', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'bucket-1',
          name: 'Rent',
          description: null,
          target_amount: 150000,
          balance: 10000,
          currency: 'USD',
          sort_order: 1,
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([
        {
          id: 'tx-income',
          account_id: 'acct-1',
          type: 'income',
          amount: 10000,
          currency: 'USD',
          description: 'Paycheck',
          date: '2026-05-01',
          status: 'posted',
          account_name: 'Checking',
          account_is_archived: 0,
        },
      ])
      .mockReturnValueOnce([{ total: 0 }])
      .mockReturnValueOnce([
        {
          id: 'bucket-1',
          name: 'Rent',
          description: null,
          target_amount: 150000,
          balance: 10000,
          currency: 'USD',
          sort_order: 1,
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([
        {
          id: 'tx-income',
          account_id: 'acct-1',
          type: 'income',
          amount: 10000,
          currency: 'USD',
          description: 'Paycheck',
          date: '2026-05-01',
          status: 'posted',
          account_name: 'Checking',
          account_is_archived: 0,
        },
      ])
      .mockReturnValueOnce([{ total: 9000 }])

    const result = await allocateIncome.execute(
      allocateIncome.schema.parse({ bucketId: 'bucket-1', transactionId: 'tx-income', amount: 20 })
    )

    expect(result).toEqual({
      success: false,
      reason: 'source_transaction_overallocated',
      message: 'Source transaction tx-income has 10.00 USD remaining to allocate.',
      remainingAmount: 10,
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('previews and lists cashflow buckets without writes', async () => {
    mockQuery.mockReturnValueOnce([])

    const preview = await createBucket.execute(
      createBucket.schema.parse({ name: 'Taxes', targetAmount: 500, currency: 'USD', dryRun: true })
    )
    expect(preview).toMatchObject({
      success: true,
      action: 'created',
      dryRun: true,
      wouldCreate: expect.objectContaining({ name: 'Taxes', targetAmount: 500, balance: 0 }),
    })
    expect(mockExecute).not.toHaveBeenCalled()

    mockQuery.mockReset()
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'bucket-1',
          name: 'Taxes',
          description: null,
          target_amount: 50000,
          balance: 10000,
          currency: 'USD',
          sort_order: 0,
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([
        {
          bucket_id: 'bucket-1',
          allocation_count: 2,
          allocated_amount: 10000,
          last_allocation_date: '2026-05-01',
        },
      ])

    const listResult = await listBuckets.execute(listBuckets.schema.parse({}))
    expect(listResult).toMatchObject({
      success: true,
      buckets: [
        expect.objectContaining({
          name: 'Taxes',
          balance: 100,
          allocationSummary: expect.objectContaining({ count: 2, allocatedAmount: 100 }),
        }),
      ],
    })
  })

  it('queues, reviews, approves, and rejects category suggestions', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'cat-food', name: 'Food' }])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([])

    const queued = await suggestCategory.execute(
      suggestCategory.schema.parse({
        description: 'Coffee Shop',
        enqueue: true,
        categoryId: 'cat-food',
        confidence: 0.72,
        dryRun: true,
      })
    )
    expect(queued).toMatchObject({
      success: true,
      action: 'enqueued',
      dryRun: true,
      wouldEnqueue: expect.objectContaining({ suggestedCategoryId: 'cat-food', confidence: 0.72 }),
    })
    expect(mockExecute).not.toHaveBeenCalled()

    mockQuery.mockReset()
    mockQuery.mockReturnValueOnce([
      {
        id: 'suggestion-1',
        transaction_id: null,
        description: 'Coffee Shop',
        suggested_category_id: 'cat-food',
        suggested_subcategory_id: null,
        confidence: 0.72,
        status: 'pending',
        source: 'ai',
        note: null,
        created_at: '2026-05-01T00:00:00.000Z',
        reviewed_at: null,
        category_name: 'Food',
        subcategory_name: null,
      },
    ])

    const review = await reviewSuggestions.execute(reviewSuggestions.schema.parse({}))
    expect(review).toMatchObject({
      success: true,
      count: 1,
      suggestions: [expect.objectContaining({ id: 'suggestion-1', status: 'pending' })],
    })

    mockQuery.mockReset()
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'suggestion-1',
          transaction_id: null,
          description: 'Coffee Shop',
          suggested_category_id: 'cat-food',
          suggested_subcategory_id: null,
          confidence: 0.72,
          status: 'pending',
          source: 'ai',
          note: null,
          created_at: '2026-05-01T00:00:00.000Z',
          reviewed_at: null,
          category_name: 'Food',
          subcategory_name: null,
        },
      ])
      .mockReturnValueOnce([{ id: 'cat-food', name: 'Food' }])
      .mockReturnValueOnce([])

    const approved = await approveSuggestion.execute(
      approveSuggestion.schema.parse({ id: 'suggestion-1', createRule: true, source: 'reviewer' })
    )
    expect(approved).toMatchObject({
      success: true,
      action: 'approved',
      rule: { action: 'created' },
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE category_suggestions'),
      ['cat-food', null, 'reviewer', null, expect.any(String), 'suggestion-1']
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO category_rules'),
      ['tx_test_123', 'coffee shop', 'cat-food', null]
    )

    mockQuery.mockReset()
    mockExecute.mockReset()
    mockQuery.mockReturnValueOnce([
      {
        id: 'suggestion-2',
        transaction_id: null,
        description: 'Unknown shop',
        suggested_category_id: null,
        suggested_subcategory_id: null,
        confidence: 0.2,
        status: 'pending',
        source: null,
        note: null,
        created_at: '2026-05-01T00:00:00.000Z',
        reviewed_at: null,
        category_name: null,
        subcategory_name: null,
      },
    ])

    const rejected = await rejectSuggestion.execute(
      rejectSuggestion.schema.parse({ id: 'suggestion-2', note: 'too vague', dryRun: true })
    )
    expect(rejected).toMatchObject({
      success: true,
      action: 'rejected',
      dryRun: true,
      wouldReject: { after: expect.objectContaining({ status: 'rejected', note: 'too vague' }) },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects stale category suggestion approvals inside the write transaction', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'suggestion-1',
          transaction_id: null,
          description: 'Coffee Shop',
          suggested_category_id: 'cat-food',
          suggested_subcategory_id: null,
          confidence: 0.72,
          status: 'pending',
          source: 'ai',
          note: null,
          created_at: '2026-05-01T00:00:00.000Z',
          reviewed_at: null,
          category_name: 'Food',
          subcategory_name: null,
        },
      ])
      .mockReturnValueOnce([{ id: 'cat-food', name: 'Food' }])
      .mockReturnValueOnce([])
    mockExecute.mockReturnValueOnce({ rowsAffected: 0, lastInsertId: 0 })

    await expect(
      approveSuggestion.execute(approveSuggestion.schema.parse({ id: 'suggestion-1' }))
    ).rejects.toThrow(
      'Category suggestion suggestion-1 could not be approved because it was already reviewed.'
    )
  })

  it('validates queued category suggestion subcategory and transaction references', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'cat-food', name: 'Food' }])
      .mockReturnValueOnce([{ id: 'sub-travel', category_id: 'cat-travel', name: 'Flights' }])

    const mismatch = await suggestCategory.execute(
      suggestCategory.schema.parse({
        description: 'Coffee Shop',
        enqueue: true,
        categoryId: 'cat-food',
        subcategoryId: 'sub-travel',
        dryRun: true,
      })
    )

    expect(mismatch).toEqual({
      success: false,
      reason: 'subcategory_category_mismatch',
      message: 'Subcategory sub-travel belongs to category cat-travel, not cat-food.',
    })
    expect(mockQuery).toHaveBeenCalledTimes(2)
    expect(mockExecute).not.toHaveBeenCalled()

    mockQuery.mockReset()
    mockQuery.mockReturnValueOnce([{ id: 'cat-food', name: 'Food' }]).mockReturnValueOnce([])

    const missingTransaction = await suggestCategory.execute(
      suggestCategory.schema.parse({
        description: 'Coffee Shop',
        enqueue: true,
        categoryId: 'cat-food',
        transactionId: 'tx-missing',
        dryRun: true,
      })
    )

    expect(missingTransaction).toEqual({
      success: false,
      reason: 'transaction_not_found',
      message: 'Transaction tx-missing not found.',
    })
    expect(mockQuery).toHaveBeenCalledTimes(2)
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('previews subscription creation with account and category resolution', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([{ id: 'cat-streaming', name: 'Streaming' }])

    const result = await createSubscription.execute(
      createSubscription.schema.parse({
        name: 'Netflix',
        amount: 15.99,
        nextBillingDate: '2026-06-01',
        accountId: 'acct-1',
        categoryId: 'cat-streaming',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'created',
      dryRun: true,
      wouldCreate: expect.objectContaining({
        accountId: 'acct-1',
        categoryId: 'cat-streaming',
        amount: 15.99,
        currency: 'USD',
      }),
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('creates subscriptions with dryRun false on actual writes', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([{ id: 'cat-streaming', name: 'Streaming' }])

    const result = await createSubscription.execute(
      createSubscription.schema.parse({
        name: 'Netflix',
        amount: 15.99,
        nextBillingDate: '2026-06-01',
        accountId: 'acct-1',
        categoryId: 'cat-streaming',
      })
    )

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO subscriptions'),
      expect.arrayContaining(['tx_test_123', 'acct-1', 'cat-streaming', 'Netflix', 1599])
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['subscription', 'tx_test_123', 'create'])
    )
    expect(result).toMatchObject({
      success: true,
      action: 'created',
      dryRun: false,
      subscription: { accountId: 'acct-1', categoryId: 'cat-streaming', amount: 15.99 },
    })
  })

  it('previews subscription creation from transaction defaults', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'tx-sub-source',
          account_id: 'acct-1',
          category_id: 'cat-streaming',
          type: 'expense',
          amount: 1599,
          currency: 'USD',
          description: 'Netflix',
          notes: 'family plan',
          date: '2026-05-01',
        },
      ])
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])

    const result = await createSubscriptionFromTransaction.execute(
      createSubscriptionFromTransaction.schema.parse({
        transactionId: 'tx-sub-source',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'created',
      dryRun: true,
      wouldLinkTransactionId: 'tx-sub-source',
      sourceTransaction: {
        id: 'tx-sub-source',
        amount: 15.99,
        amountCentavos: 1599,
      },
      wouldCreateSubscription: {
        accountId: 'acct-1',
        categoryId: 'cat-streaming',
        name: 'Netflix',
        amount: 15.99,
        amountCentavos: 1599,
        currency: 'USD',
        billingCycle: 'monthly',
        nextBillingDate: '2026-06-01',
        notes: 'family plan',
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('creates subscriptions from transactions with audit provenance', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'tx-sub-source',
          account_id: 'acct-1',
          category_id: 'cat-old',
          type: 'expense',
          amount: 999,
          currency: 'USD',
          description: 'Old description',
          notes: null,
          date: '2026-05-01',
        },
      ])
      .mockReturnValueOnce([{ id: 'acct-2', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([{ id: 'cat-streaming', name: 'Streaming' }])

    const result = await createSubscriptionFromTransaction.execute(
      createSubscriptionFromTransaction.schema.parse({
        transactionId: 'tx-sub-source',
        name: 'Streaming plan',
        amount: 12.99,
        billingCycle: 'yearly',
        nextDate: '2027-05-01',
        accountId: 'acct-2',
        categoryId: 'cat-streaming',
        source: 'mcp',
        note: 'Created from existing payment',
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'created',
      dryRun: false,
      linkedTransactionId: 'tx-sub-source',
      subscription: {
        accountId: 'acct-2',
        categoryId: 'cat-streaming',
        name: 'Streaming plan',
        amount: 12.99,
        amountCentavos: 1299,
        billingCycle: 'yearly',
        nextBillingDate: '2027-05-01',
      },
    })
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO subscriptions'),
      expect.arrayContaining([
        'tx_test_123',
        'acct-2',
        'cat-streaming',
        'Streaming plan',
        1299,
        'USD',
        'yearly',
        '2027-05-01',
      ])
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining([
        'subscription',
        'tx_test_123',
        'create-from-transaction',
        'mcp',
        'Created from existing payment',
      ])
    )
    expect(mockTransaction).toHaveBeenCalledTimes(1)
  })

  it('validates subscription-from-transaction overrides and rejects transfers', async () => {
    const conflictingDate = await createSubscriptionFromTransaction.execute(
      createSubscriptionFromTransaction.schema.parse({
        transactionId: 'tx-sub-source',
        nextDate: '2026-06-01',
        nextBillingDate: '2026-07-01',
        dryRun: true,
      })
    )

    expect(conflictingDate).toEqual({
      success: false,
      reason: 'conflicting_next_billing_date',
      message: 'Use either nextDate or nextBillingDate, not both with different values.',
    })
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockExecute).not.toHaveBeenCalled()

    mockQuery.mockReturnValueOnce([
      {
        id: 'tx-transfer-source',
        account_id: 'acct-1',
        category_id: null,
        type: 'transfer',
        amount: 5000,
        currency: 'USD',
        description: 'Move cash',
        notes: null,
        date: '2026-05-01',
      },
    ])

    const transferResult = await createSubscriptionFromTransaction.execute(
      createSubscriptionFromTransaction.schema.parse({
        transactionId: 'tx-transfer-source',
        dryRun: true,
      })
    )

    expect(transferResult).toEqual({
      success: false,
      reason: 'subscription_transaction_type_unsupported',
      message: 'Transfer transactions cannot be converted into subscriptions.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('resolves account aliases and category names for subscription-from-transaction dry-runs', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-sub-source',
            account_id: 'acct-source',
            category_id: 'cat-old',
            type: 'expense',
            amount: 1599,
            currency: 'USD',
            description: 'Streaming Service',
            notes: 'existing transaction note',
            date: '2026-05-01',
          },
        ]
      }
      if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') {
        return [{ value: JSON.stringify({ subscriptions: 'acct-subscriptions' }) }]
      }
      if (sql.includes('FROM accounts WHERE id = $1') && params?.[0] === 'acct-subscriptions') {
        return [{ id: 'acct-subscriptions', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM categories WHERE LOWER(name) = LOWER($1)')) {
        return [{ id: 'cat-media', name: 'Media' }]
      }
      return []
    })

    const result = await createSubscriptionFromTransaction.execute(
      createSubscriptionFromTransaction.schema.parse({
        transactionId: 'tx-sub-source',
        account: 'subscriptions',
        category: 'Media',
        notes: 'shared household plan',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      wouldCreateSubscription: {
        accountId: 'acct-subscriptions',
        categoryId: 'cat-media',
        name: 'Streaming Service',
        notes: 'shared household plan',
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('updates and deletes subscriptions with action metadata', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'sub-1',
          account_id: 'acct-1',
          category_id: null,
          name: 'Old plan',
          amount: 999,
          currency: 'USD',
          billing_cycle: 'monthly',
          next_billing_date: '2026-06-01',
          icon: null,
          color: null,
          url: null,
          notes: 'old',
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([
        {
          id: 'sub-1',
          account_id: 'acct-1',
          category_id: null,
          name: 'New plan',
          amount: 1299,
          currency: 'USD',
          billing_cycle: 'monthly',
          next_billing_date: '2026-06-01',
          icon: null,
          color: null,
          url: null,
          notes: null,
          is_active: 1,
        },
      ])

    const updateResult = await updateSubscription.execute(
      updateSubscription.schema.parse({ subscriptionId: 'sub-1', name: 'New plan', amount: 12.99 })
    )
    const deleteResult = await deleteSubscription.execute(
      deleteSubscription.schema.parse({ subscriptionId: 'sub-1', dryRun: true })
    )

    expect(updateResult).toMatchObject({ success: true, action: 'updated', changed: true })
    expect(deleteResult).toMatchObject({ success: true, action: 'would_delete', dryRun: true })
    expect(mockExecute).toHaveBeenCalledWith(expect.stringContaining('UPDATE subscriptions SET'), [
      'New plan',
      1299,
      'sub-1',
    ])
  })

  it('reports no-op subscription dry-runs as unchanged', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'sub-1',
          account_id: 'acct-1',
          category_id: null,
          name: 'Plan',
          amount: 999,
          currency: 'USD',
          billing_cycle: 'monthly',
          next_billing_date: '2026-06-01',
          icon: null,
          color: null,
          url: null,
          notes: null,
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])

    const result = await updateSubscription.execute(
      updateSubscription.schema.parse({ subscriptionId: 'sub-1', dryRun: true })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'updated',
      dryRun: true,
      changed: false,
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('validates retained subscription account currency on updates', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'sub-1',
          account_id: 'acct-1',
          category_id: null,
          name: 'Plan',
          amount: 999,
          currency: 'USD',
          billing_cycle: 'monthly',
          next_billing_date: '2026-06-01',
          icon: null,
          color: null,
          url: null,
          notes: null,
          is_active: 1,
        },
      ])
      .mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])

    const result = await updateSubscription.execute(
      updateSubscription.schema.parse({ subscriptionId: 'sub-1', currency: 'EUR', dryRun: true })
    )

    expect(result).toEqual({
      success: false,
      reason: 'subscription_currency_mismatch',
      message:
        'Subscription currency EUR does not match linked account currency USD. Use an account with matching currency or omit the account link.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('stores finance profile preferences as stable JSON and reports setup presence', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("FROM settings WHERE key = 'main_currency'")) return []
      if (sql.includes('FROM settings') && params?.[0] === 'finance_profile') {
        return [{ value: JSON.stringify({ currency: 'USD' }) }]
      }
      if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') {
        return [{ value: '{}' }]
      }
      if (sql.includes('COUNT(*) as count FROM accounts')) return [{ count: 1 }]
      if (sql.includes('COUNT(*) as count FROM categories')) return [{ count: 1 }]
      return [{ count: 0 }]
    })

    const profileResult = await financeProfile.execute(
      financeProfile.schema.parse({ action: 'set', profile: { risk: 'low' } })
    )
    const statusResult = await setupStatus.execute(setupStatus.schema.parse({}))

    expect(profileResult).toMatchObject({
      success: true,
      action: 'updated',
      profile: { currency: 'USD', risk: 'low' },
    })
    expect(mockExecute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO settings'), [
      'finance_profile',
      '{"currency":"USD","risk":"low"}',
    ])
    expect(statusResult.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'finance_profile', ok: true, count: 1 }),
        expect.objectContaining({ key: 'main_currency', ok: false, required: true }),
      ])
    )
  })

  it('redacts sensitive finance profile fields on request', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM settings') && params?.[0] === 'finance_profile') {
        return [
          {
            value: JSON.stringify({
              preferences: { language: 'en' },
              notes: 'Private household details',
              source: 'personal-import',
            }),
          },
        ]
      }
      return []
    })

    const result = await financeProfile.execute(
      financeProfile.schema.parse({ action: 'get', redacted: true })
    )

    expect(result).toMatchObject({
      success: true,
      profile: {
        notes: '[REDACTED]',
        preferences: { language: 'en' },
        source: '[REDACTED]',
      },
    })
  })

  it('creates backup and restore tool responses through shared database helpers', async () => {
    const backup = {
      path: '/tmp/shikin-backups/shikin-20260507T120000000Z.db',
      createdAt: '2026-05-07T12:00:00.000Z',
      sizeBytes: 4096,
      totalPages: 1,
      remainingPages: 0,
      sourcePath: '/tmp/shikin.db',
      kind: 'manual' as const,
    }
    mockBackupDatabase.mockResolvedValueOnce(backup)
    const previewRestore = {
      sourcePath: backup.path,
      validatedAt: '2026-05-07T12:02:00.000Z',
      backupValidated: true as const,
      wouldRestore: true as const,
      wouldCreateRollback: true,
      requiresApply: true as const,
      applyPreconditionsChecked: false as const,
      applyMayStillFailReasons: [],
      sizeBytes: 4096,
      dryRun: true as const,
      integrityCheck: 'ok',
      foreignKeyViolations: 0,
    }
    const appliedRestore = {
      sourcePath: backup.path,
      restoredAt: '2026-05-07T12:01:00.000Z',
      rollbackPath: '/tmp/shikin-backups/rollback-shikin-20260507T120100000Z.db',
      sizeBytes: 4096,
      dryRun: false as const,
      integrityCheck: 'ok',
      foreignKeyViolations: 0,
    }
    mockRestoreDatabase.mockResolvedValueOnce(previewRestore).mockResolvedValueOnce(appliedRestore)

    const backupResult = await backupDatabaseTool.execute(backupDatabaseTool.schema.parse({}))
    const previewResult = await restoreDatabaseTool.execute(
      restoreDatabaseTool.schema.parse({ file: backup.path })
    )
    const applyResult = await restoreDatabaseTool.execute(
      restoreDatabaseTool.schema.parse({ file: backup.path, apply: true })
    )
    const dryRunFalseResult = await restoreDatabaseTool.execute(
      restoreDatabaseTool.schema.parse({ file: backup.path, dryRun: false })
    )

    expect(backupResult).toMatchObject({ success: true, path: backup.path, backup })
    expect(mockBackupDatabase).toHaveBeenCalledTimes(1)
    expect(mockRestoreDatabase).toHaveBeenNthCalledWith(1, {
      sourcePath: backup.path,
      dryRun: true,
    })
    expect(mockRestoreDatabase).toHaveBeenNthCalledWith(2, {
      sourcePath: backup.path,
      dryRun: false,
    })
    expect(previewResult).toMatchObject({
      success: true,
      dryRun: true,
      requiresApply: true,
      sourcePath: backup.path,
      restore: { validatedAt: '2026-05-07T12:02:00.000Z' },
    })
    expect(previewResult).not.toHaveProperty('rollbackPath')
    expect(applyResult).toMatchObject({
      success: true,
      dryRun: false,
      rollbackPath: '/tmp/shikin-backups/rollback-shikin-20260507T120100000Z.db',
    })
    expect(dryRunFalseResult).toEqual({
      success: false,
      reason: 'apply_required',
      message: expect.stringContaining('dryRun:false does not apply'),
    })
    expect(mockRestoreDatabase).toHaveBeenCalledTimes(2)
  })

  it('reports stale balance snapshots, recent backups, and automation context readiness', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-backup-status-'))
    const backupPath = join(dir, 'shikin-recent.db')
    writeFileSync(backupPath, 'sqlite backup placeholder', 'utf8')

    try {
      mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
        if (sql.includes("FROM settings WHERE key = 'main_currency'")) return [{ value: 'USD' }]
        if (
          sql.includes('sqlite_master') &&
          ['account_balance_history', 'goals', 'investments', 'stock_prices'].includes(
            String(params?.[0])
          )
        ) {
          return [{ count: 1 }]
        }
        if (sql.includes('PRAGMA table_info(goals)')) {
          return [
            'id',
            'name',
            'target_amount',
            'current_amount',
            'deadline',
            'account_id',
            'icon',
            'color',
            'notes',
            'created_at',
            'updated_at',
          ].map((name) => ({ name }))
        }
        if (sql.includes('PRAGMA table_info(investments)')) {
          return [
            'id',
            'account_id',
            'symbol',
            'name',
            'type',
            'shares',
            'avg_cost_basis',
            'currency',
            'notes',
            'created_at',
            'updated_at',
          ].map((name) => ({ name }))
        }
        if (sql.includes('PRAGMA table_info(stock_prices)')) {
          return ['id', 'symbol', 'price', 'currency', 'date', 'created_at'].map((name) => ({
            name,
          }))
        }
        if (sql.includes('PRAGMA table_info(account_balance_history)')) {
          return ['id', 'account_id', 'date', 'balance'].map((name) => ({ name }))
        }
        if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') {
          return [{ value: JSON.stringify({ checking: 'acct-1' }) }]
        }
        if (sql.includes('FROM settings') && params?.[0] === 'finance_profile') {
          return [{ value: JSON.stringify({ currency: 'USD' }) }]
        }
        if (sql.includes('FROM settings') && params?.[0] === 'database_backups') {
          return [
            {
              value: JSON.stringify({
                lastBackup: {
                  path: backupPath,
                  createdAt: dayjs().subtract(1, 'day').toISOString(),
                },
              }),
            },
          ]
        }
        if (sql.includes('NOT EXISTS') && sql.includes('account_balance_history')) {
          return [{ count: 1 }]
        }
        if (sql.includes('SELECT MAX(h.date)') && sql.includes('< $1')) {
          return [{ count: 2 }]
        }
        if (sql.includes('SELECT MAX(date) as latestDate')) {
          return [{ latestDate: dayjs().subtract(45, 'day').format('YYYY-MM-DD') }]
        }
        if (sql.includes('COUNT(*) as count FROM accounts')) return [{ count: 3 }]
        if (sql.includes('COUNT(*) as count FROM categories')) return [{ count: 10 }]
        if (sql.includes('COUNT(*) as count FROM goals')) return [{ count: 2 }]
        if (sql.includes("type = 'credit_card'") && sql.includes('balance < 0')) {
          return [{ count: 1 }]
        }
        if (sql.includes('COUNT(*) as count FROM investments')) return [{ count: 3 }]
        return [{ count: 0 }]
      })

      const result = await setupStatus.execute(setupStatus.schema.parse({}))

      expect(result.checks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'balance_snapshots',
            ok: false,
            count: 3,
            details: expect.objectContaining({ missing: 1, stale: 2 }),
          }),
          expect.objectContaining({
            key: 'goals',
            ok: true,
            count: 2,
            details: expect.objectContaining({
              available: true,
              availableTools: expect.arrayContaining(['get-goal-status']),
            }),
          }),
          expect.objectContaining({
            key: 'debt_support',
            ok: true,
            count: 1,
            details: expect.objectContaining({
              available: true,
              availableTools: ['get-debt-payoff-plan'],
            }),
          }),
          expect.objectContaining({
            key: 'investment_support',
            ok: true,
            count: 3,
            details: expect.objectContaining({
              available: true,
              availableTools: expect.arrayContaining([
                'manage-investment',
                'generate-portfolio-review',
              ]),
            }),
          }),
          expect.objectContaining({ key: 'recent_backup', ok: true, count: 1 }),
          expect.objectContaining({ key: 'automation_context_readiness', ok: true, count: 1 }),
        ])
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not report goal or investment support as available for partial tables', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('sqlite_master') && ['goals', 'investments'].includes(String(params?.[0]))) {
        return [{ count: 1 }]
      }
      if (sql.includes('PRAGMA table_info(goals)')) return [{ name: 'id' }]
      if (sql.includes('PRAGMA table_info(investments)')) return [{ name: 'id' }]
      if (sql.includes('PRAGMA table_info(stock_prices)')) return []
      if (sql.includes('FROM settings')) return []
      if (sql.includes('SELECT MAX(date) as latestDate')) return [{ latestDate: null }]
      return [{ count: 0 }]
    })

    const result = await setupStatus.execute(setupStatus.schema.parse({}))

    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'goals',
          ok: false,
          details: expect.objectContaining({ available: false, availableTools: [] }),
        }),
        expect.objectContaining({
          key: 'investment_support',
          ok: false,
          details: expect.objectContaining({ available: false, availableTools: [] }),
        }),
      ])
    )
  })

  it('degrades setup-status optional tables instead of throwing when they are absent', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('sqlite_master')) return [{ count: 0 }]
      if (sql.includes('FROM settings')) return []
      if (sql.includes('COUNT(*) as count FROM accounts')) return [{ count: 1 }]
      if (sql.includes('COUNT(*) as count FROM categories')) return [{ count: 1 }]
      if (sql.includes('COUNT(*) as count FROM transactions')) return [{ count: 0 }]
      if (sql.includes("type = 'credit_card'")) return [{ count: 0 }]
      return []
    })

    const result = await setupStatus.execute(setupStatus.schema.parse({}))

    expect(result.success).toBe(true)
    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'budgets',
          ok: false,
          count: 0,
          details: { available: false },
        }),
        expect.objectContaining({
          key: 'recurring_rules',
          ok: false,
          count: 0,
          details: { available: false },
        }),
        expect.objectContaining({
          key: 'subscriptions',
          ok: false,
          count: 0,
          details: { available: false },
        }),
      ])
    )
  })

  it('lists audit entries with parsed JSON and redaction controls', async () => {
    const auditRow = {
      id: 'audit-1',
      entity: 'transaction',
      entity_id: 'tx-1',
      action: 'update',
      before_json: JSON.stringify({
        transaction: {
          id: 'tx-1',
          accountId: 'acct-1',
          amount: 450,
          description: 'Coffee shop',
          merchant: 'Downtown Cafe',
          notes: 'receipt attached',
        },
      }),
      after_json: JSON.stringify({
        transaction: {
          id: 'tx-1',
          accountId: 'acct-1',
          amount: 500,
          description: 'Coffee shop corrected',
          payee: 'Downtown Cafe',
          status: 'posted',
        },
      }),
      source: 'csv-import',
      note: 'manual correction requested by user',
      created_at: '2026-05-07T12:00:00.000Z',
    }
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM audit_log')) return [auditRow]
      return []
    })

    const unredacted = await auditList.execute(
      auditList.schema.parse({ entity: 'transaction', limit: 5 })
    )
    const redacted = await auditList.execute(
      auditList.schema.parse({ entity: 'transaction', limit: 5, redacted: true })
    )

    expect(unredacted).toMatchObject({
      success: true,
      redacted: false,
      count: 1,
      rows: [
        {
          id: 'audit-1',
          entity: 'transaction',
          entityId: 'tx-1',
          action: 'update',
          before: {
            transaction: {
              id: 'tx-1',
              accountId: 'acct-1',
              amount: 450,
              description: 'Coffee shop',
              notes: 'receipt attached',
            },
          },
          after: {
            transaction: {
              amount: 500,
              description: 'Coffee shop corrected',
              payee: 'Downtown Cafe',
              status: 'posted',
            },
          },
          source: 'csv-import',
          note: 'manual correction requested by user',
          createdAt: '2026-05-07T12:00:00.000Z',
        },
      ],
    })
    expect(redacted.rows[0]).toMatchObject({
      before: {
        transaction: {
          id: 'tx-1',
          accountId: 'acct-1',
          amount: 450,
          description: '[REDACTED]',
          merchant: '[REDACTED]',
          notes: '[REDACTED]',
        },
      },
      after: {
        transaction: {
          id: 'tx-1',
          accountId: 'acct-1',
          amount: 500,
          description: '[REDACTED]',
          payee: '[REDACTED]',
          status: 'posted',
        },
      },
      source: '[REDACTED]',
      note: '[REDACTED]',
    })
  })

  it('returns a stable not-found response for missing audit entries', async () => {
    mockQuery.mockReturnValueOnce([])

    const result = await auditShow.execute(auditShow.schema.parse({ id: 'audit-missing' }))

    expect(result).toEqual({
      success: false,
      reason: 'audit_entry_not_found',
      code: 'AUDIT_ENTRY_NOT_FOUND',
      message: 'Audit entry audit-missing not found.',
    })
  })

  it('previews undo for transaction creates without applying', async () => {
    const auditRow = {
      id: 'audit-create-tx',
      entity: 'transaction',
      entity_id: 'tx-undo',
      action: 'create',
      before_json: null,
      after_json: JSON.stringify({
        transaction: {
          id: 'tx-undo',
          accountId: 'acct-1',
          categoryId: 'cat-food',
          transferToAccountId: null,
          type: 'expense',
          amountCentavos: 1000,
          currency: 'USD',
          description: 'Lunch',
          notes: null,
          status: 'posted',
          source: 'mcp',
          note: 'created by workflow',
          recurringRuleId: null,
          tags: ['Food'],
          isPlaceholder: false,
          placeholderStatus: null,
          resolvedAt: null,
          resolvedByTransactionId: null,
          placeholderReason: null,
          placeholderParentTransactionId: null,
          date: '2026-05-18',
        },
      }),
      source: 'mcp',
      note: 'created by workflow',
      created_at: '2026-05-18T10:00:00.000Z',
    }
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('FROM audit_log') && sql.includes('rowid >')) return []
      if (sql.includes('FROM audit_log')) return [auditRow]
      if (sql.includes('FROM transactions') && sql.includes('WHERE id = $1'))
        return [
          {
            id: 'tx-undo',
            account_id: 'acct-1',
            category_id: 'cat-food',
            transfer_to_account_id: null,
            type: 'expense',
            amount: 1000,
            currency: 'USD',
            description: 'Lunch',
            notes: null,
            status: 'posted',
            source: 'mcp',
            note: 'created by workflow',
            recurring_rule_id: null,
            tags: '["Food"]',
            is_placeholder: 0,
            placeholder_status: null,
            resolved_at: null,
            resolved_by_transaction_id: null,
            placeholder_reason: null,
            placeholder_parent_transaction_id: null,
            date: '2026-05-18',
            ledger_treatment: 'normal',
            reporting_treatment: 'normal',
            transaction_kind: 'standard',
            staging_batch_id: null,
            reconciliation_id: null,
            matched_transaction_id: null,
            is_archived: 0,
          },
        ]
      if (sql.includes('FROM accounts') && sql.includes('WHERE id IN')) {
        return [{ id: 'acct-1', name: 'Checking', balance: 4000 }]
      }
      return []
    })

    const result = await undo.execute(undo.schema.parse({ auditId: 'audit-create-tx' }))

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      requiresApply: true,
      wouldUndo: {
        entity: 'transaction',
        entityId: 'tx-undo',
        action: 'create',
        inverseAction: 'delete',
        beforeUndo: expect.objectContaining({ id: 'tx-undo', amount: 10 }),
        afterUndo: null,
        balanceImpact: {
          affectsBalances: true,
          accounts: [
            expect.objectContaining({
              accountId: 'acct-1',
              accountName: 'Checking',
              previousBalance: 40,
              newBalance: 50,
              delta: 10,
              deltaCentavos: 1000,
            }),
          ],
        },
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
    expect(mockTransaction).not.toHaveBeenCalled()
  })

  it('applies undo for transaction creates with balance reversal and audit trail', async () => {
    const auditRow = {
      id: 'audit-create-tx',
      entity: 'transaction',
      entity_id: 'tx-undo',
      action: 'create',
      before_json: null,
      after_json: JSON.stringify({
        transaction: {
          id: 'tx-undo',
          accountId: 'acct-1',
          categoryId: null,
          transferToAccountId: null,
          type: 'expense',
          amountCentavos: 1000,
          currency: 'USD',
          description: 'Lunch',
          notes: null,
          status: 'posted',
          source: 'mcp',
          note: 'created by workflow',
          recurringRuleId: null,
          tags: [],
          isPlaceholder: false,
          placeholderStatus: null,
          resolvedAt: null,
          resolvedByTransactionId: null,
          placeholderReason: null,
          placeholderParentTransactionId: null,
          date: '2026-05-18',
        },
      }),
      source: 'mcp',
      note: 'created by workflow',
      created_at: '2026-05-18T10:00:00.000Z',
    }
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('FROM audit_log') && sql.includes('rowid >')) return []
      if (sql.includes('FROM audit_log')) return [auditRow]
      if (sql.includes('FROM transactions') && sql.includes('WHERE id = $1'))
        return [
          {
            id: 'tx-undo',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            type: 'expense',
            amount: 1000,
            currency: 'USD',
            description: 'Lunch',
            notes: null,
            status: 'posted',
            source: 'mcp',
            note: 'created by workflow',
            recurring_rule_id: null,
            tags: '[]',
            is_placeholder: 0,
            placeholder_status: null,
            resolved_at: null,
            resolved_by_transaction_id: null,
            placeholder_reason: null,
            placeholder_parent_transaction_id: null,
            date: '2026-05-18',
            ledger_treatment: 'normal',
            reporting_treatment: 'normal',
            transaction_kind: 'standard',
            staging_batch_id: null,
            reconciliation_id: null,
            matched_transaction_id: null,
            is_archived: 0,
          },
        ]
      if (sql.includes('FROM accounts') && sql.includes('WHERE id IN')) {
        return [{ id: 'acct-1', name: 'Checking', balance: 4000 }]
      }
      return []
    })

    const result = await undo.execute(
      undo.schema.parse({
        auditId: 'audit-create-tx',
        apply: true,
        source: 'mcp',
        note: 'rollback lunch',
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      undone: {
        entity: 'transaction',
        entityId: 'tx-undo',
        inverseAction: 'delete',
        afterUndo: null,
        balanceImpact: {
          affectsBalances: true,
          accounts: [expect.objectContaining({ accountId: 'acct-1', deltaCentavos: 1000 })],
        },
      },
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(1, 'DELETE FROM transactions WHERE id = $1', [
      'tx-undo',
    ])
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [1000, 'acct-1']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['transaction', 'tx-undo', 'undo', 'mcp', 'rollback lunch'])
    )
  })

  it('selects undo candidates with source and command filters', async () => {
    const auditRow = {
      id: 'audit-create-tx',
      entity: 'transaction',
      entity_id: 'tx-undo',
      action: 'create',
      before_json: null,
      after_json: JSON.stringify({
        transaction: {
          id: 'tx-undo',
          accountId: 'acct-1',
          categoryId: null,
          transferToAccountId: null,
          type: 'expense',
          amountCentavos: 1000,
          currency: 'USD',
          description: 'Lunch',
          notes: null,
          status: 'posted',
          source: 'bank-import',
          note: null,
          recurringRuleId: null,
          tags: [],
          isPlaceholder: false,
          placeholderStatus: null,
          resolvedAt: null,
          resolvedByTransactionId: null,
          placeholderReason: null,
          placeholderParentTransactionId: null,
          date: '2026-05-18',
        },
      }),
      source: 'bank-import',
      note: null,
      created_at: '2026-05-18T10:00:00.000Z',
    }
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('FROM audit_log') && sql.includes('rowid >')) return []
      if (sql.includes('FROM audit_log')) return [auditRow]
      if (sql.includes('FROM transactions') && sql.includes('WHERE id = $1'))
        return [
          {
            id: 'tx-undo',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            type: 'expense',
            amount: 1000,
            currency: 'USD',
            description: 'Lunch',
            notes: null,
            status: 'posted',
            source: 'bank-import',
            note: null,
            recurring_rule_id: null,
            tags: '[]',
            is_placeholder: 0,
            placeholder_status: null,
            resolved_at: null,
            resolved_by_transaction_id: null,
            placeholder_reason: null,
            placeholder_parent_transaction_id: null,
            date: '2026-05-18',
            ledger_treatment: 'normal',
            reporting_treatment: 'normal',
            transaction_kind: 'standard',
            staging_batch_id: null,
            reconciliation_id: null,
            matched_transaction_id: null,
            is_archived: 0,
          },
        ]
      if (sql.includes('FROM accounts') && sql.includes('WHERE id IN')) {
        return [{ id: 'acct-1', name: 'Checking', balance: 4000 }]
      }
      return []
    })

    const result = await undo.execute(
      undo.schema.parse({ last: true, source: 'bank-import', command: 'create' })
    )

    const candidateQuery = mockQuery.mock.calls.find(
      ([sql]) =>
        typeof sql === 'string' && sql.includes('FROM audit_log') && !sql.includes('rowid >')
    )
    expect(candidateQuery?.[0]).toContain('source = $1')
    expect(candidateQuery?.[0]).toContain('action = $2')
    expect(candidateQuery?.[1]).toEqual(['bank-import', 'create', 1])
    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      wouldUndo: expect.objectContaining({ entityId: 'tx-undo', inverseAction: 'delete' }),
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('blocks undo when later dependent writes exist', async () => {
    const auditRow = {
      id: 'audit-create-tx',
      entity: 'transaction',
      entity_id: 'tx-undo',
      action: 'create',
      before_json: null,
      after_json: JSON.stringify({
        transaction: {
          id: 'tx-undo',
          accountId: 'acct-1',
          categoryId: null,
          transferToAccountId: null,
          type: 'expense',
          amountCentavos: 1000,
          currency: 'USD',
          description: 'Lunch',
          notes: null,
          status: 'posted',
          source: null,
          note: null,
          recurringRuleId: null,
          tags: [],
          isPlaceholder: false,
          placeholderStatus: null,
          resolvedAt: null,
          resolvedByTransactionId: null,
          placeholderReason: null,
          placeholderParentTransactionId: null,
          date: '2026-05-18',
        },
      }),
      source: 'mcp',
      note: null,
      created_at: '2026-05-18T10:00:00.000Z',
    }
    const dependentRow = {
      ...auditRow,
      id: 'audit-update-tx',
      action: 'update',
      created_at: '2026-05-18T10:05:00.000Z',
    }
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('FROM audit_log') && sql.includes('rowid >')) return [dependentRow]
      if (sql.includes('FROM audit_log')) return [auditRow]
      if (sql.includes('FROM transactions') && sql.includes('WHERE id = $1'))
        return [
          {
            id: 'tx-undo',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            type: 'expense',
            amount: 1000,
            currency: 'USD',
            description: 'Lunch',
            notes: null,
            status: 'posted',
            source: null,
            note: null,
            recurring_rule_id: null,
            tags: '[]',
            is_placeholder: 0,
            placeholder_status: null,
            resolved_at: null,
            resolved_by_transaction_id: null,
            placeholder_reason: null,
            placeholder_parent_transaction_id: null,
            date: '2026-05-18',
            ledger_treatment: 'normal',
            reporting_treatment: 'normal',
            transaction_kind: 'standard',
            staging_batch_id: null,
            reconciliation_id: null,
            matched_transaction_id: null,
            is_archived: 0,
          },
        ]
      if (sql.includes('FROM accounts') && sql.includes('WHERE id IN')) {
        return [{ id: 'acct-1', name: 'Checking', balance: 4000 }]
      }
      return []
    })

    const result = await undo.execute(
      undo.schema.parse({ auditId: 'audit-create-tx', apply: true })
    )

    expect(result).toMatchObject({
      success: false,
      reason: 'dependent_writes_exist',
      dependentWrites: [expect.objectContaining({ id: 'audit-update-tx', action: 'update' })],
      wouldUndo: expect.objectContaining({ inverseAction: 'delete' }),
    })
    expect(mockExecute).not.toHaveBeenCalled()
    expect(mockTransaction).not.toHaveBeenCalled()
  })

  it('applies undo for statement updates and writes audit metadata', async () => {
    const beforeStatement = {
      statement: {
        id: 'stmt-1',
        accountId: 'cc-1',
        statementStartDate: '2026-04-01',
        statementEndDate: '2026-04-30',
        dueDate: '2026-05-10',
        statementBalanceCentavos: 50000,
        minimumPaymentCentavos: 2500,
        paidAmountCentavos: 10000,
        currency: 'USD',
        status: 'partial',
        source: 'bank-import',
        note: 'before correction',
      },
    }
    const afterStatement = {
      statement: {
        ...beforeStatement.statement,
        paidAmountCentavos: 20000,
        status: 'partial',
        note: 'after correction',
      },
    }
    const auditRow = {
      id: 'audit-stmt-update',
      entity: 'credit_card_statement',
      entity_id: 'stmt-1',
      action: 'update',
      before_json: JSON.stringify(beforeStatement),
      after_json: JSON.stringify(afterStatement),
      source: 'mcp',
      note: 'payment correction',
      created_at: '2026-05-18T10:00:00.000Z',
    }
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM audit_log') && sql.includes('rowid >')) return []
      if (sql.includes('FROM audit_log')) return [auditRow]
      if (sql.includes('FROM accounts'))
        return [
          { currency: 'USD', type: 'credit_card', is_archived: 0, account_mode: 'transactional' },
        ]
      if (sql.includes('FROM credit_card_statements') && sql.includes('WHERE id = $1')) {
        return [
          {
            id: 'stmt-1',
            account_id: 'cc-1',
            statement_start_date: '2026-04-01',
            statement_end_date: '2026-04-30',
            due_date: '2026-05-10',
            statement_balance: 50000,
            minimum_payment: 2500,
            paid_amount: 20000,
            currency: 'USD',
            status: 'partial',
            source: 'bank-import',
            note: 'after correction',
          },
        ]
      }
      return []
    })

    const result = await undo.execute(
      undo.schema.parse({
        auditId: 'audit-stmt-update',
        apply: true,
        source: 'mcp',
        note: 'rollback',
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      undone: {
        entity: 'credit_card_statement',
        entityId: 'stmt-1',
        action: 'update',
        inverseAction: 'update',
        afterUndo: expect.objectContaining({ id: 'stmt-1', paidAmountCentavos: 10000 }),
      },
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE credit_card_statements'),
      expect.arrayContaining(['cc-1', '2026-04-01', '2026-04-30', '2026-05-10', 50000, 2500, 10000])
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['tx_test_123', 'credit_card_statement', 'stmt-1', 'undo'])
    )
  })

  it('reports finance sanity findings with redaction', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('sqlite_master')) return [{ count: 1 }]
      if (sql.includes('PRAGMA table_info(credit_card_statements)')) {
        return ['id', 'account_id', 'due_date', 'statement_balance', 'paid_amount'].map((name) => ({
          name,
        }))
      }
      if (sql.includes('PRAGMA table_info(transactions)')) {
        return ['is_placeholder', 'placeholder_status'].map((name) => ({ name }))
      }
      if (sql.includes('PRAGMA table_info(subscriptions)')) {
        return ['id', 'name', 'amount', 'currency', 'next_billing_date', 'is_active'].map(
          (name) => ({ name })
        )
      }
      if (sql.includes('PRAGMA table_info(recurring_rules)')) {
        return ['id', 'description', 'amount', 'type', 'next_date', 'active'].map((name) => ({
          name,
        }))
      }
      if (sql.includes('FROM credit_card_statements')) {
        return [
          {
            id: 'stmt-overdue',
            account_id: 'cc-1',
            statement_start_date: '2026-04-01',
            statement_end_date: '2026-04-30',
            due_date: '2026-05-10',
            statement_balance: 50000,
            minimum_payment: 2500,
            paid_amount: 10000,
            currency: 'USD',
            status: 'open',
            source: 'bank-import',
            note: null,
            account_name: 'Rewards Card',
          },
        ]
      }
      if (sql.includes('t.is_placeholder = 1')) {
        return [
          {
            id: 'ph-1',
            description: 'Unknown merchant',
            amount: 2345,
            currency: 'USD',
            date: '2026-05-17',
            account_id: 'acct-1',
            account_name: 'Checking',
            placeholder_reason: 'Pending bank import',
          },
        ]
      }
      if (
        sql.includes('FROM transactions t') &&
        sql.includes("t.type IN ('expense', 'income', 'transfer')")
      ) {
        return [
          {
            id: 'tx-1',
            account_id: 'acct-1',
            account_name: 'Checking',
            date: '2026-05-16',
            amount: 1200,
            currency: 'USD',
            type: 'expense',
            status: 'posted',
            transfer_to_account_id: null,
            description: 'Cafe',
          },
        ]
      }
      if (sql.includes('FROM transactions') && params?.length === 7 && params[0] === 'acct-1') {
        return []
      }
      if (sql.includes('FROM transactions') && params?.length === 9 && params[0] === 'acct-1') {
        return [
          {
            id: 'tx-2',
            account_id: 'acct-1',
            transfer_to_account_id: null,
            date: '2026-05-14',
            amount: 1200,
            currency: 'USD',
            type: 'expense',
            status: 'posted',
            description: 'Cafe',
          },
        ]
      }
      if (sql.includes('FROM subscriptions')) {
        return [
          {
            id: 'sub-1',
            account_id: 'acct-1',
            category_id: 'cat-1',
            name: 'Streaming',
            amount: 1299,
            currency: 'USD',
            billing_cycle: 'monthly',
            next_billing_date: '2026-05-25',
            url: null,
            notes: null,
            is_active: 1,
            account_name: 'Checking',
            category_name: 'Entertainment',
          },
        ]
      }
      if (sql.includes('FROM recurring_rules')) {
        return [
          {
            id: 'rr-1',
            description: 'Rent',
            amount: 150000,
            type: 'expense',
            next_date: '2026-05-17',
            account_id: 'acct-1',
            category_id: 'cat-rent',
            active: 1,
            currency: 'USD',
            account_name: 'Checking',
            category_name: 'Housing',
          },
        ]
      }
      if (sql.includes("type <> 'credit_card'") && sql.includes('balance < 0')) {
        return [
          {
            id: 'acct-low',
            name: 'Cash',
            type: 'cash',
            currency: 'USD',
            balance: -500,
          },
        ]
      }
      if (sql.includes('computed_balance')) {
        return [
          {
            id: 'acct-mismatch',
            name: 'Checking',
            currency: 'USD',
            stored_balance: 10000,
            computed_balance: 9500,
            account_mode: 'transactional',
          },
          {
            id: 'acct-snapshot',
            name: 'Bitso',
            currency: 'MXN',
            stored_balance: 500000,
            computed_balance: 0,
            account_mode: 'snapshot_only',
          },
        ]
      }
      if (sql.includes('ABS(t.amount) >= $3')) {
        return [
          {
            id: 'tx-hygiene',
            description: 'Large uncategorized pending charge',
            amount: 200000,
            currency: 'USD',
            type: 'expense',
            date: '2026-05-01',
            status: 'pending',
            category_id: null,
            account_id: 'acct-1',
            account_name: 'Checking',
          },
        ]
      }
      if (sql.includes('FROM category_allocations')) {
        return [{ category_id: 'cat-other', category_name: 'Other Expenses', total: 50000 }]
      }
      if (sql.includes('FROM audit_log') && sql.includes('created_at >=')) {
        return [
          {
            id: 'audit-recent',
            entity: 'transaction',
            entity_id: 'tx-1',
            action: 'create',
            before_json: null,
            after_json: null,
            source: 'mcp',
            note: 'recent write',
            created_at: '2026-05-18T09:00:00.000Z',
          },
        ]
      }
      return []
    })

    const result = await financeSanityCheck.execute(
      financeSanityCheck.schema.parse({
        asOf: '2026-05-18',
        daysAhead: 14,
        largeTransactionAmount: 1000,
        otherExpensesThreshold: 250,
        redacted: true,
        limit: 10,
      })
    )

    expect(result).toMatchObject({
      success: true,
      redacted: true,
      status: 'critical',
      summary: {
        totalFindings: 13,
        critical: 2,
        warning: 7,
        info: 4,
      },
    })
    const findings = result.findings as Array<Record<string, unknown>>
    expect(findings.map((finding) => finding.type)).toEqual(
      expect.arrayContaining([
        'credit_card_statement_overdue',
        'unresolved_placeholder',
        'duplicate_looking_transactions',
        'subscription_due_soon',
        'recurring_expected_late',
        'low_balance',
        'balance_mismatch',
        'snapshot_ledger_difference',
        'old_pending_transaction',
        'missing_category',
        'unusually_large_transaction',
        'high_other_expenses',
        'recent_provenance_write',
      ])
    )
    expect(findings.find((finding) => finding.type === 'unresolved_placeholder')).toMatchObject({
      description: '[REDACTED]',
      placeholderReason: '[REDACTED]',
      accountName: '[REDACTED]',
    })
    expect(
      findings.find((finding) => finding.type === 'credit_card_statement_overdue')
    ).toMatchObject({
      accountName: '[REDACTED]',
    })
    expect(
      findings.find((finding) => finding.type === 'duplicate_looking_transactions')
    ).toMatchObject({
      duplicateKind: 'potential_duplicate',
      duplicateReason: 'potential_duplicate_transaction',
      transactionIds: ['tx-1', 'tx-2'],
      description: '[REDACTED]',
      accountName: '[REDACTED]',
      daysApart: 2,
      descriptionSimilarity: 1,
      duplicateSignals: expect.arrayContaining([
        'same_account',
        'same_amount',
        'same_type',
        'same_status',
      ]),
    })
    expect(findings.find((finding) => finding.type === 'recent_provenance_write')).toMatchObject({
      source: '[REDACTED]',
      note: '[REDACTED]',
    })
    const hygieneCall = mockQuery.mock.calls.find(([sql]) =>
      String(sql).includes('ABS(t.amount) >= $3')
    )
    expect(hygieneCall?.[1]).toEqual(['2026-05-11', '2026-04-18', 100000, '2026-04-18', 10])
    expect(String(hygieneCall?.[0])).toContain(
      "transaction_kind, 'standard') <> 'reconciliation_bridge'"
    )
    expect(findings.find((finding) => finding.type === 'snapshot_ledger_difference')).toMatchObject(
      {
        severity: 'info',
        accountMode: 'snapshot_only',
      }
    )
  })

  it('reports exact duplicate finance sanity findings once per transaction pair', async () => {
    const duplicateRows = [
      {
        id: 'tx-new',
        account_id: 'acct-1',
        account_name: 'Checking',
        date: '2026-05-18',
        amount: 1200,
        currency: 'USD',
        type: 'expense' as const,
        status: 'posted' as const,
        transfer_to_account_id: null,
        description: 'Cafe Latte',
      },
      {
        id: 'tx-existing',
        account_id: 'acct-1',
        account_name: 'Checking',
        date: '2026-05-18',
        amount: 1200,
        currency: 'USD',
        type: 'expense' as const,
        status: 'posted' as const,
        transfer_to_account_id: null,
        description: 'Cafe Latte',
      },
    ]

    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('sqlite_master')) return [{ count: 0 }]
      if (
        sql.includes('FROM transactions t') &&
        sql.includes("t.type IN ('expense', 'income', 'transfer')")
      ) {
        return duplicateRows
      }
      if (sql.includes('FROM transactions') && params?.length === 7 && params[0] === 'acct-1') {
        return duplicateRows
      }
      return []
    })

    const result = await financeSanityCheck.execute(
      financeSanityCheck.schema.parse({ asOf: '2026-05-18', limit: 10 })
    )

    expect(result).toMatchObject({
      success: true,
      status: 'warning',
      summary: { totalFindings: 1, critical: 0, warning: 1, info: 0 },
    })
    expect(result.findings).toEqual([
      expect.objectContaining({
        type: 'duplicate_looking_transactions',
        duplicateKind: 'exact_duplicate',
        duplicateReason: 'duplicate_transaction',
        transactionIds: ['tx-existing', 'tx-new'],
        accountName: 'Checking',
        description: 'Cafe Latte',
        daysApart: 0,
        descriptionSimilarity: 1,
      }),
    ])
    expect(
      mockQuery.mock.calls.some(([, params]) => Array.isArray(params) && params.length === 9)
    ).toBe(false)
  })

  it('builds redacted automation context from setup, finance, planning, and audit sources', async () => {
    const today = dayjs().format('YYYY-MM-DD')
    const dueDate = dayjs().add(7, 'day').format('YYYY-MM-DD')

    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('sqlite_master')) return [{ count: 1 }]
      if (sql.includes("FROM settings WHERE key = 'main_currency'")) return [{ value: 'USD' }]
      if (sql.includes('PRAGMA table_info(budgets)')) {
        return [
          'id',
          'name',
          'amount',
          'currency',
          'scope_json',
          'basis',
          'period',
          'category_id',
          'is_active',
        ].map((name) => ({
          name,
        }))
      }
      if (sql.includes('PRAGMA table_info(subscriptions)')) {
        return [
          'id',
          'account_id',
          'category_id',
          'name',
          'amount',
          'currency',
          'billing_cycle',
          'next_billing_date',
          'url',
          'notes',
          'is_active',
        ].map((name) => ({ name }))
      }
      if (sql.includes('PRAGMA table_info(credit_card_statements)')) {
        return [
          'id',
          'account_id',
          'statement_start_date',
          'statement_end_date',
          'due_date',
          'statement_balance',
          'minimum_payment',
          'paid_amount',
          'currency',
          'status',
          'source',
          'note',
        ].map((name) => ({ name }))
      }
      if (sql.includes('PRAGMA table_info(goals)')) {
        return [
          'id',
          'name',
          'target_amount',
          'current_amount',
          'deadline',
          'account_id',
          'icon',
          'color',
          'notes',
          'created_at',
          'updated_at',
        ].map((name) => ({ name }))
      }
      if (sql.includes('PRAGMA table_info(investments)')) {
        return [
          'id',
          'account_id',
          'symbol',
          'quantity_decimal',
          'avg_cost_basis_decimal',
          'cost_basis_known',
          'name',
          'type',
          'shares',
          'avg_cost_basis',
          'currency',
          'notes',
          'created_at',
          'updated_at',
        ].map((name) => ({ name }))
      }
      if (sql.includes('PRAGMA table_info(stock_prices)')) {
        return ['id', 'symbol', 'price', 'currency', 'date', 'created_at'].map((name) => ({
          name,
        }))
      }
      if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') {
        return [{ value: JSON.stringify({ checking: 'acct-1', visa: 'cc-1' }) }]
      }
      if (sql.includes('FROM settings') && params?.[0] === 'finance_profile') {
        return [
          {
            value: JSON.stringify({
              household: 'private details',
              preferences: { currency: 'USD' },
            }),
          },
        ]
      }
      if (sql.includes('FROM settings') && params?.[0] === 'database_backups') return []

      if (sql.includes('statement_closing_day IS NULL')) return [{ count: 0 }]
      if (sql.includes('NOT EXISTS') && sql.includes('account_balance_history'))
        return [{ count: 0 }]
      if (sql.includes('SELECT MAX(h.date)') && sql.includes('< $1')) return [{ count: 0 }]
      if (sql.includes('SELECT MAX(date) as latestDate')) return [{ latestDate: today }]
      if (sql.includes('COUNT(*) as count FROM accounts WHERE is_archived = 0')) {
        return [{ count: 2 }]
      }
      if (sql.includes('COUNT(*) as count FROM categories')) return [{ count: 3 }]
      if (sql.includes('COUNT(*) as count FROM transactions')) return [{ count: 4 }]
      if (sql.includes('COUNT(*) as count FROM budgets WHERE is_active = 1')) {
        return [{ count: 1 }]
      }
      if (sql.includes('COUNT(*) as count') && sql.includes('recurring_rules WHERE active = 1')) {
        return [{ count: 1 }]
      }
      if (sql.includes('COUNT(*) as count') && sql.includes('subscriptions WHERE is_active = 1')) {
        return [{ count: 1 }]
      }

      if (sql.includes('ORDER BY is_primary DESC')) {
        return [
          {
            id: 'acct-1',
            name: 'Main Checking',
            type: 'checking',
            currency: 'USD',
            balance: 12345,
            is_archived: 0,
            is_primary: 1,
            credit_limit: null,
            statement_closing_day: null,
            payment_due_day: null,
          },
          {
            id: 'cc-1',
            name: 'Visa Card',
            type: 'credit_card',
            currency: 'USD',
            balance: -25000,
            is_archived: 0,
            is_primary: 0,
            credit_limit: 100000,
            statement_closing_day: 20,
            payment_due_day: 5,
          },
        ]
      }
      if (sql.includes('FROM budgets b') && sql.includes('WHERE b.is_active = 1')) {
        return [
          {
            id: 'budget-1',
            name: 'Groceries Budget',
            amount: 50000,
            currency: 'USD',
            scope_json: '{"categoryIds":["cat-food"]}',
            basis: 'gross_cashflow',
            period: 'monthly',
            category_id: 'cat-food',
            category_name: 'Groceries',
            is_active: 1,
          },
        ]
      }
      if (sql.includes('FROM subscriptions s') && sql.includes('WHERE s.is_active = 1')) {
        return [
          {
            id: 'sub-1',
            account_id: 'acct-1',
            category_id: 'cat-media',
            name: 'Streaming Service',
            amount: 1299,
            currency: 'USD',
            billing_cycle: 'monthly',
            next_billing_date: dueDate,
            url: 'https://example.test/account',
            notes: 'family plan',
            is_active: 1,
            account_name: 'Main Checking',
            category_name: 'Media',
          },
        ]
      }
      if (
        sql.includes("type = 'credit_card' AND is_archived = 0 AND balance < 0") &&
        sql.includes('FROM accounts')
      ) {
        return [
          {
            id: 'cc-1',
            name: 'Visa Card',
            currency: 'USD',
            balance: -25000,
            credit_limit: 100000,
            statement_closing_day: 20,
            payment_due_day: 5,
          },
        ]
      }
      if (
        sql.includes("type = 'credit_card' AND is_archived = 0") &&
        sql.includes('FROM accounts')
      ) {
        return [
          {
            id: 'cc-1',
            name: 'Visa Card',
            currency: 'USD',
            balance: -25000,
            credit_limit: 100000,
            statement_closing_day: 20,
            payment_due_day: 5,
          },
        ]
      }
      if (sql.includes('FROM credit_card_statements s')) {
        return [
          {
            id: 'stmt-1',
            account_id: 'cc-1',
            statement_start_date: today,
            statement_end_date: today,
            due_date: dueDate,
            statement_balance: 25000,
            minimum_payment: 2500,
            paid_amount: 5000,
            currency: 'USD',
            status: 'partial',
            source: 'email import',
            note: 'statement note',
            account_name: 'Visa Card',
          },
        ]
      }
      if (sql.includes('FROM recurring_rules r') && sql.includes('r.next_date <=')) {
        return [
          {
            id: 'rule-1',
            description: 'Monthly Rent',
            amount: 100000,
            type: 'expense',
            frequency: 'monthly',
            anchor_kind: 'fixed_day',
            anchor_day: Number(today.slice(-2)),
            next_date: today,
            // This fixture represents one expected occurrence, regardless of the current month.
            end_date: today,
            account_id: 'acct-1',
            category_id: 'cat-rent',
            notes: null,
            active: 1,
            currency: 'USD',
            account_name: 'Main Checking',
            account_currency: 'USD',
            account_is_archived: 0,
            category_name: 'Rent',
          },
        ]
      }
      if (sql.includes('FROM transactions') && sql.includes('recurring_rule_id')) {
        return [
          {
            id: 'tx-paid',
            recurring_rule_id: 'rule-1',
            account_id: 'acct-1',
            type: 'expense',
            amount: 100000,
            currency: 'USD',
            description: 'Monthly Rent',
            date: today,
            status: 'posted',
          },
        ]
      }
      if (sql.includes('FROM goals g')) {
        return [
          {
            id: 'goal-1',
            name: 'Emergency Fund',
            target_amount: 1000000,
            current_amount: 250000,
            deadline: dueDate,
            account_id: 'acct-1',
            notes: 'private goal note',
            account_name: 'Main Checking',
          },
        ]
      }
      if (sql.includes('FROM investments')) {
        return [
          {
            id: 'inv-1',
            account_id: 'acct-invest',
            symbol: 'VTI',
            name: 'Total Market ETF',
            quantity_decimal: '2',
            avg_cost_basis_decimal: '100.005',
            cost_basis_known: 1,
            type: 'etf',
            shares: 2,
            avg_cost_basis: 10000,
            currency: 'USD',
            notes: 'long term',
          },
        ]
      }
      if (sql.includes('FROM audit_log')) {
        return [
          {
            id: 'audit-1',
            entity: 'transaction',
            entity_id: 'tx-1',
            action: 'create',
            before_json: null,
            after_json: JSON.stringify({ transaction: { id: 'tx-1', description: 'Coffee' } }),
            source: 'mcp',
            note: 'created from chat',
            created_at: '2026-05-07T12:00:00.000Z',
          },
        ]
      }

      return []
    })

    const result = await automationContext.execute(
      automationContext.schema.parse({ redacted: true, detail: 'full' })
    )

    expect(result).toMatchObject({
      success: true,
      redacted: true,
      setup: {
        setupComplete: true,
        warnings: expect.arrayContaining([expect.objectContaining({ key: 'recent_backup' })]),
      },
      accounts: { count: 2, aliasCount: 2, aliasesRedacted: true, aliases: {} },
      financeProfile: {
        present: true,
        keys: ['household', 'preferences'],
        profileRedacted: true,
        profile: { household: '[REDACTED]' },
      },
      budgets: { available: true, count: 1 },
      subscriptions: { available: true, count: 1 },
      creditCards: { summary: { cardCount: 1, statementCount: 1, dueCount: 1 } },
      recurring: { available: true, success: true, summary: { expectedCount: 1, paidCount: 1 } },
      support: {
        goals: {
          available: true,
          count: 1,
          availableTools: expect.arrayContaining(['get-goal-status']),
        },
        debt: { available: true, count: 1, availableTools: ['get-debt-payoff-plan'] },
        investments: {
          available: true,
          count: 1,
          availableTools: expect.arrayContaining([
            'manage-investment',
            'generate-portfolio-review',
          ]),
          summary: { costBasisByCurrency: [{ currency: 'USD', amountCentavos: 20_001 }] },
        },
      },
      supportSummary: {
        availableTools: expect.arrayContaining([
          'get-goal-status',
          'get-debt-payoff-plan',
          'manage-investment',
          'generate-portfolio-review',
        ]),
        surfaces: {
          investments: {
            available: true,
            count: 1,
            availableTools: expect.arrayContaining(['generate-portfolio-review']),
          },
        },
      },
      recentAuditEntries: { redacted: true, count: 1 },
    })
    expect(result.accounts.rows[0].name).toBe('[REDACTED]')
    expect(result.subscriptions.active[0].name).toBe('[REDACTED]')
    expect(result.creditCards.statements[0].source).toBe('[REDACTED]')
    expect(result.recurring.expected[0].description).toBe('[REDACTED]')
    expect(result.support.goals.goals[0].name).toBe('[REDACTED]')
    expect(result.support.investments.holdings[0].name).toBe('[REDACTED]')
    expect(result.recentAuditEntries.rows[0].after.transaction.description).toBe('[REDACTED]')
  })

  it('returns partial automation context when setup-status hits schema drift', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('COUNT(*) as count FROM accounts WHERE is_archived = 0')) {
        throw new Error('SQLITE_ERROR: no such column: is_archived')
      }
      if (sql.includes('sqlite_master')) return [{ count: 0 }]
      if (sql.includes('FROM accounts')) return []
      if (sql.includes('FROM categories')) return []
      if (sql.includes('FROM transactions')) return []
      if (sql.includes('FROM settings')) return []
      return []
    })

    const result = await automationContext.execute(
      automationContext.schema.parse({ redacted: true })
    )

    expect(result).toMatchObject({
      success: true,
      setup: {
        setupComplete: false,
        message: 'Setup status is unavailable; automation context returned partial data.',
      },
      budgets: { available: false, count: 0 },
    })
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ section: 'setup', severity: 'warning' }),
        expect.objectContaining({ section: 'budgets', severity: 'gap' }),
      ])
    )
  })

  it('returns partial automation context when recurring expected-vs-paid throws', async () => {
    const today = dayjs().format('YYYY-MM-DD')
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('sqlite_master')) return [{ count: 1 }]
      if (sql.includes('PRAGMA table_info(budgets)')) {
        return [
          'id',
          'name',
          'amount',
          'currency',
          'scope_json',
          'basis',
          'period',
          'category_id',
          'is_active',
        ].map((name) => ({
          name,
        }))
      }
      if (sql.includes('PRAGMA table_info(subscriptions)')) {
        return ['id', 'name', 'amount', 'billing_cycle', 'next_billing_date', 'is_active'].map(
          (name) => ({ name })
        )
      }
      if (sql.includes('PRAGMA table_info(credit_card_statements)')) return []
      if (sql.includes('PRAGMA table_info(goals)')) return []
      if (sql.includes('PRAGMA table_info(investments)')) return []
      if (sql.includes('PRAGMA table_info(stock_prices)')) return []
      if (sql.includes('FROM settings') && params?.[0] === 'account_aliases') return []
      if (sql.includes('FROM settings') && params?.[0] === 'finance_profile') return []
      if (sql.includes('FROM settings') && params?.[0] === 'database_backups') return []
      if (sql.includes('SELECT MAX(date) as latestDate')) return [{ latestDate: today }]
      if (sql.includes('FROM recurring_rules r') && sql.includes('r.next_date <=')) {
        throw new Error('recurring query failed')
      }
      if (sql.includes('COUNT(*) as count FROM accounts')) return [{ count: 1 }]
      if (sql.includes('COUNT(*) as count FROM categories')) return [{ count: 1 }]
      if (sql.includes('COUNT(*) as count FROM transactions')) return [{ count: 0 }]
      if (sql.includes('COUNT(*) as count FROM budgets')) return [{ count: 0 }]
      if (sql.includes('COUNT(*) as count') && sql.includes('recurring_rules'))
        return [{ count: 0 }]
      if (sql.includes('COUNT(*) as count') && sql.includes('subscriptions')) return [{ count: 0 }]
      if (sql.includes('statement_closing_day IS NULL')) return [{ count: 0 }]
      if (sql.includes('NOT EXISTS') && sql.includes('account_balance_history'))
        return [{ count: 0 }]
      if (sql.includes('SELECT MAX(h.date)') && sql.includes('< $1')) return [{ count: 0 }]
      if (sql.includes('ORDER BY is_primary DESC')) return []
      if (sql.includes('FROM audit_log')) return []
      return []
    })

    const result = await automationContext.execute(
      automationContext.schema.parse({ detail: 'full' })
    )

    expect(result.recurring).toMatchObject({
      available: true,
      success: false,
      scheduleBasis: null,
      scheduleNote: null,
      fallbackWindowDays: null,
      summary: null,
      expected: [],
    })
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ section: 'recurring', severity: 'warning' }),
      ])
    )
  })

  it('deep-merges nested finance profile preferences by default', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM settings') && params?.[0] === 'finance_profile') {
        return [
          {
            value: JSON.stringify({
              preferences: { currency: 'USD', language: 'en' },
              risk: 'medium',
            }),
          },
        ]
      }
      return []
    })

    const result = await financeProfile.execute(
      financeProfile.schema.parse({ action: 'set', profile: { preferences: { language: 'es' } } })
    )

    expect(result).toMatchObject({
      success: true,
      profile: {
        preferences: { currency: 'USD', language: 'es' },
        risk: 'medium',
      },
    })
    expect(mockExecute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO settings'), [
      'finance_profile',
      '{"preferences":{"currency":"USD","language":"es"},"risk":"medium"}',
    ])
  })

  describe('add and CSV preparation characterization', () => {
    let db: Database.Database
    let dir: string
    let file: string

    beforeEach(() => {
      db = scopedSummaryFixture()
      db.prepare("UPDATE categories SET type = 'income' WHERE id = 'food'").run()
      dir = mkdtempSync(join(tmpdir(), 'shikin-preparation-'))
      file = join(dir, 'transactions.csv')
      db.prepare("UPDATE accounts SET balance = ? WHERE id = 'bank'").run(
        Number.MAX_SAFE_INTEGER - 1
      )
    })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    it.each([
      { status: 'posted', ledgerTreatment: 'normal', affectsBalances: true },
      { status: 'pending', ledgerTreatment: 'normal', affectsBalances: false },
      {
        status: 'cleared',
        ledgerTreatment: 'staged_no_balance_impact',
        affectsBalances: false,
      },
    ])(
      'keeps $status/$ledgerTreatment previews in entered units without ledger writes',
      async ({ status, ledgerTreatment, affectsBalances }) => {
        const before = db.serialize()
        const input = {
          amount: 0.1,
          type: 'income',
          description: 'Precision fixture',
          account: 'Bank',
          category: 'foo',
          date: '2026-05-01',
          status,
          ledgerTreatment,
          stagingBatchId: ledgerTreatment === 'normal' ? undefined : 'batch-e',
          dryRun: true,
        }
        const added = await addTransaction.execute(addTransaction.schema.parse(input))
        expect(added).toMatchObject({
          success: true,
          balanceImpact: { affectsBalances },
          wouldCreate: {
            accountId: 'bank',
            amount: 0.1,
            amountCentavos: 10,
            inputAmountCentavos: 10,
            currency: 'USD',
            category: 'Food',
            status,
            ledgerTreatment,
          },
        })
        if (affectsBalances) {
          expect(added.balanceImpact.accounts[0]).toMatchObject({
            previousBalanceCentavos: Number.MAX_SAFE_INTEGER - 1,
            newBalanceCentavos: Number.MAX_SAFE_INTEGER - 1 + 10,
          })
        }
        writeFileSync(
          file,
          `date,description,amount,category,status,currency\n2026-05-01,Precision fixture,0.10,foo,${status},USD\n`
        )
        const csvInput = importTransactions.schema.parse({
          file,
          account: 'Bank',
          ledgerTreatment,
          stagingBatchId: input.stagingBatchId,
        })
        const imported = await importTransactions.execute(csvInput)
        expect(imported).toMatchObject({
          success: true,
          mode: 'preview',
          dataRevision: expect.any(Number),
          rows: [{ status: 'create' }],
          summary: { totalRows: 1, importedRows: 1, skippedRows: 0 },
        })
        expect(await importTransactions.execute(csvInput)).toEqual(imported)
        expect(db.serialize()).toEqual(before)
        expect(mockExecute).not.toHaveBeenCalled()
      }
    )

    it('preserves schema issue ordering before account and category lookup', async () => {
      const before = db.serialize()
      const parsed = addTransaction.schema.safeParse({
        amount: 1,
        type: 'expense',
        description: 'x'.repeat(201),
        date: '2026-02-30',
        accountId: 'missing',
        category: 'missing',
        dryRun: true,
      })
      expect(parsed.success).toBe(false)
      const messages = parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
      expect(messages).toEqual([
        'Description must be 200 characters or fewer',
        'Date must be a real calendar date',
      ])
      writeFileSync(
        file,
        `date,description,amount,category\n2026-02-30,${'x'.repeat(201)},-1,missing\n`
      )
      const imported = await importTransactions.execute(
        importTransactions.schema.parse({ file, accountId: 'bank' })
      )
      expect(imported).toMatchObject({
        success: false,
        reason: 'csv_validation_failed',
        errors: [{ row: 2, lineNumber: 2, messages }],
      })
      expect(db.serialize()).toEqual(before)
      expect(mockExecute).not.toHaveBeenCalled()
    })

    it('preserves the different add and CSV account/category failure precedence', async () => {
      const before = db.serialize()
      const added = await addTransaction.execute(
        addTransaction.schema.parse({
          amount: 1,
          type: 'expense',
          description: 'Bad lookup',
          accountId: 'missing',
          category: 'missing',
          dryRun: true,
        })
      )
      expect(added).toEqual({
        success: false,
        message:
          'Category "missing" not found. Use list-categories to pick an existing category name.',
      })
      writeFileSync(file, 'date,description,amount,category\n2026-05-01,Bad lookup,-1,missing\n')
      expect(
        await importTransactions.execute(
          importTransactions.schema.parse({ file, accountId: 'missing' })
        )
      ).toEqual({ success: false, message: 'Account missing not found.' })
      expect(
        await importTransactions.execute(
          importTransactions.schema.parse({ file, accountId: 'bank' })
        )
      ).toMatchObject({
        success: false,
        reason: 'csv_validation_failed',
        errors: [{ messages: [added.message] }],
      })
      expect(db.serialize()).toEqual(before)
      expect(mockExecute).not.toHaveBeenCalled()
    })

    it('keeps foreign add conversion separate from CSV account-currency rejection', async () => {
      db.exec(`INSERT INTO manual_exchange_rates
        (id, from_currency, to_currency, rate_decimal, effective_from, created_at, source_note)
        VALUES ('batch-e-rate', 'EUR', 'USD', '1.25', '2026-05-01', '2026-05-01T00:00:00Z', 'fixture');`)
      const before = db.serialize()
      const added = await addTransaction.execute(
        addTransaction.schema.parse({
          amount: 0.1,
          inputCurrency: 'EUR',
          type: 'expense',
          description: 'FX fixture',
          accountId: 'bank',
          date: '2026-05-01',
          dryRun: true,
        })
      )
      expect(added).toMatchObject({
        success: true,
        fxPreview: {
          inputAmountCentavos: 10,
          accountAmountCentavos: 13,
          accountAmount: 0.13,
          conversion: { rateId: 'batch-e-rate', rateDecimal: '1.25' },
        },
        wouldCreate: { amount: 0.13, amountCentavos: 13, inputAmount: 0.1, currency: 'USD' },
      })
      writeFileSync(
        file,
        'date,description,amount,type,status,currency\nbad,FX fixture,0,transfer,bad,EUR\n'
      )
      expect(
        await importTransactions.execute(
          importTransactions.schema.parse({ file, accountId: 'bank' })
        )
      ).toMatchObject({
        success: false,
        errors: [
          {
            messages: [
              'amount must be non-zero.',
              'type must be expense or income when provided.',
              'status must be pending, posted, or cleared when provided.',
              'currency EUR does not match account currency USD.',
            ],
          },
        ],
      })
      expect(db.serialize()).toEqual(before)
      expect(mockExecute).not.toHaveBeenCalled()
    })

    it.each([false, true])(
      'retains add duplicate warnings and candidate-specific CSV review with allowDuplicate=%s',
      async (allowDuplicate) => {
        scopedFixtureTransaction(db, 'existing-e', 100, 'USD', 'food', 'expense')
        const date = dayjs().format('YYYY-MM-DD')
        const before = db.serialize()
        const added = await addTransaction.execute(
          addTransaction.schema.parse({
            amount: 1,
            type: 'expense',
            description: 'existing-e',
            accountId: 'bank',
            date,
            dryRun: true,
            allowDuplicate,
          })
        )
        expect(added).toMatchObject({
          success: true,
          duplicatePolicy: { allowDuplicate, applyBlocked: !allowDuplicate },
          duplicateWarnings: [{ existingTransactionId: 'existing-e', amountCentavos: 100 }],
        })
        writeFileSync(file, `date,description,amount\n${date},existing-e,-1\n`)
        const imported = await importTransactions.execute(
          importTransactions.schema.parse({ file, accountId: 'bank', allowDuplicate })
        )
        expect(imported).toMatchObject({
          success: false,
          requiredDecisions: [
            {
              existingTransactionId: 'existing-e',
              allowedDecisions: ['keep_existing', 'distinct'],
            },
          ],
        })
        expect(db.serialize()).toEqual(before)
        expect(mockExecute).not.toHaveBeenCalled()
      }
    )
  })

  it('reports CSV validation failures without pretending explicit apply was a dry-run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-csv-invalid-'))
    const file = join(dir, 'transactions.csv')
    writeFileSync(file, 'date,description,amount\n2026-05-01,Coffee,\n', 'utf8')

    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', currency: 'USD', is_archived: 0 }]
      }
      return []
    })

    try {
      const result = await importTransactions.execute(
        importTransactions.schema.parse({ file, accountId: 'acct-1', apply: true })
      )

      expect(result).toMatchObject({
        success: false,
        reason: 'csv_validation_failed',
        applyRequested: true,
        dryRun: false,
        summary: { invalidRows: 1, importedRows: 0 },
      })
      expect(mockExecute).not.toHaveBeenCalled()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('previews CSV transaction imports by default with row-level metadata', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-csv-preview-'))
    const file = join(dir, 'transactions.csv')
    writeFileSync(
      file,
      'date,description,amount,category,status,currency,externalId\n2026-05-01,Coffee,-4.50,Food,posted,USD,bank-1\n',
      'utf8'
    )

    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.includes('FROM accounts')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            currency: 'USD',
            is_archived: 0,
            account_mode: 'transactional',
            balance: 5000,
          },
        ]
      }
      if (sql.includes('FROM categories WHERE LOWER(name) = LOWER($1)')) {
        return [{ id: 'cat-food', name: 'Food' }]
      }
      return []
    })

    try {
      const result = await importTransactions.execute(
        importTransactions.schema.parse({ file, accountId: 'acct-1' })
      )

      expect(result).toMatchObject({
        success: true,
        dryRun: true,
        mode: 'preview',
        summary: { totalRows: 1, importedRows: 1, skippedRows: 0 },
        rows: [
          expect.objectContaining({
            status: 'create',
            externalId: 'bank-1',
          }),
        ],
      })
      expect(result.previewToken).toEqual(expect.any(String))
      expect(mockExecute).not.toHaveBeenCalled()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('skips duplicate CSV import rows by external ID metadata', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-csv-duplicate-'))
    const file = join(dir, 'transactions.csv')
    writeFileSync(
      file,
      'date,description,amount,externalId\n2026-05-01,Coffee,-4.50,bank-1\n',
      'utf8'
    )

    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.includes('FROM accounts')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            currency: 'USD',
            is_archived: 0,
            account_mode: 'transactional',
            balance: 5000,
          },
        ]
      }
      if (sql.includes('import_external_id') && params?.includes('bank-1')) {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            type: 'expense',
            amount: 450,
            currency: 'USD',
            date: '2026-05-01',
            description: 'Coffee',
            transfer_to_account_id: null,
            import_source: 'csv-import',
            import_external_id: 'bank-1',
            import_fingerprint: null,
            import_content_fingerprint: null,
            updated_at: null,
          },
        ]
      }
      return []
    })

    try {
      const result = await importTransactions.execute(
        importTransactions.schema.parse({ file, accountId: 'acct-1' })
      )

      expect(result).toMatchObject({
        success: true,
        dryRun: true,
        mode: 'preview',
        summary: { totalRows: 1, importedRows: 0, skippedRows: 1 },
        rows: [
          expect.objectContaining({
            status: 'idempotent',
            existingTransactionId: 'tx-existing',
            externalId: 'bank-1',
          }),
        ],
      })
      expect(mockExecute).not.toHaveBeenCalled()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('skips likely duplicate CSV import rows unless allowDuplicate is explicit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-csv-likely-duplicate-'))
    const file = join(dir, 'transactions.csv')
    writeFileSync(file, 'date,description,amount\n2026-05-01,Coffee Shop,-4.50\n', 'utf8')

    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.includes('FROM accounts')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            currency: 'USD',
            is_archived: 0,
            account_mode: 'transactional',
            balance: 5000,
          },
        ]
      }
      if (sql.includes('date BETWEEN')) {
        return [
          {
            id: 'tx-similar',
            account_id: 'acct-1',
            type: 'expense',
            amount: 450,
            currency: 'USD',
            date: '2026-05-01',
            description: 'coffee shop',
            transfer_to_account_id: null,
            import_source: null,
            import_external_id: null,
            import_fingerprint: null,
            import_content_fingerprint: null,
            updated_at: null,
          },
        ]
      }
      return []
    })

    try {
      const result = await importTransactions.execute(
        importTransactions.schema.parse({ file, accountId: 'acct-1' })
      )

      expect(result).toMatchObject({
        success: false,
        dryRun: true,
        mode: 'preview',
        requiredDecisions: [
          expect.objectContaining({
            existingTransactionId: 'tx-similar',
            allowedDecisions: ['keep_existing', 'distinct'],
          }),
        ],
      })
      expect(mockExecute).not.toHaveBeenCalled()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('imports external-ID duplicates when allowDuplicate is explicit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-csv-allow-duplicate-'))
    const file = join(dir, 'transactions.csv')
    writeFileSync(
      file,
      'date,description,amount,externalId\n2026-05-01,Coffee,-4.50,bank-1\n',
      'utf8'
    )

    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.includes('FROM accounts')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            currency: 'USD',
            is_archived: 0,
            account_mode: 'transactional',
            balance: 5000,
          },
        ]
      }
      if (sql.includes('import_external_id') && params?.includes('bank-1')) {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            type: 'expense',
            amount: 450,
            currency: 'USD',
            date: '2026-05-01',
            description: 'Coffee',
            transfer_to_account_id: null,
            import_source: 'csv-import',
            import_external_id: 'bank-1',
            import_fingerprint: null,
            import_content_fingerprint: null,
            updated_at: null,
          },
        ]
      }
      return []
    })

    try {
      const result = await importTransactions.execute(
        importTransactions.schema.parse({
          file,
          accountId: 'acct-1',
          apply: true,
          allowDuplicate: true,
        })
      )

      expect(result).toMatchObject({
        success: true,
        dryRun: false,
        summary: { totalRows: 1, importedRows: 0, skippedRows: 1 },
        rows: [
          expect.objectContaining({
            status: 'idempotent',
            existingTransactionId: 'tx-existing',
            externalId: 'bank-1',
          }),
        ],
        warning: expect.stringMatching(/allowDuplicate is legacy-only/),
      })
      expect(mockExecute).not.toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO transactions'),
        expect.any(Array)
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses exact externalId duplicate matching for CSV imports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-csv-externalid-exact-'))
    const file = join(dir, 'transactions.csv')
    writeFileSync(file, 'date,description,amount,externalId\n2026-05-01,Coffee,-4.50,12\n', 'utf8')

    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.includes('FROM accounts')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            currency: 'USD',
            is_archived: 0,
            account_mode: 'transactional',
            balance: 5000,
          },
        ]
      }
      if (sql.includes('import_external_id') && params?.includes('123')) {
        return [{ id: 'tx-existing', import_external_id: '123' }]
      }
      return []
    })

    try {
      const result = await importTransactions.execute(
        importTransactions.schema.parse({ file, accountId: 'acct-1' })
      )

      expect(result).toMatchObject({
        success: true,
        dryRun: true,
        mode: 'preview',
        summary: { totalRows: 1, skippedRows: 0 },
        rows: [expect.objectContaining({ status: 'create', externalId: '12' })],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns a structured failure when a CSV import file cannot be read', async () => {
    const missingFile = join(tmpdir(), 'shikin-missing-import-file.csv')
    mockQuery.mockReturnValueOnce([{ id: 'acct-1', currency: 'USD', is_archived: 0 }])

    const result = await importTransactions.execute(
      importTransactions.schema.parse({ file: missingFile, accountId: 'acct-1' })
    )

    expect(result).toMatchObject({
      success: false,
      reason: 'csv_file_read_failed',
      file: missingFile,
      message: `Could not read CSV file "${missingFile}".`,
      error: expect.any(String),
    })
  })

  it('rejects conflicting CSV apply and dryRun flags', async () => {
    const result = await importTransactions.execute(
      importTransactions.schema.parse({
        file: '/tmp/does-not-need-to-exist.csv',
        accountId: 'acct-1',
        apply: true,
        dryRun: true,
      })
    )

    expect(result).toEqual({
      success: false,
      reason: 'import_flag_conflict',
      message: 'Use either apply or dryRun, not both.',
    })
    expect(mockQuery).not.toHaveBeenCalled()
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('applies CSV transaction imports only when apply is explicit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shikin-csv-apply-'))
    const file = join(dir, 'transactions.csv')
    writeFileSync(file, 'date,description,amount\n2026-05-01,Paycheck,100.00\n', 'utf8')

    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.includes('FROM accounts')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            currency: 'USD',
            is_archived: 0,
            account_mode: 'transactional',
            balance: 5000,
          },
        ]
      }
      return []
    })

    try {
      const result = await importTransactions.execute(
        importTransactions.schema.parse({ file, accountId: 'acct-1', apply: true })
      )

      expect(result).toMatchObject({
        success: true,
        dryRun: false,
        summary: { totalRows: 1, importedRows: 1 },
      })
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO transactions'),
        expect.arrayContaining([
          'tx_test_123',
          'acct-1',
          'income',
          10000,
          'USD',
          'Paycheck',
          'csv-import',
          '2026-05-01',
        ])
      )
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('import_source'),
        expect.arrayContaining(['csv-import', null, expect.any(String), expect.any(String)])
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exports deterministic table data with best-effort redaction', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM transactions ')) {
        return [
          {
            id: 'tx-1',
            description: 'Secret purchase',
            notes: 'private note',
            tags: '["Sensitive Project"]',
            amount: 1234,
          },
        ]
      }
      if (sql.includes('FROM investments ')) {
        return [{ id: 'inv-1', symbol: 'VT', notes: 'broker memo' }]
      }
      if (sql.includes('FROM settings ')) {
        return [
          { key: 'finance_profile', value: '{"monthlyIncome":1000}' },
          { key: 'account_aliases', value: '{"main":"acct-1"}' },
        ]
      }
      return []
    })

    const result = await exportData.execute(
      exportData.schema.parse({ format: 'json', redacted: true })
    )

    expect(result).toMatchObject({
      success: true,
      format: 'json',
      redacted: true,
      data: {
        transactions: [
          expect.objectContaining({
            description: '[REDACTED]',
            notes: '[REDACTED]',
            tags: '[REDACTED]',
          }),
        ],
        investments: [expect.objectContaining({ symbol: 'VT', notes: '[REDACTED]' })],
        settings: [
          expect.objectContaining({ key: 'finance_profile', value: '[REDACTED]' }),
          expect.objectContaining({ key: 'account_aliases', value: '[REDACTED]' }),
        ],
      },
    })
    expect(result.tables).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'cashflow_buckets' })])
    )
  })

  it('protects CSV exports from formula-leading string cells', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM accounts ')) {
        return [{ id: 'acct-1', name: '=HYPERLINK("http://example.test")', currency: 'USD' }]
      }
      return []
    })

    const result = await exportData.execute(exportData.schema.parse({ format: 'csv' }))

    expect(result.files.accounts).toContain('\t=HYPERLINK')
  })

  it('skips missing optional export tables instead of failing the whole export', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM accounts ')) {
        return [{ id: 'acct-1', name: 'Checking', currency: 'USD' }]
      }
      if (sql.includes('FROM cashflow_buckets ')) {
        throw new Error('SQLITE_ERROR: no such table: cashflow_buckets')
      }
      return []
    })

    const result = await exportData.execute(exportData.schema.parse({ format: 'json' }))

    expect(result).toMatchObject({
      success: true,
      data: {
        accounts: [expect.objectContaining({ id: 'acct-1' })],
        cashflow_buckets: [],
      },
      skippedTables: [
        expect.objectContaining({
          name: 'cashflow_buckets',
          reason: 'missing_optional_table_or_column',
        }),
      ],
    })
  })

  it('detects large transactions as spending anomalies', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('t.amount >= $1')) {
        return [
          {
            id: 'tx-large',
            description: 'Laptop',
            amount: 150000,
            currency: 'USD',
            date: '2026-04-15',
            category_id: null,
            category_name: 'Uncategorized',
            type: 'expense',
          },
        ]
      }
      return []
    })

    const result = await getSpendingAnomalies.execute({ largeTransactionThreshold: 500 })

    expect(result).toMatchObject({
      success: true,
      totalAnomalies: 1,
      largeTransactionThresholdCurrencyMode: 'per_transaction_currency',
      bySeverity: { high: 1, medium: 0, low: 0 },
      anomalies: [
        expect.objectContaining({
          type: 'large_transaction',
          title: 'Large transaction: Laptop',
          amount: 1500,
        }),
      ],
    })
  })

  it('documents large-transaction thresholds as per-currency in the schema', () => {
    expect(getSpendingAnomalies.schema.shape.largeTransactionThreshold.description).toContain(
      'interpreted independently in each transaction’s own currency'
    )
  })

  it('does not group anomalies across currencies and formats anomaly amounts correctly', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT DISTINCT UPPER(TRIM(t.currency))')) {
        return [{ currency: 'EUR' }, { currency: 'USD' }]
      }

      if (
        sql.includes("WHERE t.type = 'expense' AND t.date >= $1") &&
        sql.includes('ORDER BY t.date DESC')
      ) {
        return [
          {
            id: 'tx-eur-1',
            description: 'Metro Pass',
            amount: 12000,
            currency: 'EUR',
            date: '2026-04-15',
            category_id: 'cat-1',
            category_name: 'Transport',
            type: 'expense',
          },
        ]
      }

      if (
        sql.includes(
          "WHERE t.description = $1 AND UPPER(TRIM(t.currency)) = $2 AND t.type = 'expense'"
        )
      ) {
        return [{ amount: 4000 }, { amount: 4100 }, { amount: 3900 }]
      }

      if (sql.includes('GROUP BY t.currency, t.category_id')) {
        return []
      }

      if (sql.includes('GROUP BY description, currency')) {
        return []
      }

      if (sql.includes('t.amount >= $1')) {
        return [
          {
            id: 'tx-eur-2',
            description: 'Bike Repair',
            amount: 90000,
            currency: 'EUR',
            date: '2026-04-16',
            category_id: 'cat-2',
            category_name: 'Transport',
            type: 'expense',
          },
        ]
      }

      return []
    })

    const result = await getSpendingAnomalies.execute({ largeTransactionThreshold: 500 })

    expect(result.anomalies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'unusual_amount',
          description: expect.stringContaining('€120.00'),
        }),
        expect.objectContaining({
          type: 'large_transaction',
          description: expect.stringContaining('€900.00'),
        }),
      ])
    )
    expect(result.largeTransactionThresholdCurrencyMode).toBe('per_transaction_currency')
    expect(result.message).toContain(
      'Large-transaction thresholds were evaluated independently within each currency'
    )
    expect(
      result.anomalies.some((anomaly: { type: string }) => anomaly.type === 'duplicate_charge')
    ).toBe(false)
  })

  it('generates forecast output from balances and daily averages', async () => {
    mockQuery
      .mockReturnValueOnce([{ currency: 'USD', total: 100000 }])
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([
        { currency: 'USD', type: 'income', avg_daily: 5000 },
        { currency: 'USD', type: 'expense', avg_daily: 3000 },
      ])
      .mockReturnValueOnce([])

    const result = await getForecastedCashFlow.execute({ days: 2, detail: 'full' })

    expect(result).toMatchObject({
      success: true,
      forecast: {
        currentBalance: 1000,
        dailyBurnRate: 30,
        dailyIncome: 50,
      },
    })
    expect(result.forecast.points).toHaveLength(3)
  })

  it('bases cash-flow forecast only on cash-like account balances', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('balance AS amountCentavos')) {
        return [{ id: 'cash-like', currency: 'USD', amountCentavos: 200000 }]
      }
      if (
        sql.includes('FROM accounts') &&
        sql.includes("type IN ('checking', 'savings', 'cash')")
      ) {
        return [{ currency: 'USD', total: 200000 }]
      }
      if (sql.includes('FROM accounts')) {
        return [{ currency: 'USD', total: 350000 }]
      }
      if (sql.includes('CAST(SUM(amount) AS REAL) / 90.0')) {
        return [
          { currency: 'USD', type: 'income', avg_daily: 5000 },
          { currency: 'USD', type: 'expense', avg_daily: 3000 },
        ]
      }
      if (sql.includes('FROM subscriptions')) {
        return []
      }

      return []
    })

    const result = await getForecastedCashFlow.execute({ days: 1 })

    expect(result).toMatchObject({
      success: true,
      forecast: expect.objectContaining({ currentBalance: 2000 }),
    })
  })

  it('returns a financial health score with weighted subscores', async () => {
    mockQuery
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([
        { currency: 'USD', type: 'income', total: 500000 },
        { currency: 'USD', type: 'expense', total: 300000 },
      ])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([{ currency: 'USD', total: 900000 }])
      .mockReturnValueOnce([{ currency: 'USD', total: 900000 }])
      .mockReturnValueOnce([
        { month: lastSixMonthLabels[0], currency: 'USD', total: 300000 },
        { month: lastSixMonthLabels[1], currency: 'USD', total: 310000 },
        { month: lastSixMonthLabels[2], currency: 'USD', total: 290000 },
        { month: lastSixMonthLabels[3], currency: 'USD', total: 305000 },
        { month: lastSixMonthLabels[4], currency: 'USD', total: 295000 },
        { month: lastSixMonthLabels[5], currency: 'USD', total: 300000 },
      ])
      .mockReturnValueOnce([])

    const result = await getFinancialHealthScore.execute({})

    expect(result.success).toBe(true)
    expect(result.score.overall).toBeGreaterThanOrEqual(0)
    expect(result.score.overall).toBeLessThanOrEqual(100)
    expect(result.score.subscores).toHaveLength(5)
  })

  it('generates a weekly spending recap without persistence', async () => {
    const nativeQueries = vi
      .fn()
      .mockReturnValueOnce([
        { currency: 'USD', type: 'expense', total: 12500 },
        { currency: 'USD', type: 'income', total: 50000 },
      ])
      .mockReturnValueOnce([
        { currency: 'USD', type: 'expense', total: 10000 },
        { currency: 'USD', type: 'income', total: 45000 },
      ])
      .mockReturnValueOnce([{ currency: 'USD', category_name: 'Food', total: 12500, count: 3 }])
      .mockReturnValueOnce([
        { currency: 'USD', description: 'Groceries', amount: 7000, category_name: 'Food' },
      ])

    mockQuery.mockImplementation((sql: string) => {
      if (
        sql.includes('GROUP BY currency, type') ||
        sql.includes('GROUP BY t.currency, t.category_id, c.name') ||
        sql.includes('ORDER BY t.currency ASC, t.amount DESC')
      )
        return nativeQueries()
      // No configured main or dated source rows in this native-output unit fixture.
      return []
    })

    const result = await getSpendingRecap.execute({ type: 'weekly' })

    expect(result).toMatchObject({
      success: true,
      recap: expect.objectContaining({
        type: 'weekly',
        title: expect.stringContaining('Weekly Recap:'),
      }),
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('returns per-currency cash-flow forecasts when balances span currencies', async () => {
    mockQuery
      .mockReturnValueOnce([
        { currency: 'USD', total: 100000 },
        { currency: 'EUR', total: 50000 },
      ])
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([
        { currency: 'USD', type: 'income', avg_daily: 5000 },
        { currency: 'USD', type: 'expense', avg_daily: 3000 },
        { currency: 'EUR', type: 'income', avg_daily: 1500 },
        { currency: 'EUR', type: 'expense', avg_daily: 1000 },
      ])
      .mockReturnValueOnce([{ currency: 'EUR', amount: 3000, billing_cycle: 'monthly' }])

    const result = await getForecastedCashFlow.execute({ days: 2 })

    expect(result).toMatchObject({
      success: true,
      forecast: null,
      forecastsByCurrency: [
        expect.objectContaining({ currency: 'EUR', currentBalance: 500, dailyIncome: 15 }),
        expect.objectContaining({ currency: 'USD', currentBalance: 1000, dailyIncome: 50 }),
      ],
    })
    expect(result.message).toContain('apply no FX conversion')
    expect(result.message).toContain('projection in mainConversion')
  })

  it('returns per-currency financial health scores for mixed currencies', async () => {
    mockQuery
      .mockReturnValueOnce([]) // reporting integrity preflight
      .mockReturnValueOnce([
        { currency: 'USD', type: 'income', total: 500000 },
        { currency: 'USD', type: 'expense', total: 300000 },
        { currency: 'EUR', type: 'income', total: 200000 },
        { currency: 'EUR', type: 'expense', total: 150000 },
      ])
      .mockReturnValueOnce([{ currency: 'EUR', total_balance: 10000 }])
      .mockReturnValueOnce([
        { currency: 'USD', total: 900000 },
        { currency: 'EUR', total: 200000 },
      ])
      .mockReturnValueOnce([
        { currency: 'USD', total: 900000 },
        { currency: 'EUR', total: 450000 },
      ])
      .mockReturnValueOnce([
        { month: lastSixMonthLabels[0], currency: 'USD', total: 300000 },
        { month: lastSixMonthLabels[1], currency: 'USD', total: 310000 },
        { month: lastSixMonthLabels[2], currency: 'USD', total: 290000 },
        { month: lastSixMonthLabels[3], currency: 'USD', total: 305000 },
        { month: lastSixMonthLabels[4], currency: 'USD', total: 295000 },
        { month: lastSixMonthLabels[5], currency: 'USD', total: 300000 },
        { month: lastSixMonthLabels[0], currency: 'EUR', total: 120000 },
        { month: lastSixMonthLabels[1], currency: 'EUR', total: 130000 },
        { month: lastSixMonthLabels[2], currency: 'EUR', total: 125000 },
        { month: lastSixMonthLabels[3], currency: 'EUR', total: 135000 },
        { month: lastSixMonthLabels[4], currency: 'EUR', total: 140000 },
        { month: lastSixMonthLabels[5], currency: 'EUR', total: 150000 },
      ])

    const result = await getFinancialHealthScore.execute({})

    expect(result).toMatchObject({
      success: true,
      score: {
        overall: null,
        mixedCurrency: true,
        omittedSubscores: ['Budget Adherence'],
        scoresByCurrency: [
          expect.objectContaining({ currency: 'EUR' }),
          expect.objectContaining({ currency: 'USD' }),
        ],
      },
    })
    expect(result.message).toContain('Budget adherence is omitted')
  })

  it('generates a weekly mixed-currency recap without cross-currency aggregation', async () => {
    const nativeQueries = vi
      .fn()
      .mockReturnValueOnce([
        { currency: 'USD', type: 'expense', total: 12500 },
        { currency: 'USD', type: 'income', total: 50000 },
        { currency: 'EUR', type: 'expense', total: 9000 },
        { currency: 'EUR', type: 'income', total: 0 },
      ])
      .mockReturnValueOnce([
        { currency: 'USD', type: 'expense', total: 10000 },
        { currency: 'USD', type: 'income', total: 45000 },
        { currency: 'EUR', type: 'expense', total: 7000 },
      ])
      .mockReturnValueOnce([
        { currency: 'USD', category_name: 'Food', total: 12500, count: 3 },
        { currency: 'EUR', category_name: 'Travel', total: 9000, count: 1 },
      ])
      .mockReturnValueOnce([
        { currency: 'EUR', description: 'Train', amount: 9000, category_name: 'Travel' },
        { currency: 'USD', description: 'Groceries', amount: 7000, category_name: 'Food' },
      ])

    mockQuery.mockImplementation((sql: string) => {
      if (
        sql.includes('GROUP BY currency, type') ||
        sql.includes('GROUP BY t.currency, t.category_id, c.name') ||
        sql.includes('ORDER BY t.currency ASC, t.amount DESC')
      )
        return nativeQueries()
      // No configured main or dated source rows in this native-output unit fixture.
      return []
    })

    const result = await getSpendingRecap.execute({ type: 'weekly' })

    expect(result).toMatchObject({
      success: true,
      totalsByCurrency: [
        expect.objectContaining({ currency: 'EUR', totalExpenses: 90 }),
        expect.objectContaining({ currency: 'USD', totalExpenses: 125, totalIncome: 500 }),
      ],
    })
    expect(result.recap.summary).toContain('no FX conversion')
  })

  it('returns contextual education tips from action mappings', async () => {
    const result = await getEducationTip.execute({ action: 'first-budget' })

    expect(result).toMatchObject({
      success: true,
      source: 'action',
      tip: expect.objectContaining({
        id: 'budget-50-30-20',
        topic: 'budgeting',
      }),
    })
  })

  it('rejects impossible recap period dates at the schema boundary', () => {
    const result = getSpendingRecap.schema.safeParse({
      type: 'monthly',
      period: '2026-02-31',
    })

    expect(result.success).toBe(false)
    if (result.success) {
      throw new Error('Expected invalid recap date to fail schema validation')
    }
    expect(result.error.issues[0]?.message).toBe('Date must be a real calendar date')
  })

  it('writes a portfolio review into the notebook', async () => {
    mockNoteExists.mockResolvedValueOnce(false)
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'inv',
          account_id: null,
          account_name: null,
          symbol: 'AAPL',
          name: 'Apple',
          type: 'stock',
          shares: 2,
          quantity_decimal: '2',
          avg_cost_basis: 10000,
          avg_cost_basis_decimal: '100',
          cost_basis_known: 1,
          instrument_key: 'v1|stock|manual|AAPL|XNAS|USD',
          currency: 'USD',
          notes: null,
          created_at: '',
          updated_at: '',
          price_instrument_key: 'v1|stock|manual|AAPL|XNAS|USD',
          price_asset_type: 'stock',
          price_provider: 'manual',
          price_instrument_id: 'AAPL',
          price_exchange: 'XNAS',
          price_quote_currency: 'USD',
          unit_price_decimal: '150',
          quote_date: '2026-04-18',
        },
      ])
      .mockReturnValueOnce([])

    const result = await generatePortfolioReview.execute({ force: false })

    expect(result).toMatchObject({
      success: true,
      summary: expect.objectContaining({
        holdingsCount: 1,
        portfolioValue: 300,
      }),
    })
    expect(mockWriteNote).toHaveBeenCalledTimes(1)
  })

  it('previews manage-investment adds with account name resolution and stable snapshots', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT value FROM settings')) return []
      if (sql.includes('WHERE LOWER(name) = LOWER($1) AND is_archived = 0')) {
        return [{ id: 'acct-broker', name: 'Brokerage', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('SELECT name FROM accounts WHERE id = $1')) {
        return [{ name: 'Brokerage' }]
      }
      return []
    })

    const result = await manageInvestment.execute(
      manageInvestment.schema.parse({
        action: 'add',
        name: 'Vanguard S&P 500 ETF',
        symbol: 'voo',
        type: 'etf',
        currency: 'USD',
        shares: 2.5,
        avgCost: 400.12,
        currentPrice: 410,
        account: 'Brokerage',
        notes: 'Long-term index fund',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'added',
      dryRun: true,
      wouldCreate: {
        accountId: 'acct-broker',
        accountName: 'Brokerage',
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        type: 'etf',
        shares: 2.5,
        avgCost: 400.12,
        avgCostCentavos: 40012,
        costBasisCentavos: 100030,
        currency: 'USD',
        notes: 'Long-term index fund',
        currentPrice: 410,
        currentPriceCentavos: 41000,
        priceCurrency: 'USD',
        marketValueCentavos: 102500,
        gainLossCentavos: 2470,
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('adds manage-investment holdings atomically with audit provenance and dryRun false', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT name FROM accounts WHERE id = $1')) {
        return [{ name: 'Brokerage' }]
      }
      if (sql.includes('FROM accounts WHERE id = $1') && params?.[0] === 'acct-broker') {
        return [{ id: 'acct-broker', currency: 'USD', is_archived: 0 }]
      }
      return []
    })

    const result = await manageInvestment.execute(
      manageInvestment.schema.parse({
        action: 'add',
        name: 'Apple Inc.',
        symbol: 'aapl',
        currency: 'USD',
        shares: 1,
        avgCost: 150,
        currentPrice: 160,
        accountId: 'acct-broker',
        source: 'broker-import',
        note: 'Initial position import',
      })
    )

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO investments'),
      expect.arrayContaining([
        'tx_test_123',
        'acct-broker',
        'AAPL',
        'Apple Inc.',
        'stock',
        1,
        15000,
        'USD',
      ])
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO instrument_prices'),
      expect.arrayContaining(['v1|stock|manual|AAPL||USD', 'AAPL', '160', 'USD'])
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining([
        'investment',
        'tx_test_123',
        'add',
        'broker-import',
        'Initial position import',
      ])
    )
    expect(result).toMatchObject({
      success: true,
      action: 'added',
      dryRun: false,
      investment: {
        id: 'tx_test_123',
        accountId: 'acct-broker',
        accountName: 'Brokerage',
        symbol: 'AAPL',
        avgCost: 150,
        avgCostCentavos: 15000,
        currentPrice: 160,
        currentPriceCentavos: 16000,
      },
    })
  })

  it('previews manage-investment updates without writing', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM investments i')) {
        return [
          {
            id: 'inv-1',
            account_id: 'acct-broker',
            account_name: 'Brokerage',
            symbol: 'AAPL',
            name: 'Apple Inc.',
            type: 'stock',
            shares: 1,
            avg_cost_basis: 15000,
            currency: 'USD',
            notes: null,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
            latest_price: 16000,
            latest_price_currency: 'USD',
            latest_price_date: '2026-05-01',
          },
        ]
      }
      return []
    })

    const result = await manageInvestment.execute(
      manageInvestment.schema.parse({
        action: 'update',
        investmentId: 'inv-1',
        shares: 1.5,
        notes: 'Added fractional share',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'updated',
      dryRun: true,
      wouldUpdate: {
        investmentId: 'inv-1',
        before: { shares: 1, costBasisCentavos: null, notes: null },
        after: { shares: 1.5, costBasisCentavos: null, notes: 'Added fractional share' },
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('updates manage-investment holdings atomically with alias resolution, price history, and audit provenance', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM investments i')) {
        return [
          {
            id: 'inv-1',
            account_id: 'acct-old',
            account_name: 'Old Brokerage',
            symbol: 'AAPL',
            name: 'Apple Inc.',
            type: 'stock',
            shares: 1,
            avg_cost_basis: 15000,
            currency: 'USD',
            notes: null,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
            latest_price: 16000,
            latest_price_currency: 'USD',
            latest_price_date: '2026-05-01',
          },
        ]
      }
      if (sql.includes('SELECT value FROM settings')) {
        return [{ value: JSON.stringify({ brokerage: 'acct-broker' }) }]
      }
      if (sql.includes('SELECT name FROM accounts WHERE id = $1')) {
        return [{ name: 'Brokerage' }]
      }
      if (sql.includes('FROM accounts WHERE id = $1') && params?.[0] === 'acct-broker') {
        return [{ id: 'acct-broker', currency: 'USD', is_archived: 0 }]
      }
      return []
    })

    const result = await manageInvestment.execute(
      manageInvestment.schema.parse({
        action: 'update',
        investmentId: 'inv-1',
        account: 'brokerage',
        shares: 2,
        currentPrice: 175.25,
        source: 'broker-sync',
        note: 'Rebalanced lots',
      })
    )

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPDATE investments SET'),
      expect.arrayContaining(['acct-broker', 2, expect.any(String), 'inv-1'])
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO instrument_prices'),
      expect.arrayContaining(['v1|stock|manual|AAPL||USD', 'AAPL', '175.25', 'USD'])
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['investment', 'inv-1', 'update', 'broker-sync', 'Rebalanced lots'])
    )
    expect(result).toMatchObject({
      success: true,
      action: 'updated',
      dryRun: false,
      investment: {
        id: 'inv-1',
        accountId: 'acct-broker',
        accountName: 'Brokerage',
        shares: 2,
        currentPrice: 175.25,
        currentPriceCentavos: 17525,
      },
    })
  })

  it('previews and deletes manage-investment holdings with audit snapshots', async () => {
    const investmentRow = {
      id: 'inv-1',
      account_id: 'acct-broker',
      account_name: 'Brokerage',
      symbol: 'AAPL',
      name: 'Apple Inc.',
      type: 'stock',
      shares: 1,
      avg_cost_basis: 15000,
      currency: 'USD',
      notes: 'legacy',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      latest_price: null,
      latest_price_currency: null,
      latest_price_date: null,
    }
    mockQuery.mockImplementation((sql: string) =>
      sql.includes('FROM investments i') ? [investmentRow] : []
    )

    const preview = await manageInvestment.execute(
      manageInvestment.schema.parse({ action: 'delete', investmentId: 'inv-1', dryRun: true })
    )

    expect(preview).toMatchObject({
      success: true,
      action: 'would_delete',
      dryRun: true,
      wouldDelete: { id: 'inv-1', symbol: 'AAPL', notes: 'legacy' },
    })
    expect(mockExecute).not.toHaveBeenCalled()

    mockExecute.mockClear()
    mockTransaction.mockClear()

    const result = await manageInvestment.execute(
      manageInvestment.schema.parse({
        action: 'delete',
        investmentId: 'inv-1',
        source: 'operator',
        note: 'Closed position',
        apply: true,
      })
    )

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(1, 'DELETE FROM investments WHERE id = $1', [
      'inv-1',
    ])
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['investment', 'inv-1', 'delete', 'operator', 'Closed position'])
    )
    expect(result).toMatchObject({
      success: true,
      action: 'deleted',
      dryRun: false,
      investment: { id: 'inv-1', symbol: 'AAPL', notes: 'legacy' },
    })
  })

  it('lists investments with filters, price fields, and redaction', async () => {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("key = 'main_currency'")) return []
      if (sql.includes('SELECT value FROM settings')) {
        return [{ value: JSON.stringify({ brokerage: 'acct-broker' }) }]
      }
      if (sql.includes('FROM accounts WHERE id = $1') && params?.[0] === 'acct-broker') {
        return [{ id: 'acct-broker', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('SELECT name FROM accounts WHERE id = $1')) {
        return [{ name: 'Brokerage' }]
      }
      if (sql.includes('FROM investments i')) {
        return [
          {
            id: 'inv-1',
            account_id: 'acct-broker',
            account_name: 'Brokerage',
            symbol: 'VOO',
            name: 'Vanguard S&P 500 ETF',
            type: 'etf',
            shares: 2,
            avg_cost_basis: 40000,
            currency: 'USD',
            notes: 'core holding',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-02T00:00:00.000Z',
            latest_price: 41000,
            latest_price_currency: 'USD',
            latest_price_date: '2026-05-01',
          },
        ]
      }
      return []
    })

    const result = await listInvestments.execute(
      listInvestments.schema.parse({
        type: 'etf',
        account: 'brokerage',
        symbol: 'voo',
        search: 'vanguard',
        redacted: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      count: 1,
      redacted: true,
      filters: { type: 'etf', accountId: 'acct-broker', symbol: 'VOO', search: 'vanguard' },
      investments: [
        {
          id: 'inv-1',
          accountId: 'acct-broker',
          accountName: '[REDACTED]',
          symbol: 'VOO',
          name: '[REDACTED]',
          notes: '[REDACTED]',
          currentPrice: null,
          currentPriceCentavos: null,
          marketValue: null,
          marketValueCentavos: null,
          gainLoss: null,
          gainLossCentavos: null,
        },
      ],
    })
    expect(mockExecute).not.toHaveBeenCalled()
    const listQueryCall = mockQuery.mock.calls.find(([sql]) =>
      String(sql).includes('FROM investments i')
    )
    expect(listQueryCall?.[1]).toEqual([
      'etf',
      'acct-broker',
      'VOO',
      '%vanguard%',
      '%vanguard%',
      '%vanguard%',
      100,
    ])
  })

  it('does not report gain or loss when investment and quote currencies differ', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM investments i')) {
        return [
          {
            id: 'inv-mxn',
            account_id: null,
            account_name: null,
            symbol: 'WALMEX.MX',
            name: 'Walmart de México',
            type: 'stock',
            shares: 2,
            avg_cost_basis: 7000,
            currency: 'MXN',
            notes: null,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-02T00:00:00.000Z',
            latest_price: 7200,
            latest_price_currency: 'USD',
            latest_price_date: '2026-05-01',
          },
        ]
      }
      return []
    })

    const result = await listInvestments.execute(listInvestments.schema.parse({}))

    expect(result).toMatchObject({
      success: true,
      investments: [
        {
          currency: 'MXN',
          priceCurrency: null,
          marketValueCentavos: null,
          gainLoss: null,
          gainLossCentavos: null,
          gainLossPercent: null,
        },
      ],
    })
  })

  it('uses converted cost basis for the same cross-currency ROI fixture as the frontend', async () => {
    const instrumentKey = 'v1|stock|manual|WALMEX.MX|XMEX|USD'
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM investments i')) {
        return [
          {
            id: 'inv-cross-currency',
            account_id: null,
            account_name: null,
            symbol: 'WALMEX.MX',
            name: 'Walmart de México',
            type: 'stock',
            shares: 1,
            quantity_decimal: '1',
            avg_cost_basis: 10000,
            avg_cost_basis_decimal: '100',
            cost_basis_known: 1,
            instrument_key: instrumentKey,
            currency: 'MXN',
            notes: null,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-02T00:00:00.000Z',
            price_instrument_key: instrumentKey,
            price_asset_type: 'stock',
            price_provider: 'manual',
            price_instrument_id: 'WALMEX.MX',
            price_exchange: 'XMEX',
            price_quote_currency: 'USD',
            unit_price_decimal: '10',
            quote_date: '2026-05-01',
          },
        ]
      }
      if (sql.includes('FROM manual_exchange_rates')) {
        return [
          {
            id: 'manual',
            fromCurrency: 'MXN',
            toCurrency: 'USD',
            rateDecimal: '0.05',
            effectiveFrom: '2020-01-01',
            supersedesRateId: null,
            createdAt: '2020-01-01T00:00:00Z',
            sourceNote: null,
          },
        ]
      }
      return []
    })

    const result = await listInvestments.execute(listInvestments.schema.parse({}))

    expect(result).toMatchObject({
      success: true,
      investments: [
        {
          costBasisCentavos: 10000,
          costBasisCurrency: 'MXN',
          convertedCostBasisCentavos: 500,
          priceCurrency: 'USD',
          marketValueCentavos: 1000,
          gainLossCentavos: 500,
          gainLossCurrency: 'USD',
          gainLossPercent: 100,
        },
      ],
    })
  })

  it('returns account-not-found and performs no writes for missing explicit accountId', async () => {
    mockQuery.mockReturnValueOnce([])

    const input = addTransaction.schema.parse({
      amount: 10,
      type: 'expense',
      description: 'Coffee',
      accountId: 'missing-account',
    })

    const result = await addTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message: 'Account missing-account not found.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('allows update-transaction notes to be cleared with an empty string', async () => {
    const existing = {
      id: 'tx-1',
      amount: 1000,
      type: 'expense',
      account_id: 'acct-1',
      category_id: null,
      subcategory_id: null,
      currency: 'GBP',
      description: 'Coffee',
      date: '2026-04-14',
      notes: 'old notes',
      reporting_treatment: 'normal',
      transaction_kind: 'standard',
      is_archived: 0,
      matched_transaction_id: null,
    }
    mockQueryDefault((sql) => {
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) return [existing]
      return undefined
    })

    const input = updateTransaction.schema.parse({
      transactionId: 'tx-1',
      notes: '',
    })

    await updateTransaction.execute(input)

    expect(mockTransaction).toHaveBeenCalled()
    expect(mockTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      mockQuery.mock.invocationCallOrder[0]
    )
    expect(mockExecute).toHaveBeenCalledTimes(2)
    expect(mockExecute.mock.calls[0]?.[0]).toContain('UPDATE transactions SET description')
    expect(mockExecute.mock.calls[0]?.[1]).toEqual(['Coffee', null, null, null, 'normal', 'tx-1'])
    expect(mockExecute.mock.calls[1]?.[0]).toContain('INSERT INTO audit_log')
    expect(mockExecute.mock.calls[1]?.[1]).toEqual(
      expect.arrayContaining(['transaction', 'tx-1', 'correct-metadata'])
    )
  })

  it('clears update-transaction source and note in the audit row metadata', async () => {
    mockQueryDefault((sql) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'GBP' }]
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-1',
            amount: 1000,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            currency: 'GBP',
            description: 'Coffee',
            date: '2026-04-14',
            notes: null,
            source: 'old-source',
            note: 'old audit note',
            transaction_kind: 'standard',
            is_archived: 0,
            matched_transaction_id: null,
          },
        ]
      }
      return undefined
    })

    await updateTransaction.execute(
      updateTransaction.schema.parse({
        transactionId: 'tx-1',
        source: '',
        note: '',
      })
    )

    expect(mockExecute).toHaveBeenCalledTimes(2)
    expect(mockExecute.mock.calls[0]?.[1]).toEqual([
      1000,
      'expense',
      'Coffee',
      null,
      '2026-04-14',
      null,
      'acct-1',
      'GBP',
      null,
      'posted',
      null,
      null,
      null,
      'normal',
      'normal',
      null,
      'tx-1',
    ])
    expect(mockExecute.mock.calls[1]?.[0]).toContain('INSERT INTO audit_log')
    expect(mockExecute.mock.calls[1]?.[1]?.[6]).toBeNull()
    expect(mockExecute.mock.calls[1]?.[1]?.[7]).toBeNull()
  })

  it('preserves a stored historical transaction currency on metadata-only edits', async () => {
    mockQueryDefault((sql) => {
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-legacy',
            amount: 2500,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            subcategory_id: null,
            currency: 'MXN',
            description: 'Museum ticket',
            date: '2025-01-10',
            notes: 'old note',
            reporting_treatment: 'normal',
            transaction_kind: 'standard',
            is_archived: 0,
            matched_transaction_id: null,
          },
        ]
      }
      return undefined
    })

    const result = await updateTransaction.execute(
      updateTransaction.schema.parse({
        transactionId: 'tx-legacy',
        notes: 'updated note',
      })
    )

    expect(mockExecute).toHaveBeenNthCalledWith(1, expect.stringContaining('UPDATE transactions'), [
      'Museum ticket',
      null,
      null,
      'updated note',
      'normal',
      'tx-legacy',
    ])
    expect(String(mockExecute.mock.calls[0]?.[0])).not.toContain('currency')
    expect(result.success).toBe(true)
  })

  it('fails transaction edits when stored currency is unknown', async () => {
    mockQueryDefault((sql) => {
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-legacy',
            amount: 2500,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            currency: null,
            description: 'Museum ticket',
            date: '2025-01-10',
            notes: 'old note',
            transaction_kind: 'standard',
            is_archived: 0,
            matched_transaction_id: null,
          },
        ]
      }
      return undefined
    })

    const result = await updateTransaction.execute(
      updateTransaction.schema.parse({
        transactionId: 'tx-legacy',
        amount: 30,
      })
    )

    expect(result).toEqual({
      success: false,
      reason: 'unknown_transaction_currency',
      message:
        'Transaction "Museum ticket" has no stored currency. Repair or recreate the transaction before editing it.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects an invalid destination account before applying balance changes', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'tx-1',
          amount: 1000,
          type: 'expense',
          account_id: 'acct-1',
          category_id: null,
          currency: 'USD',
          description: 'Coffee',
          date: '2026-04-14',
          notes: 'old notes',
        },
      ])
      .mockReturnValueOnce([]) // no existing FX evidence
      .mockReturnValueOnce([])

    const input = updateTransaction.schema.parse({
      transactionId: 'tx-1',
      accountId: 'missing-account',
    })

    const result = await updateTransaction.execute(input)

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      mockQuery.mock.invocationCallOrder[0]
    )
    expect(mockQuery).toHaveBeenCalledWith(
      'SELECT id, currency, is_archived, account_mode FROM accounts WHERE id = $1 LIMIT 1',
      ['missing-account']
    )
    expect(result).toEqual({
      success: false,
      message: 'Account missing-account not found.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects moving a transaction to an account with a different currency', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'tx-1',
          amount: 1000,
          type: 'expense',
          account_id: 'acct-1',
          category_id: null,
          currency: 'USD',
          description: 'Coffee',
          date: '2026-04-14',
          notes: 'old notes',
        },
      ])
      .mockReturnValueOnce([]) // no existing FX evidence
      .mockReturnValueOnce([{ id: 'acct-2', currency: 'EUR', is_archived: 0 }])

    const result = await updateTransaction.execute(
      updateTransaction.schema.parse({ transactionId: 'tx-1', accountId: 'acct-2' })
    )

    expect(result).toEqual({
      success: false,
      message:
        'Cannot move this transaction from USD to EUR. Cross-currency moves are not supported because they would change amount semantics without FX conversion.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects balance-affecting transaction updates against archived accounts', async () => {
    mockQueryDefault((sql) => {
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-archived-account',
            amount: 1000,
            type: 'expense',
            account_id: 'acct-archived',
            category_id: null,
            currency: 'USD',
            description: 'Old coffee',
            date: '2026-04-14',
            notes: null,
            transaction_kind: 'standard',
            is_archived: 0,
            matched_transaction_id: null,
          },
        ]
      }
      if (sql.includes('FROM accounts') && sql.includes('is_archived = 1')) {
        return [{ id: 'acct-archived', name: 'Archived Checking', is_archived: 1 }]
      }
      return undefined
    })

    const result = await updateTransaction.execute(
      updateTransaction.schema.parse({ transactionId: 'tx-archived-account', amount: 12 })
    )

    expect(result).toEqual({
      success: false,
      reason: 'archived_account_balance_mutation',
      accountIds: ['acct-archived'],
      message:
        'Cannot mutate balances for archived account Archived Checking (acct-archived). Unarchive affected accounts before editing or deleting balance-affecting transactions.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects balance-affecting transaction deletes against archived accounts', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'tx-archived-delete',
          amount: 1000,
          type: 'expense',
          account_id: 'acct-archived',
          currency: 'USD',
          description: 'Old coffee',
          date: '2026-04-14',
        },
      ])
      .mockReturnValueOnce([]) // no existing FX evidence
      .mockReturnValueOnce([{ id: 'acct-archived', currency: 'USD' }])
      .mockReturnValueOnce([{ id: 'acct-archived', name: 'Archived Checking' }])

    const result = await deleteTransaction.execute(
      deleteTransaction.schema.parse({ transactionId: 'tx-archived-delete', apply: true })
    )

    expect(result).toMatchObject({
      success: false,
      reason: 'archived_account_balance_mutation',
      accountIds: ['acct-archived'],
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('revalidates retained recurringRuleId links against the final transaction shape', async () => {
    mockQueryDefault((sql, params) => {
      if (sql.includes('SELECT * FROM transactions WHERE id = $1') && params?.[0] === 'tx-1') {
        return [
          {
            id: 'tx-1',
            amount: 1000,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            currency: 'USD',
            description: 'Coffee',
            date: '2026-04-14',
            notes: null,
            recurring_rule_id: 'rule-1',
          },
        ]
      }
      if (sql.includes('FROM recurring_rules WHERE id = $1') && params?.[0] === 'rule-1') {
        return [{ id: 'rule-1', account_id: 'acct-1', type: 'expense', currency: 'USD' }]
      }
      return undefined
    })

    const result = await updateTransaction.execute(
      updateTransaction.schema.parse({ transactionId: 'tx-1', type: 'income' })
    )

    expect(result).toEqual({
      success: false,
      message: 'Recurring rule rule-1 is for expense transactions, not income.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects unknown categories on update before applying writes', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'tx-1',
          amount: 1000,
          type: 'expense',
          account_id: 'acct-1',
          category_id: null,
          currency: 'USD',
          description: 'Coffee',
          date: '2026-04-14',
          notes: null,
        },
      ])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([])

    const input = updateTransaction.schema.parse({
      transactionId: 'tx-1',
      category: 'Missing category',
    })

    const result = await updateTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Category "Missing category" not found. Use list-categories to pick an existing category name.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('requires explicit accountId when creating a recurring rule with multiple accounts', async () => {
    mockQuery.mockReturnValueOnce([
      { id: 'acct-1', name: 'Checking' },
      { id: 'acct-2', name: 'Savings' },
    ])

    const input = manageRecurringTransaction.schema.parse({
      action: 'create',
      description: 'Rent',
      amount: 1000,
      type: 'expense',
      frequency: 'monthly',
    })

    const result = await manageRecurringTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Multiple accounts found. Provide accountId explicitly so Shikin does not guess the wrong account.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('uses the explicit accountId when creating a recurring rule', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-2', currency: ' usd ', is_archived: 0 }])
      .mockReturnValueOnce([{ name: 'currency' }])

    const input = manageRecurringTransaction.schema.parse({
      action: 'create',
      description: 'Rent',
      amount: 1000,
      type: 'expense',
      frequency: 'monthly',
      anchorKind: 'end_of_month',
      accountId: 'acct-2',
    })

    const result = await manageRecurringTransaction.execute(input)

    expect(mockQuery).toHaveBeenCalledWith(
      'SELECT id, currency, is_archived, account_mode FROM accounts WHERE id = $1 LIMIT 1',
      ['acct-2']
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO recurring_rules'),
      expect.arrayContaining([
        'tx_test_123',
        'Rent',
        100000,
        'expense',
        'monthly',
        'acct-2',
        'USD',
        'end_of_month',
        null,
      ])
    )
    expect(result).toMatchObject({
      success: true,
      rule: {
        id: 'tx_test_123',
        description: 'Rent',
        amount: 1000,
        type: 'expense',
        frequency: 'monthly',
      },
    })
  })

  it('resolves accountId and category when updating a recurring rule', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'rule-1',
          description: 'Rent',
          amount: 100000,
          type: 'expense',
          frequency: 'monthly',
          next_date: '2026-04-01',
          end_date: null,
          account_id: 'acct-1',
          currency: 'USD',
        },
      ])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([{ id: 'cat-rent', name: 'Rent' }])
      .mockReturnValueOnce([{ id: 'acct-2', currency: 'USD', is_archived: 0 }])
      .mockReturnValueOnce([{ name: 'currency' }])
      .mockReturnValueOnce([{ count: 0 }])

    const input = manageRecurringTransaction.schema.parse({
      action: 'update',
      ruleId: 'rule-1',
      category: 'Rent',
      accountId: 'acct-2',
    })

    const result = await manageRecurringTransaction.execute(input)

    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining(
        'UPDATE recurring_rules SET category_id = $1, account_id = $2, currency = $3'
      ),
      ['cat-rent', 'acct-2', 'USD', 'rule-1']
    )
    expect(result).toEqual({
      success: true,
      message: 'Updated recurring rule "Rent".',
    })
  })

  it('rejects moving a recurring rule to an account with a different currency', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'rule-1',
          description: 'Rent',
          amount: 100000,
          type: 'expense',
          frequency: 'monthly',
          account_id: 'acct-1',
          currency: 'USD',
        },
      ])
      .mockReturnValueOnce([{ id: 'acct-2', currency: 'BRL', is_archived: 0 }])

    const result = await manageRecurringTransaction.execute(
      manageRecurringTransaction.schema.parse({
        action: 'update',
        ruleId: 'rule-1',
        accountId: 'acct-2',
      })
    )

    expect(result).toEqual({
      success: false,
      message:
        'Cannot move this recurring rule from USD to BRL. Cross-currency moves are not supported because they would change amount semantics without FX conversion.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('fails recurring-rule account moves when the stored rule currency is unknown', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'rule-legacy',
          description: 'Legacy rent',
          amount: 100000,
          type: 'expense',
          frequency: 'monthly',
          account_id: 'acct-1',
          currency: null,
        },
      ])
      .mockReturnValueOnce([{ id: 'acct-2', currency: 'USD', is_archived: 0 }])

    const result = await manageRecurringTransaction.execute(
      manageRecurringTransaction.schema.parse({
        action: 'update',
        ruleId: 'rule-legacy',
        accountId: 'acct-2',
      })
    )

    expect(result).toEqual({
      success: false,
      reason: 'unknown_rule_currency',
      message:
        'Recurring rule "Legacy rent" has no stored currency. Repair or recreate the rule before moving or materializing it.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects recurring-rule updates when stored currency is unknown even without an account move', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-legacy',
        description: 'Legacy rent',
        amount: 100000,
        type: 'expense',
        frequency: 'monthly',
        account_id: 'acct-1',
        currency: null,
      },
    ])

    const result = await manageRecurringTransaction.execute(
      manageRecurringTransaction.schema.parse({
        action: 'update',
        ruleId: 'rule-legacy',
        notes: 'updated',
      })
    )

    expect(result).toEqual({
      success: false,
      reason: 'unknown_rule_currency',
      message:
        'Recurring rule "Legacy rent" has no stored currency. Repair or recreate the rule before moving or materializing it.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('blocks recurring-rule identity changes when transactions are linked', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'rule-linked',
          description: 'Linked rent',
          amount: 100000,
          type: 'expense',
          frequency: 'monthly',
          account_id: 'acct-1',
          currency: 'USD',
        },
      ])
      .mockReturnValueOnce([{ name: 'currency' }])
      .mockReturnValueOnce([{ count: 2 }])

    const result = await manageRecurringTransaction.execute(
      manageRecurringTransaction.schema.parse({
        action: 'update',
        ruleId: 'rule-linked',
        type: 'income',
      })
    )

    expect(result).toEqual({
      success: false,
      message:
        'Recurring rule rule-linked has 2 linked transactions. Clear or migrate those links before changing the rule account or type.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('unlinks historical transactions before deleting a recurring rule', async () => {
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'rule-delete',
          description: 'Old rent',
          amount: 100000,
          type: 'expense',
          frequency: 'monthly',
          next_date: '2026-01-01',
          active: 1,
        },
      ])
      .mockReturnValueOnce([{ count: 1 }])

    const result = await manageRecurringTransaction.execute(
      manageRecurringTransaction.schema.parse({
        action: 'delete',
        ruleId: 'rule-delete',
        apply: true,
      })
    )

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      'UPDATE transactions SET recurring_rule_id = NULL WHERE recurring_rule_id = $1',
      ['rule-delete']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(2, 'DELETE FROM recurring_rules WHERE id = $1', [
      'rule-delete',
    ])
    expect(result).toEqual({
      success: true,
      message: 'Deleted recurring rule "Old rent" and unlinked 1 transaction.',
    })
  })

  it('lists category rules from the migrated category_rules table', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        pattern: 'coffee',
        category_id: 'cat-1',
        subcategory_id: null,
        confidence: 0.9,
        hit_count: 12,
        category_name: 'Food & Dining',
      },
    ])

    const input = manageCategoryRules.schema.parse({ action: 'list' })
    const result = await manageCategoryRules.execute(input)

    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('FROM category_rules r'))
    expect(result).toEqual({
      success: true,
      rules: [
        {
          id: 'rule-1',
          pattern: 'coffee',
          category_name: 'Food & Dining',
          category_id: 'cat-1',
          hit_count: 12,
          confidence: 0.9,
        },
      ],
      count: 1,
      message: 'Found 1 auto-categorization rule(s).',
    })
  })

  it('creates category rules in the migrated category_rules table', async () => {
    mockQuery.mockReturnValueOnce([{ id: 'cat-1', name: 'Food' }]).mockReturnValueOnce([])

    const input = manageCategoryRules.schema.parse({
      action: 'create',
      pattern: 'Coffee Shop',
      categoryId: 'cat-1',
    })
    const result = await manageCategoryRules.execute(input)

    expect(mockQuery).toHaveBeenCalledWith(
      'SELECT id, pattern, category_id, subcategory_id, hit_count FROM category_rules'
    )
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO category_rules'),
      ['tx_test_123', 'coffee shop', 'cat-1', null]
    )
    expect(result).toEqual({
      success: true,
      message: 'Learned rule: "Coffee Shop" will be categorized automatically.',
    })
  })

  it('deletes category rules from the migrated category_rules table', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        pattern: 'coffee shop',
        category_id: 'cat-food',
        subcategory_id: null,
        confidence: 1,
        hit_count: 3,
        category_name: 'Food',
      },
    ])
    const input = manageCategoryRules.schema.parse({
      action: 'delete',
      ruleId: 'rule-1',
      apply: true,
    })
    const result = await manageCategoryRules.execute(input)

    expect(mockExecute).toHaveBeenCalledWith('DELETE FROM category_rules WHERE id = $1', ['rule-1'])
    expect(result).toEqual({ success: true, message: 'Rule deleted successfully.' })
  })

  it('suggests categories from the migrated category_rules table', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        pattern: 'coffee shop',
        category_id: 'cat-1',
        subcategory_id: null,
        hit_count: 2,
      },
    ])
    mockQuery.mockReturnValueOnce([{ name: 'Food & Dining' }])

    const input = manageCategoryRules.schema.parse({
      action: 'suggest',
      pattern: 'Coffee Shop Downtown',
    })
    const result = await manageCategoryRules.execute(input)

    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('FROM category_rules'))
    expect(mockQuery).toHaveBeenCalledWith('SELECT name FROM categories WHERE id = $1', ['cat-1'])
    expect(result).toEqual({
      success: true,
      suggestion: {
        categoryId: 'cat-1',
        categoryName: 'Food & Dining',
        confidence: 0.8,
      },
      message: 'Suggested category for "Coffee Shop Downtown" with 80% confidence.',
    })
  })

  it('rejects unsupported transfer recurring rules', async () => {
    const input = manageRecurringTransaction.schema.parse({
      action: 'create',
      description: 'Move to savings',
      amount: 100,
      type: 'transfer',
      frequency: 'monthly',
      accountId: 'acct-1',
    })

    const result = await manageRecurringTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      reason: 'unsupported_recurring_transfer',
      message:
        'Recurring transfers are not supported yet. Create separate recurring income/expense rules until destination-account support is fully implemented.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('materializes due recurring transactions, updates balances, and advances next_date', async () => {
    const dueDate = dayjs().format('YYYY-MM-DD')
    const nextDueDate = dayjs().add(1, 'month').format('YYYY-MM-DD')

    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        account_id: 'acct-1',
        currency: 'CAD',
        account_currency: 'CAD',
        account_is_archived: 0,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        description: 'Coffee subscription',
        notes: 'monthly',
        next_date: dueDate,
        frequency: 'monthly',
        // Anchored like a rule saved today, so the 29th-31st need no legacy fallback.
        anchor_kind: 'fixed_day',
        anchor_day: dayjs().date(),
        end_date: null,
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPDATE recurring_rules SET active = $1, next_date = $2'),
      [1, nextDueDate, 'rule-1', dueDate]
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO transactions'),
      [
        'tx_test_123',
        'acct-1',
        'cat-1',
        null,
        'expense',
        1250,
        'CAD',
        'Coffee subscription',
        'monthly',
        dueDate,
        '[]',
        null,
        'rule-1',
      ]
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [-1250, 'acct-1']
    )
    expect(result).toEqual({
      success: true,
      created: 1,
      message: 'Created 1 transaction(s) from recurring rules.',
    })
  })

  it('rejects materializing recurring rules attached to archived accounts', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-archived',
        account_id: 'acct-old',
        currency: 'USD',
        account_currency: 'USD',
        account_is_archived: 1,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        description: 'Old account subscription',
        notes: null,
        next_date: '2026-04-15',
        frequency: 'monthly',
        end_date: null,
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(result).toEqual({
      success: false,
      reason: 'account_archived',
      message:
        'Recurring rule "Old account subscription" points at archived account acct-old. Unarchive the account or pause the rule before materializing it.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('treats recurring rule and account currencies with casing or whitespace drift as equivalent', async () => {
    const dueDate = dayjs().format('YYYY-MM-DD')

    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        account_id: 'acct-1',
        currency: ' cad ',
        account_currency: 'CAD',
        account_is_archived: 0,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        description: 'Coffee subscription',
        notes: 'monthly',
        next_date: dueDate,
        frequency: 'monthly',
        // Anchored like a rule saved today, so the 29th-31st need no legacy fallback.
        anchor_kind: 'fixed_day',
        anchor_day: dayjs().date(),
        end_date: null,
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(result).toEqual({
      success: true,
      created: 1,
      message: 'Created 1 transaction(s) from recurring rules.',
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO transactions'),
      [
        'tx_test_123',
        'acct-1',
        'cat-1',
        null,
        'expense',
        1250,
        'CAD',
        'Coffee subscription',
        'monthly',
        dueDate,
        '[]',
        null,
        'rule-1',
      ]
    )
  })

  it('blocks account currency changes while linked monetary rows still depend on the account', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT * FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', name: 'Checking', currency: 'USD', is_archived: 0 }]
      }
      if (sql.includes('FROM recurring_rules')) return [{ count: 2 }]
      if (sql.includes('SELECT balance FROM accounts')) return [{ balance: 0 }]
      if (sql.includes('COUNT(*) as count')) return [{ count: 0 }]
      return []
    })

    const input = updateAccount.schema.parse({
      accountId: 'acct-1',
      currency: 'EUR',
    })

    const result = await updateAccount.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Cannot change this account currency while 2 linked monetary references still point at the account. Create a new account or explicitly migrate the referenced data so amounts do not silently change meaning.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('allows account currency updates when no linked monetary rows exist', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT * FROM accounts WHERE id = $1')) {
        return [{ id: 'acct-1', name: 'Checking', currency: 'EUR', is_archived: 0 }]
      }
      if (sql.includes('SELECT balance FROM accounts')) return [{ balance: 0 }]
      if (sql.includes('COUNT(*) as count')) return [{ count: 0 }]
      return []
    })

    const input = updateAccount.schema.parse({
      accountId: 'acct-1',
      currency: 'USD',
    })

    const result = await updateAccount.execute(input)

    expect(result).toMatchObject({
      success: true,
      message: 'Updated account "Checking".',
    })
    expect(mockExecute).toHaveBeenCalledTimes(2)
  })

  it('rejects recurring-rule creation when the linked account currency is invalid after normalization', async () => {
    mockQuery
      .mockReturnValueOnce([{ id: 'acct-2', currency: '   ', is_archived: 0 }])
      .mockReturnValueOnce([{ name: 'currency' }])

    const input = manageRecurringTransaction.schema.parse({
      action: 'create',
      description: 'Rent',
      amount: 1000,
      type: 'expense',
      frequency: 'monthly',
      accountId: 'acct-2',
    })

    const result = await manageRecurringTransaction.execute(input)

    expect(result).toEqual({
      success: false,
      message:
        'Account acct-2 has no valid stored currency. Repair the account currency before creating or updating recurring rules.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('fails materialization when a due recurring rule has unknown currency', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-legacy',
        description: 'Legacy rent',
        account_id: 'acct-1',
        currency: null,
        account_currency: 'USD',
        account_is_archived: 0,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        notes: 'monthly',
        next_date: '2026-04-15',
        frequency: 'monthly',
        end_date: null,
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(result).toEqual({
      success: false,
      reason: 'unknown_rule_currency',
      message:
        'Recurring rule "Legacy rent" has no stored currency. Repair or recreate the rule before moving or materializing it.',
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('fails materialization for any due transfer recurring rule', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-transfer',
        description: 'Move to savings',
        account_id: 'acct-1',
        currency: 'USD',
        account_currency: 'USD',
        account_is_archived: 0,
        to_account_id: 'acct-2',
        category_id: null,
        type: 'transfer',
        amount: 1250,
        notes: 'monthly',
        next_date: '2026-04-15',
        frequency: 'monthly',
        end_date: null,
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(result).toEqual({
      success: false,
      reason: 'unsupported_recurring_transfer',
      message:
        'Recurring transfers are not supported yet. Create separate recurring income/expense rules until destination-account support is fully implemented. Pause the existing transfer rule to unblock materialization.',
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('fails materialization when stored rule currency no longer matches the linked account currency', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        description: 'Coffee subscription',
        account_id: 'acct-1',
        currency: 'USD',
        account_currency: 'EUR',
        account_is_archived: 0,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        notes: 'monthly',
        next_date: '2026-04-15',
        frequency: 'monthly',
        end_date: null,
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(result).toEqual({
      success: false,
      reason: 'rule_account_currency_mismatch',
      message:
        'Recurring rule "Coffee subscription" has stored currency USD but the linked account is now EUR. Repair or recreate the rule before materializing it.',
    })
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('skips materialization when another runner already claimed the due occurrence', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        account_id: 'acct-1',
        currency: 'CAD',
        account_currency: 'CAD',
        account_is_archived: 0,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        description: 'Coffee subscription',
        notes: 'monthly',
        next_date: '2026-04-15',
        frequency: 'monthly',
        end_date: null,
      },
    ])
    mockExecute.mockReturnValueOnce({ rowsAffected: 0, lastInsertId: 1 })

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('WHERE id = $3 AND active = 1 AND next_date = $4'),
      [1, '2026-05-15', 'rule-1', '2026-04-15']
    )
    expect(result).toEqual({
      success: true,
      created: 0,
      message: 'No recurring transactions were due.',
    })
  })

  it('materializes recurring transactions with the stored rule currency when the linked account still matches', async () => {
    const dueDate = dayjs().format('YYYY-MM-DD')
    const nextDueDate = dayjs().add(1, 'month').format('YYYY-MM-DD')

    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        account_id: 'acct-1',
        currency: 'USD',
        account_currency: 'USD',
        account_is_archived: 0,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        description: 'Coffee subscription',
        notes: 'monthly',
        next_date: dueDate,
        frequency: 'monthly',
        // Anchored like a rule saved today, so the 29th-31st need no legacy fallback.
        anchor_kind: 'fixed_day',
        anchor_day: dayjs().date(),
        end_date: null,
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPDATE recurring_rules SET active = $1, next_date = $2'),
      [1, nextDueDate, 'rule-1', dueDate]
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO transactions'),
      [
        'tx_test_123',
        'acct-1',
        'cat-1',
        null,
        'expense',
        1250,
        'USD',
        'Coffee subscription',
        'monthly',
        dueDate,
        '[]',
        null,
        'rule-1',
      ]
    )
    expect(result).toMatchObject({ success: true, created: 1 })
  })

  it('deactivates recurring rules past their end date without creating transactions', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'rule-1',
        account_id: 'acct-1',
        currency: 'USD',
        account_currency: 'USD',
        account_is_archived: 0,
        category_id: 'cat-1',
        type: 'expense',
        amount: 1250,
        description: 'Expired rule',
        notes: null,
        next_date: '2026-04-01',
        frequency: 'monthly',
        end_date: '2026-03-01',
      },
    ])

    const result = await materializeRecurring.execute(materializeRecurring.schema.parse({}))

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE recurring_rules SET active = 0'),
      ['rule-1', '2026-04-01']
    )
    expect(result).toEqual({
      success: true,
      created: 0,
      message: 'No recurring transactions were due.',
    })
  })

  it('wraps update-transaction balance and row writes in a transaction', async () => {
    mockQueryDefault((sql) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'JPY' }]
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-1',
            amount: 1000,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            currency: 'JPY',
            description: 'Coffee',
            date: '2026-04-14',
            notes: 'old notes',
            transaction_kind: 'standard',
            is_archived: 0,
            matched_transaction_id: null,
          },
        ]
      }
      return undefined
    })

    const input = updateTransaction.schema.parse({
      transactionId: 'tx-1',
      amount: 12,
      description: 'Lunch',
    })

    const result = await updateTransaction.execute(input)

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      mockQuery.mock.invocationCallOrder[0]
    )
    expect(mockExecute).toHaveBeenCalledTimes(3)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [-200, 'acct-1']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(2, expect.stringContaining('UPDATE transactions'), [
      1200,
      'expense',
      'Lunch',
      null,
      '2026-04-14',
      'old notes',
      'acct-1',
      'JPY',
      null,
      'posted',
      null,
      null,
      null,
      'normal',
      'normal',
      null,
      'tx-1',
    ])
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.any(Array)
    )
    expect(result).toMatchObject({
      success: true,
      dryRun: false,
      transaction: {
        id: 'tx-1',
        amount: 12,
        type: 'expense',
        description: 'Lunch',
        date: '2026-04-14',
      },
    })
  })

  it('previews update-transaction dry-runs without writing', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-1',
            amount: 1000,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            currency: 'USD',
            description: 'Coffee',
            date: '2026-04-14',
            notes: 'old notes',
            status: 'posted',
            source: 'mcp',
            note: 'old audit note',
            recurring_rule_id: null,
          },
        ]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      if (sql.includes('SELECT id, name FROM accounts') && !sql.includes('is_archived = 1')) {
        return [{ id: 'acct-1', name: 'Checking' }]
      }
      return []
    })

    const result = await updateTransaction.execute(
      updateTransaction.schema.parse({
        transactionId: 'tx-1',
        amount: 12,
        description: 'Lunch',
        dryRun: true,
      })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      wouldUpdate: {
        transactionId: 'tx-1',
        before: { amount: 10, amountCentavos: 1000, description: 'Coffee' },
        after: { amount: 12, amountCentavos: 1200, description: 'Lunch' },
        validation: { status: 'posted', currency: 'USD', recurringRuleId: null },
        balanceImpact: {
          affectsBalances: true,
          deltas: [
            {
              accountId: 'acct-1',
              deltaCentavos: -200,
              previousBalanceCentavos: 5000,
              newBalanceCentavos: 4800,
            },
          ],
          accounts: [
            {
              accountId: 'acct-1',
              accountName: 'Checking',
              previousBalance: 50,
              newBalance: 48,
              delta: -2,
            },
          ],
        },
        balanceDeltas: [
          {
            accountId: 'acct-1',
            deltaCentavos: -200,
            previousBalanceCentavos: 5000,
            newBalanceCentavos: 4800,
          },
        ],
        auditPreview: { entity: 'transaction', action: 'update' },
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('aborts update-transaction when the final row update does not affect exactly one row', async () => {
    mockQueryDefault((sql) => {
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-1',
            amount: 1000,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            currency: 'USD',
            description: 'Coffee',
            date: '2026-04-14',
            notes: 'old notes',
            transaction_kind: 'standard',
            is_archived: 0,
            matched_transaction_id: null,
          },
        ]
      }
      return undefined
    })
    mockExecute
      .mockReturnValueOnce({ rowsAffected: 1, lastInsertId: 1 })
      .mockReturnValueOnce({ rowsAffected: 0, lastInsertId: 1 })

    const input = updateTransaction.schema.parse({
      transactionId: 'tx-1',
      amount: 12,
    })

    await expect(updateTransaction.execute(input)).rejects.toThrow(
      'Transaction tx-1 could not be updated safely.'
    )
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledTimes(2)
  })

  it('wraps delete-transaction balance and row deletion in a transaction', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'tx-1',
        amount: 1000,
        type: 'expense',
        account_id: 'acct-1',
        currency: 'USD',
        description: 'Coffee',
        date: '2026-04-14',
      },
    ])

    const input = deleteTransaction.schema.parse({
      transactionId: 'tx-1',
      apply: true,
    })

    const result = await deleteTransaction.execute(input)

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockQuery).toHaveBeenCalledWith('SELECT * FROM transactions WHERE id = $1', ['tx-1'])
    expect(mockExecute).toHaveBeenCalledTimes(3)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [1000, 'acct-1']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(2, 'DELETE FROM transactions WHERE id = $1', [
      'tx-1',
    ])
    expect(mockExecute).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.any(Array)
    )
    expect(result).toEqual({
      success: true,
      dryRun: false,
      message: 'Deleted expense: USD 10.00 "Coffee" from 2026-04-14',
    })
  })

  it('previews delete-transaction dry-runs without writing', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT id, currency, account_mode FROM accounts'))
        return [{ id: 'acct-1', currency: 'USD' }]
      if (sql.includes('SELECT * FROM transactions WHERE id = $1')) {
        return [
          {
            id: 'tx-1',
            amount: 1000,
            type: 'expense',
            account_id: 'acct-1',
            category_id: null,
            transfer_to_account_id: null,
            currency: 'USD',
            description: 'Coffee',
            date: '2026-04-14',
            notes: null,
            status: 'posted',
            source: null,
            note: null,
            recurring_rule_id: null,
          },
        ]
      }
      if (sql.includes('SELECT id, balance FROM accounts')) {
        return [{ id: 'acct-1', balance: 5000 }]
      }
      if (sql.includes('SELECT id, name FROM accounts') && !sql.includes('is_archived = 1')) {
        return [{ id: 'acct-1', name: 'Checking' }]
      }
      return []
    })

    const result = await deleteTransaction.execute(
      deleteTransaction.schema.parse({ transactionId: 'tx-1', dryRun: true })
    )

    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      wouldDelete: {
        transactionId: 'tx-1',
        transaction: { amount: 10, amountCentavos: 1000, description: 'Coffee' },
        balanceImpact: {
          affectsBalances: true,
          deltas: [
            {
              accountId: 'acct-1',
              deltaCentavos: 1000,
              previousBalanceCentavos: 5000,
              newBalanceCentavos: 6000,
            },
          ],
          accounts: [
            {
              accountId: 'acct-1',
              accountName: 'Checking',
              previousBalance: 50,
              newBalance: 60,
              delta: 10,
            },
          ],
        },
        balanceDeltas: [
          {
            accountId: 'acct-1',
            deltaCentavos: 1000,
            previousBalanceCentavos: 5000,
            newBalanceCentavos: 6000,
          },
        ],
        auditPreview: { entity: 'transaction', action: 'delete' },
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('reverses both accounts when deleting a transfer transaction', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'tx-transfer',
        amount: 2500,
        type: 'transfer',
        account_id: 'acct-checking',
        transfer_to_account_id: 'acct-savings',
        currency: 'USD',
        description: 'Move cash',
        date: '2026-04-14',
      },
    ])

    const input = deleteTransaction.schema.parse({
      transactionId: 'tx-transfer',
      apply: true,
    })

    const result = await deleteTransaction.execute(input)

    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(mockExecute).toHaveBeenCalledTimes(4)
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [2500, 'acct-checking']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE accounts SET balance = balance + $1'),
      [-2500, 'acct-savings']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(3, 'DELETE FROM transactions WHERE id = $1', [
      'tx-transfer',
    ])
    expect(mockExecute).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.any(Array)
    )
    expect(result).toEqual({
      success: true,
      dryRun: false,
      message: 'Deleted transfer: USD 25.00 "Move cash" from 2026-04-14',
    })
  })

  it('adds transaction tags with normalized matching and audit metadata', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'tx-1',
        account_id: 'acct-1',
        category_id: null,
        transfer_to_account_id: null,
        type: 'expense',
        amount: 2500,
        currency: 'USD',
        description: 'Office supplies',
        notes: null,
        status: 'posted',
        source: null,
        note: null,
        recurring_rule_id: null,
        tags: '["Business"]',
        date: '2026-05-01',
      },
    ])

    const result = await tagTransaction.execute(
      tagTransaction.schema.parse({
        transactionId: 'tx-1',
        tag: 'Tax Prep',
        source: 'mcp',
        note: 'Classified for taxes',
      })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'tagged',
      changed: true,
      transaction: {
        id: 'tx-1',
        tags: ['Business', 'Tax Prep'],
        tagDetails: [
          { key: 'business', label: 'Business' },
          { key: 'tax prep', label: 'Tax Prep' },
        ],
      },
    })
    expect(mockExecute).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('UPDATE transactions SET tags = $1'),
      ['["Business","Tax Prep"]', 'tx-1']
    )
    expect(mockExecute).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['transaction', 'tx-1', 'tag', 'mcp', 'Classified for taxes'])
    )
  })

  it('previews transaction tag removal without writing', async () => {
    mockQuery.mockReturnValueOnce([
      {
        id: 'tx-1',
        account_id: 'acct-1',
        category_id: null,
        transfer_to_account_id: null,
        type: 'expense',
        amount: 2500,
        currency: 'USD',
        description: 'Office supplies',
        notes: null,
        status: 'posted',
        source: null,
        note: null,
        recurring_rule_id: null,
        tags: '["Business","Tax Prep"]',
        date: '2026-05-01',
      },
    ])

    const result = await untagTransaction.execute(
      untagTransaction.schema.parse({ transactionId: 'tx-1', tag: 'tax prep', dryRun: true })
    )

    expect(result).toMatchObject({
      success: true,
      action: 'untagged',
      dryRun: true,
      changed: true,
      wouldUpdate: {
        before: { tags: ['Business', 'Tax Prep'] },
        after: { tags: ['Business'] },
      },
    })
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('filters query-transactions by tag and preserves display labels', async () => {
    const pageRow = {
      id: 'tx-1',
      description: 'Office supplies',
      amount: 2500,
      currency: 'USD',
      type: 'expense',
      date: '2026-05-01',
      created_at: '2026-05-01T00:00:00.000Z',
      notes: null,
      status: 'posted',
      source: null,
      note: null,
      recurring_rule_id: null,
      tags: '["Business"]',
      category_name: 'Uncategorized',
      account_name: 'Checking',
      transfer_to_account_id: null,
      transfer_to_account_name: null,
    }
    mockQueryDefault((sql) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.startsWith('SELECT t.id, t.tags FROM transactions t')) return [pageRow]
      if (sql.includes('FROM transaction_splits')) return []
      if (sql.includes('FROM transactions t')) return [pageRow]
      return undefined
    })

    const result = await queryTransactions.execute(
      queryTransactions.schema.parse({ tag: 'business', limit: 1 })
    )

    expect(result).toMatchObject({
      success: true,
      count: 1,
      totalMatched: 1,
      hasMore: false,
      dataRevision: 1,
      transactions: [
        {
          id: 'tx-1',
          tags: ['Business'],
          tagDetails: [{ key: 'business', label: 'Business' }],
        },
      ],
    })
  })

  it('lists transaction tags with usage counts', async () => {
    mockQuery.mockReturnValueOnce([
      { id: 'tx-1', date: '2026-05-01', tags: '["Business","Tax"]' },
      { id: 'tx-2', date: '2026-05-03', tags: '[{"key":"business","label":"Business"}]' },
      { id: 'tx-3', date: '2026-05-02', tags: '' },
    ])

    const result = await listTags.execute(listTags.schema.parse({}))

    expect(result).toEqual({
      tags: [
        { key: 'business', label: 'Business', count: 2, lastUsedDate: '2026-05-03' },
        { key: 'tax', label: 'Tax', count: 1, lastUsedDate: '2026-05-01' },
      ],
      count: 2,
      message: 'Found 2 tags.',
    })
  })

  it('filters query-transactions by source or destination transfer account', async () => {
    const pageRow = {
      id: 'tx-transfer',
      description: 'Card payment',
      amount: 5000,
      type: 'transfer',
      date: '2026-04-14',
      created_at: '2026-04-14T00:00:00.000Z',
      notes: null,
      category_name: 'Uncategorized',
      account_name: 'Checking',
      transfer_to_account_id: 'acct-card',
      transfer_to_account_name: 'Visa',
    }
    let countQuery: { sql: string; params?: unknown[] } | undefined
    mockQueryDefault((sql, params) => {
      if (sql.includes('FROM app_data_state')) return [appDataState]
      if (sql.includes('COUNT(*)')) {
        countQuery = { sql, params: params?.slice() }
        return [{ count: 1 }]
      }
      if (sql.includes('FROM transaction_splits')) return []
      if (sql.includes('FROM transactions t')) return [pageRow]
      return undefined
    })

    const input = queryTransactions.schema.parse({ accountId: 'acct-card', limit: 5 })
    const result = await queryTransactions.execute(input)

    const pageCall = mockQuery.mock.calls.find((call) => String(call[0]).includes('LIMIT $'))
    expect(countQuery?.sql).toContain('(t.account_id = $1 OR t.transfer_to_account_id = $2)')
    expect(countQuery?.params).toEqual(['acct-card', 'acct-card'])
    expect(pageCall?.[0]).toContain('(t.account_id = $1 OR t.transfer_to_account_id = $2)')
    expect(pageCall?.[1]).toEqual(['acct-card', 'acct-card', 6])
    expect(result).toMatchObject({
      success: true,
      count: 1,
      totalMatched: 1,
      hasMore: false,
      dataRevision: 1,
      transactions: [
        {
          id: 'tx-transfer',
          transferToAccountId: 'acct-card',
          transferToAccount: 'Visa',
        },
      ],
    })
  })

  it('uses an exact effective-dated manual direct rate for currency conversion', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM manual_exchange_rates')) {
        return [
          {
            id: 'usd-brl-2025',
            fromCurrency: 'USD',
            toCurrency: 'BRL',
            rateDecimal: '5.123456789',
            effectiveFrom: '2025-09-14',
            supersedesRateId: null,
            createdAt: '2025-09-14T00:00:00Z',
            sourceNote: 'Manual quote',
          },
          {
            id: 'future',
            fromCurrency: 'USD',
            toCurrency: 'BRL',
            rateDecimal: '6',
            effectiveFrom: '2025-09-16',
            supersedesRateId: null,
            createdAt: '2025-09-16T00:00:00Z',
            sourceNote: null,
          },
        ]
      }
      return []
    })

    const result = await convertCurrency.execute({
      amount: 10,
      from: 'usd',
      to: 'brl',
      asOfDate: '2025-09-15',
    })

    expect(result).toEqual({
      amount: 10,
      from: 'USD',
      to: 'BRL',
      convertedAmount: 51.23,
      rate: 5.123456789,
      message: '10 USD = 51.23 BRL (USD->BRL, effective 2025-09-14)',
      convertedAmountCentavos: 5123,
      rateDecimal: '5.123456789',
      asOfDate: '2025-09-15',
      effectiveFrom: '2025-09-14',
      rateId: 'usd-brl-2025',
      direction: 'USD->BRL',
      complete: true,
      missingReason: null,
    })
  })

  it('preserves same-currency legacy values and adds exact 1:1 provenance without a rate row', async () => {
    const result = await convertCurrency.execute({
      amount: 1.005,
      from: 'usd',
      to: 'usd',
      asOfDate: '2025-09-15',
    })

    expect(result).toEqual({
      amount: 1.005,
      from: 'USD',
      to: 'USD',
      convertedAmount: 1.005,
      rate: 1,
      message: '1.005 USD = 1.005 USD (same currency)',
      convertedAmountCentavos: 101,
      rateDecimal: '1',
      asOfDate: '2025-09-15',
      effectiveFrom: null,
      rateId: null,
      direction: 'USD->USD',
      complete: true,
      missingReason: null,
    })
  })

  it('returns compatible null legacy fields when no direct manual rate exists', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM manual_exchange_rates')) {
        return [
          {
            id: 'inverse-only',
            fromCurrency: 'BRL',
            toCurrency: 'USD',
            rateDecimal: '0.2',
            effectiveFrom: '2025-09-14',
            supersedesRateId: null,
            createdAt: '2025-09-14T00:00:00Z',
            sourceNote: null,
          },
        ]
      }
      return []
    })

    const result = await convertCurrency.execute({
      amount: 10,
      from: 'USD',
      to: 'BRL',
      asOfDate: '2025-09-15',
    })

    expect(result).toEqual({
      amount: 10,
      from: 'USD',
      to: 'BRL',
      convertedAmount: null,
      rate: null,
      message: 'No manual direct exchange rate found for USD->BRL as of 2025-09-15.',
      convertedAmountCentavos: null,
      rateDecimal: null,
      asOfDate: '2025-09-15',
      effectiveFrom: null,
      rateId: null,
      direction: 'USD->BRL',
      complete: false,
      missingReason: 'missing_direct_rate',
    })
  })

  it('still accepts non-fiat account asset codes like USDT', () => {
    const parsed = createAccount.schema.parse({
      name: 'Crypto Wallet',
      type: 'crypto',
      currency: 'usdt',
    })

    expect(parsed.currency).toBe('USDT')
  })
})
