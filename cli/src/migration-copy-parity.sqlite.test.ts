// @vitest-environment node
import { readFileSync } from 'node:fs'
import { CURRENT_SHIKIN_MIGRATIONS } from '@shikin/finance-core'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error CLI tsconfig has no '@' alias; Vitest resolves it.
import { runTauriMigrations } from '@/lib/tauri-database-schema'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

type Row = Record<string, unknown>
type SchemaObject = { type: string; name: string; tbl_name: string; sql: string | null }
type Column = { name: string; dflt_value: string | null }
type GeneratedRows = { through: number; reseededCategoryIds?: ReadonlySet<unknown> }
type DatabaseSnapshot = {
  master: SchemaObject[]
  tables: Record<
    string,
    { columns: Column[]; indexes: unknown[]; foreignKeys: unknown[]; rows: Row[] }
  >
}

const databases: Database.Database[] = []
function database(contents?: Buffer) {
  const db = new Database(contents ?? ':memory:')
  databases.push(db)
  db.pragma('foreign_keys = ON')
  return db
}
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})

async function migrateTauri(db: Database.Database) {
  const query = async <T>(sql: string, params: unknown[] = []) =>
    db.prepare<unknown[], T>(sql).all(...params)
  const execute = async (sql: string, params: unknown[] = []) => {
    const result = db.prepare(sql).run(...params)
    return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
  }
  const select = async <T>(sql: string, params?: unknown[]) => (await query(sql, params)) as T
  const transaction = async <T>(
    fn: (tx: { query: typeof query; execute: typeof execute }) => Promise<T>
  ) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = await fn({ query, execute })
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  await runTauriMigrations({ select, execute }, transaction)
}

// Keep quoted tokens intact (including escaped quotes); comments and whitespace are separators.
const sqlParts =
  /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\])|((?:--[^\r\n]*|\/\*[\s\S]*?\*\/|\s)+)|([^\s])/g
function normalizeSql(sql: string) {
  return sql
    .replace(sqlParts, (_, quoted, space, text) => quoted ?? (space ? ' ' : text.toLowerCase()))
    .trim()
}

function tableRows(db: Database.Database, name: string) {
  const identifier = `"${name.replaceAll('"', '""')}"`
  return db.prepare<[], Row>(`SELECT * FROM ${identifier} ORDER BY rowid`).safeIntegers().all()
}

const generatedNow = '<SQLite now>'
function maskGeneratedRows(name: string, columns: Column[], rows: Row[], generated: GeneratedRows) {
  if (name === 'app_data_state') {
    for (const row of rows) {
      if (
        row.id === 1n &&
        typeof row.database_id === 'string' &&
        /^[a-f\d]{32}$/.test(row.database_id)
      ) {
        row.database_id = '<generated database id>'
      }
    }
    return
  }
  if (name !== '_migrations' && name !== 'categories') return

  const nowColumns = columns.filter(({ dflt_value }) =>
    /\bstrftime\(.*'now'\s*\)/i.test(dflt_value ?? '')
  )
  for (const row of rows) {
    // Mask only clocks on new rows; a cloned legacy row retains its exact timestamp.
    const isNew =
      name === '_migrations'
        ? Number(row.id) > generated.through
        : generated.through === 0 || generated.reseededCategoryIds?.has(row.id)
    if (!isNew) continue
    for (const { name: column } of nowColumns) {
      const value = row[column]
      if (
        typeof value === 'string' &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
      ) {
        row[column] = generatedNow
      }
    }
  }
}

function inspect(db: Database.Database, generated?: GeneratedRows): DatabaseSnapshot {
  const master = db
    .prepare<[], SchemaObject>(
      'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name'
    )
    .all()
  const tables = Object.fromEntries(
    master.filter(({ type }) => type === 'table').map(({ name }) => {
      const columns = db.prepare<[string], Column>('SELECT * FROM pragma_table_xinfo(?)').all(name)
      const indexes = db
        .prepare<[string], { name: string }>('SELECT * FROM pragma_index_list(?)')
        .all(name)
        .map((index) => ({
          ...index,
          columns: db.prepare('SELECT * FROM pragma_index_xinfo(?)').all(index.name),
        }))
      const foreignKeys = db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(name)
      const rows = tableRows(db, name)
      if (generated) maskGeneratedRows(name, columns, rows, generated)
      return [name, { columns, indexes, foreignKeys, rows }]
    })
  )
  return {
    master: generated
      ? master.map((row) => ({ ...row, sql: row.sql === null ? null : normalizeSql(row.sql) }))
      : master,
    tables,
  }
}

function expectSameDatabase(actual: DatabaseSnapshot, expected: DatabaseSnapshot) {
  expect(actual.master, 'sqlite_master').toEqual(expected.master)
  for (const [table, shapeAndRows] of Object.entries(expected.tables)) {
    expect(actual.tables[table], table).toEqual(shapeAndRows)
  }
}

function expectCurrentMarkers(db: Database.Database) {
  expect(db.prepare('SELECT name FROM _migrations ORDER BY id').pluck().all()).toEqual(
    CURRENT_SHIKIN_MIGRATIONS
  )
}

async function migrateCopies(bridge: Database.Database, tauri: Database.Database) {
  runHostedTestMigrations(bridge)
  await migrateTauri(tauri)
  expectCurrentMarkers(bridge)
  expectCurrentMarkers(tauri)
}

