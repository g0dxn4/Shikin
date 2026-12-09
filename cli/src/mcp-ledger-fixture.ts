import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { createStorageContext } from './app-data-dir.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

/**
 * Creates the migrated SQLite ledger and notebook the MCP read sweeps run against, in the
 * current (disposable) storage root, and returns the database path.
 */
export function seedMcpFixtureLedger(): string {
  const { databasePath, notebookDir } = createStorageContext()
  mkdirSync(dirname(databasePath), { recursive: true })
  mkdirSync(notebookDir, { recursive: true })
  writeFileSync(join(notebookDir, 'fixture.md'), '# Fixture note\n')
  const db = new Database(databasePath)
  try {
    db.pragma('foreign_keys = ON')
    runHostedTestMigrations(db)
    db.exec(`
      INSERT INTO settings (key, value) VALUES ('main_currency', 'USD');
      INSERT INTO accounts (id, name, type, currency, balance)
        VALUES ('bank', 'Fixture Bank', 'checking', 'USD', 8750);
      INSERT INTO accounts (id, name, type, currency, balance, credit_limit, statement_closing_day, payment_due_day)
        VALUES ('card', 'Fixture Card', 'credit_card', 'USD', -4000, 50000, 10, 25);
      INSERT INTO categories (id, name, type) VALUES ('fixture-food', 'Fixture Food', 'expense');
      INSERT INTO transactions (id, account_id, category_id, type, amount, currency, description, date, status)
        VALUES ('purchase', 'bank', 'fixture-food', 'expense', 1250, 'USD', 'Groceries', '2026-05-14', 'posted');
      INSERT INTO audit_log (id, entity, entity_id, action, before_json, after_json)
        VALUES ('audit', 'transaction', 'purchase', 'update', '{}', '{"amount":1250}');
      INSERT INTO budgets (id, name, amount, currency, period)
        VALUES ('budget', 'Fixture Budget', 6000, 'USD', 'monthly');
      INSERT INTO goals (id, name, target_amount, current_amount, currency)
        VALUES ('goal', 'Emergency Fund', 20000, 5000, 'USD');
      INSERT INTO credit_card_statements
        (id, account_id, statement_start_date, statement_end_date, due_date, statement_balance, minimum_payment, currency)
        VALUES ('statement', 'card', '2026-04-11', '2026-05-10', '2026-05-25', 4000, 2500, 'USD');
    `)
  } finally {
    db.close()
  }
  return databasePath
}

/** Inputs that make each read tool that needs arguments succeed against the seeded ledger. */
export const READ_WITNESSES: Partial<Record<string, Record<string, unknown>>> = {
  'audit-show': { id: 'audit' },
  'convert-currency': { amount: 12.5, from: 'USD', to: 'USD' },
  'credit-card-cycle-explain': { accountId: 'card', purchaseDate: '2026-05-14' },
  'export-data': { format: 'csv' },
  'get-budget-status': { budgetId: 'budget' },
  'get-credit-card-status': { accountId: 'card' },
  'get-goal-status': { goalId: 'goal' },
  'get-recurring-expected-vs-paid': { startDate: '2026-05-01', endDate: '2026-05-31' },
  'get-spending-recap': { type: 'monthly' },
  'list-card-statement-payment-links': { statementId: 'statement' },
  'list-source-coverage': { accountId: 'bank' },
  'preview-consumption-classifications': {
    allocations: [{ transactionId: 'purchase', builtinRole: 'purchase' }],
  },
  'read-notebook': { path: 'fixture.md' },
}
