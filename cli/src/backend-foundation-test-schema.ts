import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import type Database from 'better-sqlite3'
import * as foundation from '@shikin/finance-core'
import * as budgetHistory from '@shikin/finance-core/budget-history-migration'
import * as scopedBudgets from '@shikin/finance-core/scoped-budgets-migration'
import { runMigrations } from '../../scripts/data-server-migrations.mjs'

/** Use before inserting synthetic migration markers. No external SQL asset needed. */
export function applyBackendFoundationTestSchema(
  db: Database.Database,
  includeScopedBudgets = true
): void {
  db.transaction(() => {
    const columns = Object.fromEntries(
      Object.keys(foundation.BACKEND_FOUNDATION_SCHEMA).map((table) => [
        table,
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
          (column) => column.name
        ),
      ])
    )
    for (const statement of foundation.backendFoundationStatements(columns)) db.exec(statement)
    const fxColumns = Object.fromEntries(
      Object.keys(foundation.DATED_FX_SCHEMA).map((table) => [
        table,
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
          (column) => column.name
        ),
      ])
    )
    for (const statement of foundation.datedFxStatements(fxColumns)) db.exec(statement)
    for (const statement of foundation.classificationTypesStatements()) db.exec(statement)
    if (includeScopedBudgets)
      for (const statement of scopedBudgets.scopedBudgetsStatements({
        budgets: (db.prepare('PRAGMA table_info(budgets)').all() as Array<{ name: string }>).map(
          (row) => row.name
        ),
      }))
        db.exec(statement)
  }).immediate()
}

type HostedSchemaVersion = 19 | 20 | 21 | 22 | 23 | 24 | 25
const legacyScripts = new Map<HostedSchemaVersion, Script>()
let hostedMigrationSource: string | undefined

function compileLegacyMigrations(through: Exclude<HostedSchemaVersion, 25>): Script {
  const source = (hostedMigrationSource ??= readFileSync(
    new URL('../../scripts/data-server-migrations.mjs', import.meta.url),
    'utf8'
  ))
  let migrations = source
    .slice(source.indexOf('function tableHasColumn('))
    .replace('export function runMigrations(', 'function runMigrations(')
    .replace(/ {2}assertBudgetHistoryReady\([\s\S]*?\n {2}\)/, '')
    .replace('if (!migrations.some((row) => row.name === BUDGET_HISTORY_MIGRATION))', 'if (false)')
  if (through === 19)
    migrations = migrations.replace(
      "  if (!applied.has('020_quote_recurrence_import_identity')) {",
      '  return\n  if (false) {'
    )
  if (through === 20)
    migrations = migrations.replace(
      '  db.transaction(() => {\n    const migrations',
      '  return\n  db.transaction(() => {\n    const migrations'
    )
  if (through === 21) {
    migrations = migrations
      .replace(/ {2}assertDatedFxReady\([\s\S]*?\n {2}\)/, '')
      .replace('if (!migrations.some((row) => row.name === DATED_FX_MIGRATION))', 'if (false)')
  }
  if (through <= 22) {
    migrations = migrations
      .replace(/ {2}assertClassificationTypesReady\([\s\S]*?\n {2}\)/, '')
      .replace(
        'if (!migrations.some((row) => row.name === CLASSIFICATION_TYPES_MIGRATION))',
        'if (false)'
      )
  }
  if (through <= 23) {
    migrations = migrations
      .replace(/ {2}assertScopedBudgetsReady\([\s\S]*?\n {2}\)/, '')
      .replace(
        'if (!migrations.some((row) => row.name === SCOPED_BUDGETS_MIGRATION))',
        'if (false)'
      )
  }
  return new Script(`${migrations}\nrunMigrations(db)`, {
    filename: `data-server-migrations-through-${through}.mjs`,
  })
}

/** Execute only the hosted migration section, never storage setup or a server.
 * A version boundary produces a synthetic legacy database using unchanged old SQL.
 */
export function runHostedTestMigrations(
  db: Database.Database,
  through: HostedSchemaVersion = 25
): void {
  if (through === 25) {
    runMigrations(db)
    return
  }
  let script = legacyScripts.get(through)
  if (!script) {
    script = compileLegacyMigrations(through)
    legacyScripts.set(through, script)
  }

  script.runInNewContext({
    db,
    ...foundation,
    ...scopedBudgets,
    ...budgetHistory,
    CURRENT_SHIKIN_MIGRATIONS: foundation.CURRENT_SHIKIN_MIGRATIONS.filter(
      (name) => Number.parseInt(name, 10) <= through
    ),
    // Old synthetic databases must use their own readiness floor.
    CURRENT_SHIKIN_SCHEMA: {
      ...Object.fromEntries(
        Object.entries(foundation.CURRENT_SHIKIN_SCHEMA).filter(
          ([table]) => table !== 'budget_revisions'
        )
      ),
      budgets:
        through <= 21
          ? ['id', 'name', 'amount', 'period']
          : through <= 23
            ? ['id', 'name', 'amount', 'period', 'currency']
            : foundation.CURRENT_SHIKIN_SCHEMA.budgets,
    },
    console: { log() {} },
  })
}
