import {
  CURRENT_SHIKIN_MIGRATIONS,
  getEffectiveLedgerStatus,
  type LedgerEntry,
} from '@shikin/finance-core'
import { query } from './database.js'
import type { ToolDefinition } from './tools.js'

export const EXPECTED_MIGRATIONS = CURRENT_SHIKIN_MIGRATIONS

type DiagnoseBalance = {
  accountId: string
  accountName: string
  storedBalance: number
  computedBalance: number
}

type DiagnoseSummary = {
  success: boolean
  toolCount: number
  toolAvailability: {
    cliAvailable: number
    cliUnavailable: number
    cliUnavailableTools: string[]
    mcpAvailable: number
    mcpUnavailable: number
    mcpUnavailableTools: string[]
  }
  database: {
    ready: boolean
    migrationCount: number
    latestMigration: string | null
    accountCount: number
    categoryCount: number
    transactionCount: number
    integrity?: {
      integrityCheck: { ok: boolean; result: string }
      foreignKeyCheck: { ok: boolean; violations: Array<Record<string, unknown>> }
      migrations: {
        expected: number
        applied: number
        missing: string[]
        unexpected: string[]
      }
      balances: {
        ok: boolean
        mismatches: Array<DiagnoseBalance & { difference: number }>
      }
      recurringRuleCurrency: {
        checked: boolean
        ok: boolean
        missingCurrency: Array<{
          ruleId: string
          description: string
          accountId: string | null
          accountName: string | null
        }>
        accountCurrencyMismatch: Array<{
          ruleId: string
          description: string
          accountId: string | null
          accountName: string | null
          ruleCurrency: string
          accountCurrency: string | null
        }>
      }
    }
  }
}

