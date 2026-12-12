export const BUDGET_HISTORY_MIGRATION = '025_budget_history'
export const BUDGET_HISTORY_VERSION = 25

// Mirror 024, including unrestricted legacy currency bytes. A category that no
// longer exists is evidence of incomplete scope, not a reason to drop history.
const columns = {
  id: 'TEXT PRIMARY KEY NOT NULL',
  budget_id: 'TEXT NOT NULL REFERENCES budgets(id) ON DELETE CASCADE',
  superseded_on: `TEXT NOT NULL CHECK (length(superseded_on) = 10
    AND superseded_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND substr(superseded_on, 1, 4) <> '0000'
    AND date(superseded_on, '+0 days') IS NOT NULL AND date(superseded_on, '+0 days') = superseded_on)`,
  amount: 'INTEGER NOT NULL',
  currency: 'TEXT NOT NULL',
  period: "TEXT NOT NULL CHECK (period IN ('weekly', 'monthly', 'yearly'))",
  basis: "TEXT NOT NULL CHECK (basis IN ('gross_cashflow', 'net_consumption'))",
  scope_json:
    "TEXT NOT NULL CHECK (CASE WHEN json_valid(scope_json) THEN json_type(scope_json) = 'object' ELSE 0 END)",
  category_id: 'TEXT',
  origin: "TEXT NOT NULL CHECK (origin IN ('recorded', 'upgrade_baseline'))",
  recorded_at: 'TEXT NOT NULL',
  overridden_at: 'TEXT',
  override_audit_id: 'TEXT',
}

export const BUDGET_HISTORY_SCHEMA = {
  budget_revisions: Object.keys(columns) as readonly string[],
} as const
export const BUDGET_HISTORY_OBJECTS: Readonly<Record<string, string>> = {
  budget_revisions: `CREATE TABLE budget_revisions (
    ${Object.entries(columns)
      .map(([name, definition]) => `${name} ${definition}`)
      .join(',\n    ')},
    CHECK ((overridden_at IS NULL) = (override_audit_id IS NULL))
  )`,
  idx_budget_revisions_active: `CREATE UNIQUE INDEX idx_budget_revisions_active
    ON budget_revisions(budget_id, superseded_on) WHERE overridden_at IS NULL`,
  idx_budget_revisions_budget:
    'CREATE INDEX idx_budget_revisions_budget ON budget_revisions(budget_id)',
}

/** Run atomically with foreign_keys ON. The upgrading host's civil day is the
 * first known date: updated_at cannot prove when any dated field last changed.
 * Never touch budgets here; the baseline is not a financial write.
 */
export function budgetHistoryStatements(): string[] {
  return [
    ...Object.values(BUDGET_HISTORY_OBJECTS),
    `INSERT INTO budget_revisions (id, budget_id, superseded_on, amount, currency,
      period, basis, scope_json, category_id, origin, recorded_at)
      SELECT lower(hex(randomblob(16))), id, date('now', 'localtime'), amount, currency,
        period, basis, scope_json, category_id, 'upgrade_baseline', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM budgets`,
    `INSERT INTO _migrations (id, name) VALUES (${BUDGET_HISTORY_VERSION}, '${BUDGET_HISTORY_MIGRATION}')`,
  ]
}

function normalize(sql: string) {
  // Case is significant inside CHECK literals, unlike keywords and identifiers.
  return sql
    .replace(/'[^']*'|[^']+/g, (part) =>
      part.startsWith("'")
        ? part
        : part
            .toLowerCase()
            .replace(/\bif not exists\b/g, '')
            .replace(/"/g, '')
            .replace(/\s+/g, ' ')
    )
    .trim()
    .replace(/;$/, '')
}

export function assertBudgetHistoryReady(
  columns: Readonly<Record<string, readonly string[]>>,
  objects: readonly { name: string; sql: string | null }[]
): void {
  const required = BUDGET_HISTORY_SCHEMA.budget_revisions
  if (required.some((name) => !columns.budget_revisions?.includes(name)))
    throw new Error('Database is not ready. Missing 025 columns on budget_revisions')
  for (const [name, sql] of Object.entries(BUDGET_HISTORY_OBJECTS)) {
    if (normalize(objects.find((object) => object.name === name)?.sql ?? '') !== normalize(sql))
      throw new Error(`Database is not ready. Missing or incompatible 025 schema object: ${name}`)
  }
}
