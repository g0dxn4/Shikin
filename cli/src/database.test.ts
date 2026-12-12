// @vitest-environment node
import type * as NodeFs from 'node:fs'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CURRENT_SHIKIN_MIGRATIONS } from '@shikin/finance-core'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const tempHomes = new Set<string>()

function createCliDatabasePath(homeDir: string): string {
  return createCliDatabasePathFromDataHome(join(homeDir, '.local', 'share'))
}

function createCliDatabasePathFromDataHome(dataHome: string): string {
  const dataDir = join(dataHome, 'com.asf.shikin')
  mkdirSync(dataDir, { recursive: true })
  return join(dataDir, 'shikin.db')
}

function seedCoreShikinSchema(
  dbPath: string,
  migrations: readonly string[] = CURRENT_SHIKIN_MIGRATIONS,
  mutate?: (db: Database.Database) => void
): void {
  const db = new Database(dbPath)
  try {
    runHostedTestMigrations(db)
    for (const name of CURRENT_SHIKIN_MIGRATIONS) {
      if (!migrations.includes(name)) db.prepare('DELETE FROM _migrations WHERE name = ?').run(name)
    }
    mutate?.(db)
  } finally {
    db.close()
  }
}

function removeTransactionStatusColumn(db: Database.Database) {
  const triggers = db
    .prepare<
      [],
      { name: string; sql: string }
    >("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'trg_transactions_status_*'")
    .all()
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`)
  db.exec('DROP INDEX idx_transactions_status; ALTER TABLE transactions DROP COLUMN status')
  return triggers
}

function insertAccount(dbPath: string, name: string, id = 'acct-1'): void {
  const db = new Database(dbPath)
  db.prepare("INSERT INTO accounts (id, name, type, balance) VALUES (?, ?, 'checking', ?)").run(
    id,
    name,
    1000
  )
  db.close()
}

async function importFreshDatabaseModule(homeDir: string, xdgDataHome = '') {
  vi.stubEnv('HOME', homeDir)
  vi.stubEnv('XDG_DATA_HOME', xdgDataHome)
  vi.resetModules()
  return import('./database.js')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('node:fs')
  vi.resetModules()

  for (const homeDir of tempHomes) {
    rmSync(homeDir, { recursive: true, force: true })
  }

  tempHomes.clear()
})

describe('CLI database readiness', { timeout: 20_000 }, () => {
  it('exports the shared migration readiness list for drift prevention', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    const { REQUIRED_MIGRATIONS } = await importFreshDatabaseModule(homeDir)
    // Match the freshly loaded database module after importFreshDatabaseModule resets modules.
    const { CURRENT_SHIKIN_MIGRATIONS: sharedMigrations } = await import('@shikin/finance-core')

    expect(REQUIRED_MIGRATIONS).toBe(sharedMigrations)
    expect(REQUIRED_MIGRATIONS).toHaveLength(sharedMigrations.length)
  })

  it('does not prepare storage or create a database at module import time', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-import-'))
    const dataHome = join(homeDir, 'data')
    tempHomes.add(homeDir)

    const databaseModule = await importFreshDatabaseModule(homeDir, dataHome)

    expect(existsSync(join(dataHome, 'com.asf.shikin'))).toBe(false)
    expect(databaseModule.getDatabasePath()).toBe(join(dataHome, 'com.asf.shikin', 'shikin.db'))
  })

  it('reports a missing database without creating one', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-missing-'))
    tempHomes.add(homeDir)

    const { query, getDatabasePath } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1')).toThrow(/database does not exist/i)
    expect(existsSync(getDatabasePath())).toBe(false)
  })

  it('does not remove a WAL already published by hosted startup', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-hosted-migration-'))
    tempHomes.add(homeDir)
    const config = join(homeDir, '.config', 'com.asf.shikin')
    mkdirSync(config, { recursive: true })
    const legacy = join(config, 'shikin.db')
    seedCoreShikinSchema(legacy)
    const live = createCliDatabasePath(homeDir)
    writeFileSync(`${live}-wal`, 'hosted migration WAL')
    const marker = join(dirname(live), '.shikin-web.pid')
    writeFileSync(marker, JSON.stringify({ pid: process.pid }))
    const { query, close } = await importFreshDatabaseModule(homeDir)

    try {
      expect(() => query('SELECT 1')).toThrow(/hosted web access is running or starting/i)
      expect(readFileSync(`${live}-wal`, 'utf8')).toBe('hosted migration WAL')
      expect(existsSync(live)).toBe(false)
      expect(existsSync(legacy)).toBe(true)
      expect(existsSync(`${live}.restore.lock`)).toBe(false)
    } finally {
      close()
    }
  })

  it('reports invalid database bytes separately from missing and schema readiness', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-invalid-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    writeFileSync(dbPath, 'not sqlite')

    const { query } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1')).toThrow(/invalid or corrupt/i)
  })

  it('allows queries once the shared Shikin schema is ready', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    seedCoreShikinSchema(createCliDatabasePath(homeDir))

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(query<{ ok: number }>('SELECT 1 AS ok')).toEqual([{ ok: 1 }])

    close()
  })

  it('rejects missing migration metadata without repairing it during a read', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    seedCoreShikinSchema(dbPath)
    const legacy = new Database(dbPath)
    legacy.exec('ALTER TABLE _migrations DROP COLUMN applied_at')
    legacy.close()
    const { query, close } = await importFreshDatabaseModule(homeDir)
    expect(() => query('SELECT 1')).toThrow(/Missing required columns on _migrations: applied_at/)
    close()
    const db = new Database(dbPath, { readonly: true })
    expect(
      db
        .prepare("SELECT name FROM pragma_table_info('_migrations') WHERE name = 'applied_at'")
        .all()
    ).toEqual([])
    db.close()
  })

  it('uses absolute XDG_DATA_HOME for the shared database location', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    const xdgDataHome = mkdtempSync(join(tmpdir(), 'shikin-xdg-data-'))
    tempHomes.add(homeDir)
    tempHomes.add(xdgDataHome)

    seedCoreShikinSchema(createCliDatabasePathFromDataHome(xdgDataHome))

    const { query, close } = await importFreshDatabaseModule(homeDir, xdgDataHome)

    expect(query<{ ok: number }>('SELECT 1 AS ok')).toEqual([{ ok: 1 }])

    close()
  })

  it('rejects databases that are missing required core tables before use', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    const dbPath = createCliDatabasePath(homeDir)
    const db = new Database(dbPath)
    db.exec('CREATE TABLE items (value TEXT NOT NULL)')
    db.close()

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /not ready.*Missing required tables: _migrations/i
    )

    close()
  })

  it('rejects missing Rust-side migration markers without writing during a read', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    seedCoreShikinSchema(
      dbPath,
      CURRENT_SHIKIN_MIGRATIONS.filter((m) => m !== '001_core_tables' && m !== '003_credit_cards')
    )
    const { query, close } = await importFreshDatabaseModule(homeDir)
    expect(() => query('SELECT 1')).toThrow(/Missing required migration metadata/)
    close()
    const db = new Database(dbPath, { readonly: true })
    expect(
      db
        .prepare(
          "SELECT name FROM _migrations WHERE name IN ('001_core_tables', '003_credit_cards')"
        )
        .all()
    ).toEqual([])
    db.close()
  })

  it('does not repair the credit-card marker when credit-card columns are missing', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    seedCoreShikinSchema(
      createCliDatabasePath(homeDir),
      CURRENT_SHIKIN_MIGRATIONS.filter((migration) => migration !== '003_credit_cards'),
      (db) => db.exec('ALTER TABLE accounts DROP COLUMN credit_limit')
    )

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /Missing required migration metadata: 003_credit_cards/i
    )

    close()
  })

  it('rejects databases that are missing non-legacy migration markers before use', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    const dbPath = createCliDatabasePath(homeDir)
    seedCoreShikinSchema(dbPath, [])

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /Missing required migration metadata: .*004_category_rules/i
    )

    close()
  })

  it('rejects databases that are missing any required CLI migration before use', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    seedCoreShikinSchema(
      createCliDatabasePath(homeDir),
      CURRENT_SHIKIN_MIGRATIONS.filter((migration) => migration !== '010_transaction_splits')
    )

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /Missing required migration metadata: 010_transaction_splits/i
    )

    close()
  })

  it('rejects databases with 016 metadata but missing CLI QOL transaction columns', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    seedCoreShikinSchema(createCliDatabasePath(homeDir), CURRENT_SHIKIN_MIGRATIONS, (db) => {
      removeTransactionStatusColumn(db)
      db.exec(`
        DROP INDEX idx_transactions_recurring_rule;
        ALTER TABLE transactions DROP COLUMN source;
        ALTER TABLE transactions DROP COLUMN note;
        ALTER TABLE transactions DROP COLUMN recurring_rule_id;
      `)
    })

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /Missing required columns on transactions: status, source, note, recurring_rule_id/i
    )

    close()
  })

  it('rejects pre-release transaction status columns with unsafe defaults', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    seedCoreShikinSchema(createCliDatabasePath(homeDir), CURRENT_SHIKIN_MIGRATIONS, (db) => {
      const triggers = removeTransactionStatusColumn(db)
      db.exec("ALTER TABLE transactions ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'")
      for (const { sql } of triggers) db.exec(sql)
    })

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /transactions\.status column has an unsafe default/i
    )

    close()
  })

  it('rejects transaction status schemas without verified valid-status protection', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    seedCoreShikinSchema(dbPath)
    const db = new Database(dbPath)
    db.exec('DROP TRIGGER trg_transactions_status_insert_valid')
    db.close()

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /transactions\.status column is missing valid-status protection/i
    )

    close()
  })

  it('rejects databases with 016 metadata but missing CLI QOL tables', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)

    seedCoreShikinSchema(createCliDatabasePath(homeDir), CURRENT_SHIKIN_MIGRATIONS, (db) => {
      db.exec('DROP TABLE audit_log')
    })

    const { query, close } = await importFreshDatabaseModule(homeDir)

    expect(() => query('SELECT 1 AS ok')).toThrow(
      /Missing required tables for 016_cli_qol_foundation: .*audit_log/i
    )

    close()
  })

  it('creates consistent manual backups and records backup metadata in settings', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    seedCoreShikinSchema(dbPath)
    insertAccount(dbPath, 'live account')

    const {
      backupDatabase,
      close,
      query,
      getDatabaseBackupDirectory,
      getDatabasePath,
      DATABASE_BACKUP_SETTING_KEY,
    } = await importFreshDatabaseModule(homeDir)

    const backup = await backupDatabase()

    expect(backup.path.startsWith(getDatabaseBackupDirectory())).toBe(true)
    expect(backup.path).toMatch(/shikin-\d{8}T\d{9}Z\.db$/)
    expect(backup.sourcePath).toBe(getDatabasePath())
    expect(backup.sizeBytes).toBeGreaterThan(0)
    expect(existsSync(backup.path)).toBe(true)

    const backupDb = new Database(backup.path, { readonly: true, fileMustExist: true })
    expect(backupDb.prepare('SELECT name FROM accounts WHERE id = ?').get('acct-1')).toEqual({
      name: 'live account',
    })
    expect(
      backupDb
        .prepare(
          "SELECT COUNT(*) as count FROM _migrations WHERE applied_at IS NULL OR TRIM(applied_at) = ''"
        )
        .get()
    ).toEqual({ count: 0 })
    backupDb.close()

    const metadataRow = query<{ value: string }>('SELECT value FROM settings WHERE key = $1', [
      DATABASE_BACKUP_SETTING_KEY,
    ])[0]
    const metadata = JSON.parse(metadataRow.value)
    expect(metadata.lastBackup).toMatchObject({ path: backup.path, kind: 'manual' })
    expect(metadata.backups[0]).toMatchObject({ path: backup.path })

    close()
  })

  it('keeps a successful backup when metadata recording fails', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    seedCoreShikinSchema(dbPath)
    insertAccount(dbPath, 'live account')
    const db = new Database(dbPath)
    db.exec(`
      CREATE TRIGGER block_database_backup_metadata
      BEFORE INSERT ON settings
      FOR EACH ROW
      WHEN NEW.key = 'database_backups'
      BEGIN
        SELECT RAISE(ABORT, 'metadata blocked');
      END;
    `)
    db.close()

    const { backupDatabase, close } = await importFreshDatabaseModule(homeDir)

    const backup = await backupDatabase()

    expect(existsSync(backup.path)).toBe(true)
    expect(backup.metadataWarning).toMatch(/metadata blocked/i)

    close()
  })

  it('previews restore by default without mutation metadata', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const candidatePath = join(homeDir, 'candidate.db')
    seedCoreShikinSchema(dbPath)
    seedCoreShikinSchema(candidatePath)

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    const restore = await restoreDatabase({ sourcePath: candidatePath })

    expect(restore).toMatchObject({
      dryRun: true,
      sourcePath: candidatePath,
      backupValidated: true,
      wouldRestore: true,
      wouldCreateRollback: true,
      requiresApply: true,
      applyPreconditionsChecked: false,
      integrityCheck: 'ok',
      foreignKeyViolations: 0,
    })
    if (!restore.dryRun) throw new Error('Expected dry-run restore result')
    expect(restore.applyMayStillFailReasons).toContain('restore_active_handles')
    expect('restoredAt' in restore).toBe(false)
    expect('rollbackPath' in restore).toBe(false)

    close()
  })

  it('does not restore over a legacy ledger whose primary promotion failed', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-failed-legacy-'))
    tempHomes.add(homeDir)
    const legacy = join(homeDir, '.config', 'com.asf.shikin', 'shikin.db')
    mkdirSync(dirname(legacy), { recursive: true })
    seedCoreShikinSchema(legacy)
    insertAccount(legacy, 'original account')
    const original = readFileSync(legacy)
    const candidate = join(homeDir, 'candidate.db')
    seedCoreShikinSchema(candidate)
    insertAccount(candidate, 'replacement account')
    const live = createCliDatabasePath(homeDir)
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof NodeFs>()
      return {
        ...actual,
        renameSync(source: string, target: string) {
          if (target === live && dirname(source).includes('.shikin-legacy-')) {
            throw new Error('primary ledger publication failed')
          }
          actual.renameSync(source, target)
        },
      }
    })
    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    try {
      await expect(restoreDatabase({ sourcePath: candidate, dryRun: false })).rejects.toThrow(
        /primary ledger publication failed/
      )
      expect(readFileSync(legacy)).toEqual(original)
      expect(existsSync(live)).toBe(false)
      expect(existsSync(`${live}.restore.lock`)).toBe(false)
    } finally {
      close()
    }
  })

  it('restores a validated backup and keeps a rollback copy of the replaced database', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const candidatePath = join(homeDir, 'candidate.db')
    seedCoreShikinSchema(dbPath)
    insertAccount(dbPath, 'live account')
    seedCoreShikinSchema(candidatePath)
    insertAccount(candidatePath, 'restored account')

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    const restore = await restoreDatabase({ sourcePath: candidatePath, dryRun: false })

    expect(restore.dryRun).toBe(false)
    if (restore.dryRun) throw new Error('Expected applied restore result')
    expect(restore.sourcePath).toBe(candidatePath)
    expect(restore.rollbackPath).toBeTruthy()
    expect(existsSync(restore.rollbackPath!)).toBe(true)

    const restoredDb = new Database(dbPath, { readonly: true, fileMustExist: true })
    expect(restoredDb.prepare('SELECT name FROM accounts WHERE id = ?').get('acct-1')).toEqual({
      name: 'restored account',
    })
    restoredDb.close()

    const rollbackDb = new Database(restore.rollbackPath!, { readonly: true, fileMustExist: true })
    expect(rollbackDb.prepare('SELECT name FROM accounts WHERE id = ?').get('acct-1')).toEqual({
      name: 'live account',
    })
    rollbackDb.close()

    close()
  })

  it('restores the previous supported schema and applies the latest migration', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const candidatePath = join(homeDir, 'candidate-v024.db')
    seedCoreShikinSchema(dbPath)
    const previousSchemaDb = new Database(candidatePath)
    runHostedTestMigrations(previousSchemaDb, 24)
    previousSchemaDb.exec(
      "INSERT INTO net_worth_snapshots (id, date, currency) VALUES ('snapshot-1', '2026-01-01', NULL)"
    )
    previousSchemaDb.close()
    insertAccount(candidatePath, 'previous schema account')

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)
    const preview = await restoreDatabase({ sourcePath: candidatePath })
    expect(preview).toMatchObject({ dryRun: true, backupValidated: true })

    const restore = await restoreDatabase({ sourcePath: candidatePath, dryRun: false })
    expect(restore.dryRun).toBe(false)

    const restoredDb = new Database(dbPath, { readonly: true, fileMustExist: true })
    expect(
      restoredDb.prepare('SELECT name FROM _migrations ORDER BY id DESC LIMIT 1').get()
    ).toEqual({ name: '025_budget_history' })
    expect(restoredDb.prepare('SELECT name FROM accounts WHERE id = ?').get('acct-1')).toEqual({
      name: 'previous schema account',
    })
    expect(
      restoredDb.prepare('SELECT currency FROM net_worth_snapshots WHERE id = ?').get('snapshot-1')
    ).toEqual({
      currency: null,
    })
    restoredDb.close()
    close()
  })

  it('restores over a schema-broken current database without requiring readiness first', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const candidatePath = join(homeDir, 'candidate.db')
    const brokenDb = new Database(dbPath)
    brokenDb.exec('CREATE TABLE broken_current_db (id TEXT PRIMARY KEY)')
    brokenDb.close()
    seedCoreShikinSchema(candidatePath)
    insertAccount(candidatePath, 'restored account')

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    const restore = await restoreDatabase({ sourcePath: candidatePath, dryRun: false })

    expect(restore.dryRun).toBe(false)
    if (restore.dryRun) throw new Error('Expected applied restore result')
    const restoredDb = new Database(dbPath, { readonly: true, fileMustExist: true })
    expect(restoredDb.prepare('SELECT name FROM accounts WHERE id = ?').get('acct-1')).toEqual({
      name: 'restored account',
    })
    restoredDb.close()

    close()
  })

  it('does not roll back a successful restore when metadata recording fails', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const candidatePath = join(homeDir, 'candidate.db')
    seedCoreShikinSchema(dbPath)
    insertAccount(dbPath, 'live account')
    seedCoreShikinSchema(candidatePath)
    insertAccount(candidatePath, 'restored account')
    const candidateDb = new Database(candidatePath)
    candidateDb.exec(`
      CREATE TRIGGER block_database_restore_metadata
      BEFORE INSERT ON settings
      FOR EACH ROW
      WHEN NEW.key = 'database_backups'
      BEGIN
        SELECT RAISE(ABORT, 'restore metadata blocked');
      END;
    `)
    candidateDb.close()

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    const restore = await restoreDatabase({ sourcePath: candidatePath, dryRun: false })

    expect(restore.dryRun).toBe(false)
    if (restore.dryRun) throw new Error('Expected applied restore result')
    expect(restore.metadataWarning).toMatch(/restore metadata blocked/i)
    const restoredDb = new Database(dbPath, { readonly: true, fileMustExist: true })
    expect(restoredDb.prepare('SELECT name FROM accounts WHERE id = ?').get('acct-1')).toEqual({
      name: 'restored account',
    })
    restoredDb.close()

    close()
  })

  it('refuses restore sources with adjacent SQLite sidecars', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const candidatePath = join(homeDir, 'candidate.db')
    const candidateLinkPath = join(homeDir, 'candidate-link.db')
    seedCoreShikinSchema(dbPath)
    insertAccount(dbPath, 'live account')
    seedCoreShikinSchema(candidatePath)
    symlinkSync(candidatePath, candidateLinkPath)
    writeFileSync(`${candidatePath}-wal`, 'uncheckpointed wal placeholder', 'utf8')

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    await expect(restoreDatabase({ sourcePath: candidateLinkPath })).rejects.toThrow(
      /sidecar file/i
    )

    const liveDb = new Database(dbPath, { readonly: true, fileMustExist: true })
    expect(liveDb.prepare('SELECT name FROM accounts WHERE id = ?').get('acct-1')).toEqual({
      name: 'live account',
    })
    liveDb.close()

    close()
  })

  it('refuses restore sources that are file-system aliases to the active database', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const hardLinkPath = join(homeDir, 'active-hardlink.db')
    seedCoreShikinSchema(dbPath)
    insertAccount(dbPath, 'live account')
    linkSync(dbPath, hardLinkPath)

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    await expect(restoreDatabase({ sourcePath: hardLinkPath, dryRun: true })).rejects.toThrow(
      /active database file|file-system alias/i
    )

    close()
  })

  it('refuses restore while another handle owns the active database family', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'shikin-db-'))
    tempHomes.add(homeDir)
    const dbPath = createCliDatabasePath(homeDir)
    const candidatePath = join(homeDir, 'candidate.db')
    seedCoreShikinSchema(dbPath)
    insertAccount(dbPath, 'live account')
    seedCoreShikinSchema(candidatePath)
    insertAccount(candidatePath, 'restored account')
    const externalHandle = new Database(dbPath, { fileMustExist: true })

    const { restoreDatabase, close } = await importFreshDatabaseModule(homeDir)

    await expect(restoreDatabase({ sourcePath: candidatePath, dryRun: false })).rejects.toThrow(
      /still reference the active Shikin database/i
    )

    externalHandle.close()
    close()
  })
})