function normalizeCurrency(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

export function getDiagnoseSummary(
  toolDefinitions: ToolDefinition[],
  deep: boolean
): DiagnoseSummary {
  const toolCount = toolDefinitions.length
  const migrations = query<{ name: string }>('SELECT name FROM _migrations ORDER BY id ASC')
  const accountCount =
    query<{ count: number }>('SELECT COUNT(*) as count FROM accounts')[0]?.count ?? 0
  const categoryCount =
    query<{ count: number }>('SELECT COUNT(*) as count FROM categories')[0]?.count ?? 0
  const transactionCount =
    query<{ count: number }>('SELECT COUNT(*) as count FROM transactions')[0]?.count ?? 0

  const cliUnavailableTools = toolDefinitions
    .filter((tool) => tool.cliUnavailableMessage)
    .map((tool) => tool.name)
    .sort()
  const mcpUnavailableTools = toolDefinitions
    .filter((tool) => tool.mcpUnavailableMessage)
    .map((tool) => tool.name)
    .sort()

  const summary: DiagnoseSummary = {
    success: true,
    toolCount,
    toolAvailability: {
      cliAvailable: toolCount - cliUnavailableTools.length,
      cliUnavailable: cliUnavailableTools.length,
      cliUnavailableTools,
      mcpAvailable: toolCount - mcpUnavailableTools.length,
      mcpUnavailable: mcpUnavailableTools.length,
      mcpUnavailableTools,
    },
    database: {
      ready: true,
      migrationCount: migrations.length,
      latestMigration: migrations.at(-1)?.name ?? null,
      accountCount,
      categoryCount,
      transactionCount,
    },
  }

  if (!deep) {
    return summary
  }

  const integrityCheckResult =
    query<{ integrity_check?: string }>('PRAGMA integrity_check')[0]?.integrity_check ?? 'unknown'
  const foreignKeyViolations = query<Record<string, unknown>>('PRAGMA foreign_key_check')
  const appliedMigrationNames = migrations.map((migration) => migration.name)
  const appliedMigrationSet = new Set(appliedMigrationNames)
  const expectedMigrationSet = new Set(EXPECTED_MIGRATIONS)
  const missingMigrations = EXPECTED_MIGRATIONS.filter(
    (migration) => !appliedMigrationSet.has(migration)
  )
  const unexpectedMigrations = appliedMigrationNames.filter(
    (migration) => !expectedMigrationSet.has(migration as (typeof EXPECTED_MIGRATIONS)[number])
  )
  const balanceRows = query<
    DiagnoseBalance &
      Pick<LedgerEntry, 'status' | 'ledgerTreatment' | 'transactionKind' | 'isArchived'>
  >(
    `SELECT
       a.id AS accountId,
       a.name AS accountName,
       a.balance AS storedBalance,
       t.status,
       t.ledger_treatment AS ledgerTreatment,
       t.transaction_kind AS transactionKind,
       t.is_archived AS isArchived,
       COALESCE(
         SUM(
           CASE
             WHEN t.type = 'income' AND t.account_id = a.id THEN t.amount
             WHEN t.type = 'expense' AND t.account_id = a.id THEN -t.amount
             WHEN t.type = 'transfer' AND t.account_id = a.id THEN -t.amount
             WHEN t.type = 'transfer' AND t.transfer_to_account_id = a.id THEN t.amount
             ELSE 0
           END
         ),
         0
       ) AS computedBalance
     FROM accounts a
     LEFT JOIN transactions t ON (t.account_id = a.id OR t.transfer_to_account_id = a.id)
     WHERE COALESCE(a.account_mode, 'transactional') <> 'snapshot_only'
     GROUP BY a.id, t.status, t.ledger_treatment, t.transaction_kind, t.is_archived
     ORDER BY a.name ASC, a.id ASC`
  )
  // Aggregate in SQLite, but let the ledger determine which groups affect balances.
  const balancesByAccount = new Map<string, DiagnoseBalance>()
  for (const row of balanceRows) {
    let balance = balancesByAccount.get(row.accountId)
    if (!balance) {
      balance = {
        accountId: row.accountId,
        accountName: row.accountName,
        storedBalance: row.storedBalance,
        computedBalance: 0,
      }
      balancesByAccount.set(row.accountId, balance)
    }
    if (getEffectiveLedgerStatus(row).postsToLedger) {
      balance.computedBalance += row.computedBalance
    }
  }
  const balanceMismatches: Array<DiagnoseBalance & { difference: number }> = []
  for (const row of balancesByAccount.values()) {
    if (row.storedBalance !== row.computedBalance) {
      balanceMismatches.push({ ...row, difference: row.storedBalance - row.computedBalance })
    }
  }

  const recurringRuleColumns = query<{ name: string }>('PRAGMA table_info(recurring_rules)')
  const hasRecurringRuleCurrency = recurringRuleColumns.some((column) => column.name === 'currency')
  const recurringRuleCurrencyRows = hasRecurringRuleCurrency
    ? query<{
        ruleId: string
        description: string
        accountId: string | null
        accountName: string | null
        ruleCurrency: string | null
        accountCurrency: string | null
      }>(
        `SELECT
           r.id AS ruleId,
           r.description AS description,
           r.account_id AS accountId,
           a.name AS accountName,
           r.currency AS ruleCurrency,
           a.currency AS accountCurrency
         FROM recurring_rules r
         LEFT JOIN accounts a ON a.id = r.account_id
         WHERE r.currency IS NULL
            OR TRIM(r.currency) = ''
            OR a.currency IS NULL
            OR TRIM(a.currency) = ''
            OR UPPER(TRIM(r.currency)) <> UPPER(TRIM(a.currency))
         ORDER BY r.id ASC`
      )
    : []

  const recurringMissingCurrency = recurringRuleCurrencyRows
    .filter((row) => normalizeCurrency(row.ruleCurrency) === '')
    .map((row) => ({
      ruleId: row.ruleId,
      description: row.description,
      accountId: row.accountId,
      accountName: row.accountName,
    }))

  const recurringAccountCurrencyMismatch = recurringRuleCurrencyRows
    .filter((row) => normalizeCurrency(row.ruleCurrency) !== '')
    .filter(
      (row) =>
        normalizeCurrency(row.accountCurrency) === '' ||
        normalizeCurrency(row.ruleCurrency) !== normalizeCurrency(row.accountCurrency)
    )
    .map((row) => ({
      ruleId: row.ruleId,
      description: row.description,
      accountId: row.accountId,
      accountName: row.accountName,
      ruleCurrency: normalizeCurrency(row.ruleCurrency),
      accountCurrency:
        normalizeCurrency(row.accountCurrency) === ''
          ? null
          : normalizeCurrency(row.accountCurrency),
    }))

  summary.database.integrity = {
    integrityCheck: {
      ok: integrityCheckResult === 'ok',
      result: integrityCheckResult,
    },
    foreignKeyCheck: {
      ok: foreignKeyViolations.length === 0,
      violations: foreignKeyViolations,
    },
    migrations: {
      expected: EXPECTED_MIGRATIONS.length,
      applied: migrations.length,
      missing: [...missingMigrations],
      unexpected: unexpectedMigrations,
    },
    balances: {
      ok: balanceMismatches.length === 0,
      mismatches: balanceMismatches,
    },
    recurringRuleCurrency: {
      checked: hasRecurringRuleCurrency,
      ok:
        hasRecurringRuleCurrency &&
        recurringMissingCurrency.length === 0 &&
        recurringAccountCurrencyMismatch.length === 0,
      missingCurrency: recurringMissingCurrency,
      accountCurrencyMismatch: recurringAccountCurrencyMismatch,
    },
  }

  return summary
}
