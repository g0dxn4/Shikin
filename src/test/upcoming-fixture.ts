import Database from 'better-sqlite3'

/** Real in-memory SQLite behind the `@/lib/database` adapter for schedule tests. */
let current: Database.Database | null = null
export const sqlLog: string[] = []

function database() {
  if (!current) throw new Error('Upcoming test database is not open.')
  return current
}

// The app writes `$1, $2…` in textual bind order; the browser adapter replaces each with `?`.
const positional = (sql: string) => sql.replace(/\$(\d+)/g, '?')

async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  sqlLog.push(sql)
  return database()
    .prepare(positional(sql))
    .all(...params) as T[]
}

async function execute(sql: string, params: unknown[] = []) {
  sqlLog.push(sql)
  const result = database()
    .prepare(positional(sql))
    .run(...params)
  return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
}

export const databaseAdapter = {
  query,
  execute,
  withTransaction: async <T>(
    fn: (tx: { query: typeof query; execute: typeof execute }) => Promise<T>
  ) => {
    database().exec('BEGIN')
    try {
      const result = await fn({ query, execute })
      database().exec('COMMIT')
      return result
    } catch (error) {
      database().exec('ROLLBACK')
      throw error
    }
  },
  materializeRecurringTransactionsBrowser: async () => {
    throw new Error('Schedule reads must never materialize recurring transactions.')
  },
}

export function openUpcomingDatabase() {
  current?.close()
  sqlLog.length = 0
  current = new Database(':memory:')
  current.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, type TEXT, currency TEXT,
      balance INTEGER DEFAULT 0, account_mode TEXT DEFAULT 'transactional', is_archived INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, color TEXT, type TEXT);
    CREATE TABLE recurring_rules (id TEXT PRIMARY KEY, description TEXT, amount INTEGER, currency TEXT,
      type TEXT, frequency TEXT, next_date TEXT, end_date TEXT, account_id TEXT, to_account_id TEXT,
      category_id TEXT, subcategory_id TEXT, tags TEXT DEFAULT '', notes TEXT, active INTEGER DEFAULT 1,
      anchor_kind TEXT, anchor_day INTEGER, created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '');
    CREATE TABLE transactions (id TEXT PRIMARY KEY, account_id TEXT, recurring_rule_id TEXT, date TEXT,
      description TEXT, amount INTEGER, currency TEXT, type TEXT, status TEXT DEFAULT 'posted',
      ledger_treatment TEXT DEFAULT 'normal', reporting_treatment TEXT DEFAULT 'normal',
      transaction_kind TEXT DEFAULT 'standard', is_archived INTEGER DEFAULT 0);
    CREATE TABLE credit_card_statements (id TEXT PRIMARY KEY, account_id TEXT, statement_start_date TEXT,
      statement_end_date TEXT, due_date TEXT, statement_balance INTEGER DEFAULT 0,
      minimum_payment INTEGER DEFAULT 0, paid_amount INTEGER DEFAULT 0,
      unattributed_paid_amount INTEGER DEFAULT 0, currency TEXT, status TEXT DEFAULT 'open');
    CREATE TABLE card_statement_payment_links (id TEXT PRIMARY KEY, statement_id TEXT, transaction_id TEXT,
      original_statement_id TEXT, original_transaction_id TEXT, amount INTEGER, voided_at TEXT);
  `)
  return current
}

export function closeUpcomingDatabase() {
  current?.close()
  current = null
}

function insert(table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row)
  database()
    .prepare(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
    )
    .run(...Object.values(row))
}

export function addAccount(row: { id: string; name: string } & Record<string, unknown>) {
  insert('accounts', { type: 'checking', currency: 'USD', ...row })
}

export function addRule(row: { id: string; description: string } & Record<string, unknown>) {
  insert('recurring_rules', {
    amount: 1000,
    currency: 'USD',
    type: 'expense',
    frequency: 'monthly',
    next_date: '2028-02-01',
    account_id: 'checking',
    anchor_kind: 'fixed_day',
    anchor_day: Number(String(row.next_date ?? '2028-02-01').slice(8)),
    ...row,
  })
}

export function addTransaction(
  row: { id: string; recurring_rule_id: string; date: string } & Record<string, unknown>
) {
  insert('transactions', {
    account_id: 'checking',
    description: row.id,
    amount: 1000,
    currency: 'USD',
    type: 'expense',
    ...row,
  })
}

export function addStatement(
  row: { id: string; account_id: string; due_date: string } & Record<string, unknown>
) {
  insert('credit_card_statements', {
    statement_end_date: row.due_date,
    currency: 'USD',
    ...row,
  })
}

export function addLink(
  row: { id: string; statement_id: string | null; amount: unknown } & Record<string, unknown>
) {
  insert('card_statement_payment_links', {
    transaction_id: `${row.id}-tx`,
    original_statement_id: row.statement_id,
    original_transaction_id: `${row.id}-tx`,
    ...row,
  })
}

export function tableCounts() {
  return Object.fromEntries(
    [
      'recurring_rules',
      'transactions',
      'credit_card_statements',
      'card_statement_payment_links',
    ].map((table) => [
      table,
      Number(database().prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()),
    ])
  )
}