function legacyEvidence(db: Database.Database) {
  db.exec(`
    INSERT INTO accounts (id, name, type, balance) VALUES
      ('cash', 'Cash', 'checking', 45000), ('card', 'Card credit', 'credit_card', 2500),
      ('portfolio', 'Ambiguous investment', 'investment', 0), ('crypto', 'Ambiguous crypto', 'crypto', 9876);
    INSERT INTO accounts (id, name, type, account_mode, balance) VALUES
      ('snapshot', 'Snapshot', 'investment', 'snapshot_only', 34567);
    INSERT INTO investments (id, account_id, symbol, name, type, shares, avg_cost_basis) VALUES
      ('holding', 'portfolio', 'XYZ', 'Legacy quantity', 'stock', 0.1234567890123456, 12345),
      ('unknown', 'crypto', 'XYZ', 'Unknown basis', 'crypto', 10.1, 0),
      ('large', 'portfolio', 'BIG', 'Exact cents', 'stock', 1, 9007199254740991);
    INSERT INTO stock_prices (id, symbol, price, currency, date) VALUES
      ('manual-old', 'XYZ', 7654, 'MXN', '2025-01-01');
    INSERT INTO transactions (id, account_id, type, amount, description, date, import_fingerprint) VALUES
      ('t1', 'cash', 'expense', 500, 'Purchase', '2025-01-01', 'legacy-identity'),
      ('t2', 'cash', 'income', 200, 'Income', '2025-01-02', NULL);
    INSERT INTO credit_card_statements (id, account_id, statement_end_date, due_date, statement_balance, paid_amount) VALUES
      ('statement', 'card', '2025-01-31', '2025-02-15', 5000, 6000);
    INSERT INTO cashflow_buckets (id, name, balance) VALUES ('bucket', 'Original', 321);
    INSERT INTO cashflow_bucket_allocations (id, bucket_id, amount, allocation_date) VALUES ('allocation', 'bucket', 321, '2025-01-01');
    INSERT INTO recaps (id, type, period_start, period_end, title, summary) VALUES ('recap', 'monthly', '2025-01-01', '2025-01-31', 'Old', 'Gross');
    DELETE FROM categories WHERE id = '01FOOD000000000000000000000';
  `)
}

describe('bridge and Tauri migration copies', () => {
  it('normalizes SQL formatting without changing quoted tokens', () => {
    expect(
      normalizeSql(
        ` CREATE /* definition */ VIEW "Case" AS -- a comment\n SELECT 'A  -- B /* C */ ''D''' `
      )
    ).toBe(`create view "Case" as select 'A  -- B /* C */ ''D'''`)
  })

  it('produces the same current schema and rows from scratch', async () => {
    const bridge = database()
    const tauri = database()
    await migrateCopies(bridge, tauri)
    expectSameDatabase(inspect(tauri, { through: 0 }), inspect(bridge, { through: 0 }))
  })

  const migrate = { bridge: runHostedTestMigrations, Tauri: migrateTauri }
  it.each([
    ['bridge', 'Tauri'],
    ['Tauri', 'bridge'],
  ] as const)(
    'leaves %s output unchanged when opened by %s',
    async (writer, reader) => {
      const db = database()
      await migrate[writer](db)
      const before = inspect(db)
      const totalChanges = db.prepare('SELECT total_changes()').pluck()
      const changesBefore = totalChanges.get()
      await migrate[reader](db)
      expectSameDatabase(inspect(db), before)
      expect(totalChanges.get()).toBe(changesBefore)
    }
  )

  // 019 is the oldest boundary runHostedTestMigrations can construct.
  it.each([19, 20] as const)('agree on an upgrade from %i with legacy rows', async (through) => {
    const bridge = database()
    runHostedTestMigrations(bridge, through)
    legacyEvidence(bridge)
    const categories = tableRows(bridge, 'categories')
    const tauri = database(bridge.serialize())
    await migrateCopies(bridge, tauri)
    const bridgeResult = inspect(bridge, { through })
    expect(bridgeResult.tables.categories.rows, '019/020 tail preserves category deletions').toEqual(
      categories
    )
    expectSameDatabase(inspect(tauri, { through }), bridgeResult)
  })

  it('pins the 001 exception: only Tauri restores deleted default categories', async () => {
    const bridge = database()
    // Use the historical SQL as a fixture, not as a third migration runner.
    bridge.exec(
      readFileSync(new URL('../../src-tauri/migrations/001_core_tables.sql', import.meta.url), 'utf8')
    )
    bridge.exec(`
      CREATE TABLE _migrations (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      INSERT INTO _migrations (id, name) VALUES (1, '001_core_tables');
    `)
    const deleted = tableRows(bridge, 'categories').filter(({ sort_order }) => sort_order !== 2n)
    bridge.exec(`
      UPDATE categories SET name = 'User-renamed Transportation' WHERE sort_order = 2;
      DELETE FROM categories WHERE sort_order <> 2;
      INSERT INTO accounts (id, name, type, balance) VALUES ('cash', 'Cash', 'checking', 45000);
      INSERT INTO transactions (id, account_id, category_id, type, amount, description, date)
        VALUES ('legacy', 'cash', '01TRANSPORT0000000000000000', 'expense', 500, 'Ride', '2025-01-01');
    `)
    const retained = tableRows(bridge, 'categories')
    const tauri = database(bridge.serialize())
    await migrateCopies(bridge, tauri)

    const options = { through: 1, reseededCategoryIds: new Set(deleted.map(({ id }) => id)) }
    const bridgeResult = inspect(bridge, options)
    const tauriResult = inspect(tauri, options)
    expect(bridgeResult.tables.categories.rows, 'bridge preserves the user’s deletions').toEqual(
      retained
    )
    expect(
      tauriResult.tables.categories.rows,
      'Tauri restores exactly the deleted 001 defaults'
    ).toEqual([
      ...retained,
      ...deleted.map((row) => ({ ...row, created_at: generatedNow })),
    ])
    tauriResult.tables.categories.rows = retained
    expectSameDatabase(tauriResult, bridgeResult)
  })
})
