import {
  BUDGET_HISTORY_MIGRATION,
  budgetHistoryStatements,
  assertBudgetHistoryReady,
} from '@shikin/finance-core/budget-history-migration'
import {
  SCOPED_BUDGETS_MIGRATION,
  scopedBudgetsStatements,
  assertScopedBudgetsReady,
} from '@shikin/finance-core/scoped-budgets-migration'
import {
  CURRENT_SHIKIN_MIGRATIONS,
  CURRENT_SHIKIN_SCHEMA,
  QUOTE_CURRENCY_BACKFILL_SQL,
  QUOTE_RECURRENCE_IMPORT_INDEX_QUERY,
  planQuoteRecurrenceImportIndexRepair,
  CLASSIFICATION_TYPES_MIGRATION,
  CLASSIFICATION_TYPES_SCHEMA,
  classificationTypesStatements,
  assertClassificationTypesReady,
  DATED_FX_MIGRATION,
  DATED_FX_SCHEMA,
  datedFxStatements,
  assertDatedFxReady,
  BACKEND_FOUNDATION_MIGRATION,
  BACKEND_FOUNDATION_SCHEMA,
  backendFoundationStatements,
  assertBackendFoundationReady,
  assertSupportedSchemaVersion,
} from '@shikin/finance-core'
import Database from 'better-sqlite3'
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { PRIVATE_FILE_MODE, ensurePrivateDirectory, hardenPathMode } from './app-data-dir.js'
import {
  prepareStorageForWrite,
  storageContext,
  validateNativeSqliteBinding,
} from './storage-context.js'

const DB_PATH = storageContext.databasePath
const BACKUP_DIR = storageContext.backupDir
const RESTORE_LOCK_PATH = storageContext.restoreLockPath
const HOSTED_PROCESS_PATH = join(storageContext.appDataDir, '.shikin-web.pid')
const LEGACY_DB_PATHS = storageContext.allowLegacyMigration
  ? [...new Set([storageContext.appConfigDir, storageContext.legacyAppDataDir])]
      .filter((dir) => dir !== storageContext.appDataDir)
      .map((dir) => join(dir, 'shikin.db'))
  : []
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const
const SQLITE_FAMILY_SUFFIXES = ['', ...SQLITE_SIDECAR_SUFFIXES] as const
const MAX_BACKUP_METADATA_ENTRIES = 20
export const DATABASE_BACKUP_SETTING_KEY = 'database_backups'
const REQUIRED_CORE_TABLES = [
  '_migrations',
  'accounts',
  'categories',
  'transactions',
  'settings',
] as const
// fallow-ignore-next-line unused-export
export const REQUIRED_MIGRATIONS = CURRENT_SHIKIN_MIGRATIONS
// Minimum legacy inputs for the supported staged 019 -> 020 -> 021 path.
// Do not substitute latest-schema requirements here.
const RESTORE_MIGRATION_INPUT_SCHEMA: Record<string, readonly string[]> = {
  accounts: ['type', 'account_mode'],
  investments: ['id', 'avg_cost_basis'],
  stock_prices: ['id', 'currency'],
  recurring_rules: ['id'],
  net_worth_snapshots: ['id'],
  recaps: ['id'],
}
// CLI-owned on purpose: staged-restore validation (assertSupportedRestoreSchema) also uses this
// list, so it must not follow CURRENT_SHIKIN_SCHEMA. A future current-schema change must not
// tighten which 019+ backups can be restored.
const REQUIRED_CLI_QOL_SCHEMA: Record<string, readonly string[]> = {
  accounts: ['account_mode'],
  settings: ['key', 'value', 'updated_at'],
  transactions: [
    'status',
    'source',
    'note',
    'recurring_rule_id',
    'is_placeholder',
    'placeholder_status',
    'resolved_at',
    'resolved_by_transaction_id',
    'placeholder_reason',
    'placeholder_parent_transaction_id',
    'ledger_treatment',
    'reporting_treatment',
    'transaction_kind',
    'staging_batch_id',
    'reconciliation_id',
    'matched_transaction_id',
    'is_archived',
  ],
  audit_log: [
    'id',
    'entity',
    'entity_id',
    'action',
    'before_json',
    'after_json',
    'source',
    'note',
    'created_at',
  ],
  cashflow_buckets: [
    'id',
    'name',
    'description',
    'target_amount',
    'balance',
    'currency',
    'sort_order',
    'is_active',
    'created_at',
    'updated_at',
  ],
  cashflow_bucket_allocations: [
    'id',
    'bucket_id',
    'transaction_id',
    'amount',
    'currency',
    'allocation_date',
    'source',
    'note',
    'created_at',
  ],
  category_suggestions: [
    'id',
    'transaction_id',
    'description',
    'suggested_category_id',
    'suggested_subcategory_id',
    'confidence',
    'status',
    'source',
    'note',
    'created_at',
    'reviewed_at',
  ],
  credit_card_statements: [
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
    'created_at',
    'updated_at',
  ],
  account_reconciliations: [
    'id',
    'account_id',
    'reconciliation_date',
    'actual_balance',
    'stored_balance_before',
    'ledger_balance_before',
    'ledger_balance_after',
    'adjustment_amount',
    'adjustment_transaction_id',
    'staging_batch_id',
    'statement_start_date',
    'statement_end_date',
    'source',
    'note',
    'created_at',
  ],
  receivables: [
    'id',
    'payer',
    'amount',
    'received_amount',
    'currency',
    'due_date',
    'project_reference',
    'invoice_reference',
    'status',
    'account_id',
    'matched_transaction_id',
    'notes',
    'source',
    'note',
    'created_at',
    'updated_at',
  ],
}

export type DatabaseBackupMetadata = {
  path: string
  createdAt: string
  sizeBytes: number
  totalPages: number
  remainingPages: number
  sourcePath: string
  kind: 'manual'
  metadataWarning?: string
}

export type DatabaseRestoreMetadata = {
  sourcePath: string
  restoredAt: string
  rollbackPath: string | null
  sizeBytes: number
  metadataWarning?: string
}

export type DatabaseRestoreDryRunResult = {
  dryRun: true
  sourcePath: string
  validatedAt: string
  backupValidated: true
  wouldRestore: true
  wouldCreateRollback: boolean
  requiresApply: true
  applyPreconditionsChecked: false
  applyMayStillFailReasons: string[]
  sizeBytes: number
  integrityCheck: string
  foreignKeyViolations: number
}

export type DatabaseRestoreAppliedResult = DatabaseRestoreMetadata & {
  dryRun: false
  integrityCheck: string
  foreignKeyViolations: number
}

export type DatabaseRestoreResult = DatabaseRestoreDryRunResult | DatabaseRestoreAppliedResult

type ActiveDatabaseHandle = {
  pid: number
  fd: string
  path: string
  command: string
}

type DatabaseBackupSettings = {
  lastBackup?: DatabaseBackupMetadata
  backups?: DatabaseBackupMetadata[]
  lastRestore?: DatabaseRestoreMetadata
  updatedAt?: string
}

type RestoreCandidate = {
  sourcePath: string
  tempPath: string
  sizeBytes: number
  integrityCheck: string
  foreignKeyViolations: number
}

class DatabaseRestoreBlockedError extends Error {
  readonly code:
    | 'RESTORE_ACTIVE_HANDLES'
    | 'RESTORE_UNSUPPORTED_PLATFORM'
    | 'RESTORE_SOURCE_IS_ACTIVE_DB'
    | 'RESTORE_LOCK_EXISTS'
  readonly activeHandles: ActiveDatabaseHandle[]

  constructor(
    message: string,
    activeHandles: ActiveDatabaseHandle[] = [],
    code:
      | 'RESTORE_ACTIVE_HANDLES'
      | 'RESTORE_UNSUPPORTED_PLATFORM'
      | 'RESTORE_SOURCE_IS_ACTIVE_DB'
      | 'RESTORE_LOCK_EXISTS' = 'RESTORE_ACTIVE_HANDLES'
  ) {
    super(message)
    this.name = 'DatabaseRestoreBlockedError'
    this.code = code
    this.activeHandles = activeHandles
  }
}

class DatabaseRestoreSourceError extends Error {
  readonly code = 'RESTORE_SOURCE_HAS_SIDECARS'
  readonly sidecars: string[]

  constructor(message: string, sidecars: string[]) {
    super(message)
    this.name = 'DatabaseRestoreSourceError'
    this.sidecars = sidecars
  }
}

function convertParams(sql: string): string {
  return sql.replace(/\$(\d+)/g, '?')
}

let _db: Database.Database | null = null
let _dbIdentity: string | null = null
let readOnlyLedger = false

function formatTimestampForFileName(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.(\d{3})Z$/, '$1Z')
}

function sqliteFamilyPaths(dbPath = DB_PATH): string[] {
  return SQLITE_FAMILY_SUFFIXES.map((suffix) => `${dbPath}${suffix}`)
}

function fileIdentity(path: string): string | null {
  try {
    const stats = statSync(path)
    if (!stats.isFile()) return null
    return `${stats.dev}:${stats.ino}`
  } catch {
    return null
  }
}

function sqliteFamilyFileIdentities(dbPath = DB_PATH): Set<string> {
  const identities = new Set<string>()
  for (const familyPath of sqliteFamilyPaths(dbPath)) {
    const identity = fileIdentity(familyPath)
    if (identity) identities.add(identity)
  }
  return identities
}

function removeSqliteSidecarFiles(dbPath = DB_PATH): void {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    rmSync(`${dbPath}${suffix}`, { force: true })
  }
}

function copySqliteFamily(sourcePath: string, destinationPath: string): void {
  for (const suffix of SQLITE_FAMILY_SUFFIXES) {
    const source = `${sourcePath}${suffix}`
    if (suffix && !existsSync(source)) continue
    const destination = `${destinationPath}${suffix}`
    copyFileSync(source, destination, constants.COPYFILE_EXCL)
    hardenPathMode(destination, PRIVATE_FILE_MODE)
    syncPath(destination)
  }
  syncPath(dirname(destinationPath))
}

function syncPath(path: string): void {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function uniqueBackupPath(prefix: string, createdAt: Date): string {
  const stamp = formatTimestampForFileName(createdAt)
  let candidate = join(BACKUP_DIR, `${prefix}-${stamp}.db`)
  let attempt = 2

  while (existsSync(candidate)) {
    candidate = join(BACKUP_DIR, `${prefix}-${stamp}-${attempt}.db`)
    attempt += 1
  }

  return candidate
}

function safeJsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value.trim() === '') return fallback

  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function readJsonSettingFromDb<T>(db: Database.Database, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1').get(key) as
    | { value?: string }
    | undefined
  return safeJsonParse(row?.value, fallback)
}

function writeJsonSettingInDb(db: Database.Database, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
  ).run(key, JSON.stringify(value))
}

function readBackupSettings(db: Database.Database): DatabaseBackupSettings {
  const parsed = readJsonSettingFromDb<unknown>(db, DATABASE_BACKUP_SETTING_KEY, {})
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as DatabaseBackupSettings)
    : {}
}

function recordBackupMetadata(db: Database.Database, metadata: DatabaseBackupMetadata): void {
  const current = readBackupSettings(db)
  const backups = Array.isArray(current.backups) ? current.backups : []
  const deduped = backups.filter((backup) => backup?.path !== metadata.path)

  writeJsonSettingInDb(db, DATABASE_BACKUP_SETTING_KEY, {
    ...current,
    lastBackup: metadata,
    backups: [metadata, ...deduped].slice(0, MAX_BACKUP_METADATA_ENTRIES),
    updatedAt: metadata.createdAt,
  })
}

function recordRestoreMetadata(db: Database.Database, metadata: DatabaseRestoreMetadata): void {
  const current = readBackupSettings(db)
  writeJsonSettingInDb(db, DATABASE_BACKUP_SETTING_KEY, {
    ...current,
    lastRestore: metadata,
    updatedAt: metadata.restoredAt,
  })
}

function checkpointWal(
  database: Database.Database,
  { requireComplete = false }: { requireComplete?: boolean } = {}
): Record<string, unknown> {
  const [result = {}] = database.pragma('wal_checkpoint(TRUNCATE)') as Array<
    Record<string, unknown>
  >
  const busy = Number(result.busy ?? 0)
  const log = Number(result.log ?? -1)
  const checkpointed = Number(result.checkpointed ?? -1)

  if (requireComplete && (busy !== 0 || (log >= 0 && checkpointed >= 0 && checkpointed !== log))) {
    throw new Error('Could not fully checkpoint the database WAL before continuing')
  }

  return result
}

class DatabaseIntegrityError extends Error {}

function assertSqliteHeader(path: string): void {
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const header = Buffer.alloc(16)
    const bytesRead = readSync(fd, header, 0, header.length, 0)
    if (bytesRead < header.length || header.toString('ascii') !== 'SQLite format 3\0') {
      throw new DatabaseIntegrityError('Invalid SQLite database file')
    }
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

function assertRestoreSourceUsable(resolvedSourcePath: string, sourceIdentity: string): void {
  const livePaths = [DB_PATH, ...LEGACY_DB_PATHS]
  const dbFamily = new Set(livePaths.flatMap((path) => [...comparableSqliteFamilyPaths(path)]))
  let sourceComparablePath = resolvedSourcePath
  try {
    sourceComparablePath = realpathSync(resolvedSourcePath)
  } catch {
    // The file is already open. If realpath fails, still check the resolved
    // pathname and the opened file's identity against the active database family.
  }

  if (dbFamily.has(resolvedSourcePath) || dbFamily.has(sourceComparablePath)) {
    throw new DatabaseRestoreBlockedError(
      'Refusing to restore from the active database file or one of its SQLite sidecars. Choose a backup file from the backups directory or another safe location.',
      [],
      'RESTORE_SOURCE_IS_ACTIVE_DB'
    )
  }

  if (livePaths.some((path) => sqliteFamilyFileIdentities(path).has(sourceIdentity))) {
    throw new DatabaseRestoreBlockedError(
      'Refusing to restore from the active database file or a file-system alias to one of its SQLite files. Choose a backup file from the backups directory or another safe location.',
      [],
      'RESTORE_SOURCE_IS_ACTIVE_DB'
    )
  }

  const sourcePathsToCheck = Array.from(new Set([resolvedSourcePath, sourceComparablePath]))
  const sourceSidecars = sourcePathsToCheck.flatMap((path) =>
    SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${path}${suffix}`).filter((sidecarPath) =>
      existsSync(sidecarPath)
    )
  )
  if (sourceSidecars.length > 0) {
    throw new DatabaseRestoreSourceError(
      `Refusing to restore from ${resolvedSourcePath} because adjacent SQLite sidecar file(s) exist: ${sourceSidecars.join(', ')}. Create a clean backup with shikin backup-database and restore that artifact instead.`,
      sourceSidecars
    )
  }
}

function sqliteErrorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function isDatabaseCorruption(error: unknown): boolean {
  const code = sqliteErrorCode(error)
  return (
    error instanceof DatabaseIntegrityError ||
    code === 'SQLITE_NOTADB' ||
    code === 'SQLITE_CORRUPT' ||
    code?.startsWith('SQLITE_CORRUPT_') === true
  )
}

function checkpointActiveDatabaseWal(): void {
  const db = new Database(DB_PATH, { fileMustExist: true })
  try {
    // Drain any writer admitted before the marker appeared. New writers check
    // it under their SQLite write lock, so exclusivity survives this connection.
    db.transaction(() => assertRestoreLockHeld()).immediate()
    checkpointWal(db, { requireComplete: true })
  } finally {
    db.close()
  }
}

function metadataWarning(action: string, error: unknown): string {
  return `${action} succeeded, but metadata could not be recorded: ${error instanceof Error ? error.message : String(error)}`
}

function assertSupportedRestoreSchema(db: Database.Database, dbPath: string): void {
  const existingTables = getTableNames(db)
  const missingTables = REQUIRED_CORE_TABLES.filter((tableName) => !existingTables.has(tableName))
  if (missingTables.length > 0) {
    throw new Error(
      `Backup is not a supported Shikin database (${dbPath}); missing: ${missingTables.join(', ')}`
    )
  }

  if (!['id', 'name'].every((column) => getColumnNames(db, '_migrations').has(column))) {
    throw new Error('Backup has incompatible migration metadata.')
  }
  assertCliQolSchemaReady(db, dbPath)
  for (const [table, columns] of Object.entries(RESTORE_MIGRATION_INPUT_SCHEMA)) {
    const existing = getColumnNames(db, table)
    if (columns.some((column) => !existing.has(column))) {
      throw new Error(`Backup has incompatible legacy migration inputs on ${table}.`)
    }
  }
  const appliedMigrations = new Set(
    (db.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>).map(
      (row) => row.name
    )
  )
  // Restore eligibility deliberately stays at 019, independently of latest readiness.
  assertSupportedSchemaVersion(
    db.prepare('SELECT id, name FROM _migrations').all() as Array<{ id: number; name: string }>
  )
  const previousMigrations = REQUIRED_MIGRATIONS.filter(
    (migration) => Number.parseInt(migration, 10) <= 19
  )
  const missingMigrations = previousMigrations.filter(
    (migration) => !appliedMigrations.has(migration)
  )
  if (missingMigrations.length > 0) {
    throw new Error(
      `Backup is too old or incomplete for automatic restore (${dbPath}); missing migrations: ${missingMigrations.join(', ')}`
    )
  }
}

function addColumnIfMissing(
  db: Database.Database,
  tableName: string,
  columnName: string,
  definition: string
): void {
  if (!getColumnNames(db, tableName).has(columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`)
  }
}

function applyRestoreCompatibleMigrations(db: Database.Database): void {
  const migrations = db.prepare('SELECT id, name FROM _migrations').all() as Array<{
    id: number
    name: string
  }>
  assertSupportedSchemaVersion(migrations)
  addColumnIfMissing(db, '_migrations', 'applied_at', 'TEXT')
  const applied = new Set(migrations.map(({ name }) => name))
  if (!applied.has('020_quote_recurrence_import_identity')) {
    addColumnIfMissing(db, 'transactions', 'import_source', 'TEXT')
    addColumnIfMissing(db, 'transactions', 'import_external_id', 'TEXT')
    addColumnIfMissing(db, 'transactions', 'import_fingerprint', 'TEXT')
    addColumnIfMissing(db, 'stock_prices', 'quote_currency', 'TEXT')
    addColumnIfMissing(
      db,
      'recurring_rules',
      'anchor_kind',
      "TEXT CHECK (anchor_kind IN ('fixed_day', 'end_of_month'))"
    )
    addColumnIfMissing(
      db,
      'recurring_rules',
      'anchor_day',
      'INTEGER CHECK (anchor_day BETWEEN 1 AND 31)'
    )
    addColumnIfMissing(db, 'net_worth_snapshots', 'currency', 'TEXT')
    db.exec(QUOTE_CURRENCY_BACKFILL_SQL)
    db.prepare(
      "INSERT OR IGNORE INTO _migrations (id, name) VALUES (20, '020_quote_recurrence_import_identity')"
    ).run()
  }

  const { checks, statements } = planQuoteRecurrenceImportIndexRepair(
    db.prepare<[], { name: string; sql: string | null }>(QUOTE_RECURRENCE_IMPORT_INDEX_QUERY).all()
  )
  for (const { sql, message } of checks) {
    if (db.prepare(sql).get()) {
      throw new Error(`${message}. Cannot repair the index without changing recorded evidence.`)
    }
  }
  for (const statement of statements) db.exec(statement)

  if (!applied.has(BACKEND_FOUNDATION_MIGRATION)) {
    const columns = Object.fromEntries(
      Object.keys(BACKEND_FOUNDATION_SCHEMA).map((table) => [table, [...getColumnNames(db, table)]])
    )
    for (const statement of backendFoundationStatements(columns)) db.exec(statement)
  }
  if (!applied.has(DATED_FX_MIGRATION)) {
    const columns = Object.fromEntries(
      Object.keys(DATED_FX_SCHEMA).map((table) => [table, [...getColumnNames(db, table)]])
    )
    for (const statement of datedFxStatements(columns)) db.exec(statement)
  }
  if (!applied.has(CLASSIFICATION_TYPES_MIGRATION)) {
    for (const statement of classificationTypesStatements()) db.exec(statement)
  }
  if (!applied.has(SCOPED_BUDGETS_MIGRATION)) {
    for (const statement of scopedBudgetsStatements({
      budgets: [...getColumnNames(db, 'budgets')],
    }))
      db.exec(statement)
  }
  if (!applied.has(BUDGET_HISTORY_MIGRATION)) {
    for (const statement of budgetHistoryStatements()) db.exec(statement)
  }
  // Legacy tables have no column default; stamp markers only after their migrations succeed.
  db.exec(
    "UPDATE _migrations SET applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE applied_at IS NULL OR TRIM(applied_at) = ''"
  )
}

function assertDatabaseIntegrity(db: Database.Database, label: string): void {
  const integrityCheck = db.pragma('integrity_check', { simple: true })
  if (integrityCheck !== 'ok') {
    throw new DatabaseIntegrityError(
      `SQLite database failed integrity check (${label}): ${integrityCheck}`
    )
  }

  const [violation] = db.pragma('foreign_key_check') as unknown[]
  if (violation) {
    throw new DatabaseIntegrityError(
      `SQLite database failed foreign key check (${label}): ${JSON.stringify(violation)}`
    )
  }
}

function validateDatabaseFile(
  dbPath: string,
  label: string,
  options: { allowPreviousSchema?: boolean } = {}
): Omit<RestoreCandidate, 'sourcePath' | 'tempPath' | 'sizeBytes'> {
  assertSqliteHeader(dbPath)
  const db = new Database(dbPath, { fileMustExist: true })
  try {
    db.pragma('foreign_keys = ON')
    assertDatabaseIntegrity(db, label)
    if (options.allowPreviousSchema) {
      assertSupportedRestoreSchema(db, label)
      // This is the staged COPY only: upgrade and validate before promotion.
      db.transaction(() => {
        applyRestoreCompatibleMigrations(db)
        assertShikinSchemaReady(db, label)
      }).immediate()
      assertDatabaseIntegrity(db, label)
      if (db.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') {
        throw new Error('Could not make the staged restore database standalone')
      }
    } else {
      assertShikinSchemaReady(db, label)
    }
    return { integrityCheck: 'ok', foreignKeyViolations: 0 }
  } finally {
    db.close()
  }
}

function stageRestoreCandidate(sourcePath: string, stagingRoot: string): RestoreCandidate {
  const resolvedSourcePath = resolve(sourcePath)
  let sourceFd: number
  try {
    // A FIFO must not block open before we can check the file type.
    sourceFd = openSync(resolvedSourcePath, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    if (sqliteErrorCode(error) === 'ENOENT') {
      throw new Error(`Restore source does not exist: ${resolvedSourcePath}`, { cause: error })
    }
    throw error
  }

  try {
    const sourceStats = fstatSync(sourceFd)
    if (!sourceStats.isFile()) {
      throw new Error(`Restore source is not a file: ${resolvedSourcePath}`)
    }
    assertRestoreSourceUsable(resolvedSourcePath, `${sourceStats.dev}:${sourceStats.ino}`)

    const stagingDir = mkdtempSync(join(stagingRoot, '.shikin-restore-'))
    const tempPath = join(stagingDir, 'candidate.db')
    try {
      const destinationFd = openSync(tempPath, 'wx', PRIVATE_FILE_MODE)
      try {
        const buffer = Buffer.allocUnsafe(64 * 1024)
        let bytesRead: number
        while ((bytesRead = readSync(sourceFd, buffer, 0, buffer.length, null)) > 0) {
          writeFileSync(destinationFd, buffer.subarray(0, bytesRead))
        }
      } finally {
        closeSync(destinationFd)
      }

      hardenPathMode(tempPath, PRIVATE_FILE_MODE)
      const validation = validateDatabaseFile(tempPath, resolvedSourcePath, {
        allowPreviousSchema: true,
      })

      return {
        sourcePath: resolvedSourcePath,
        tempPath,
        sizeBytes: sourceStats.size,
        ...validation,
      }
    } catch (error) {
      rmSync(stagingDir, { recursive: true, force: true })
      throw error
    }
  } finally {
    closeSync(sourceFd)
  }
}

function cleanupRestoreCandidate(candidate: RestoreCandidate): void {
  rmSync(dirname(candidate.tempPath), { recursive: true, force: true })
}

async function backupDatabasePath(sourcePath: string, destinationPath: string): Promise<void> {
  const sourceDb = new Database(sourcePath, { readonly: true, fileMustExist: true })
  try {
    sourceDb.pragma('busy_timeout = 5000')
    await sourceDb.backup(destinationPath)
    hardenPathMode(destinationPath, PRIVATE_FILE_MODE)
  } finally {
    sourceDb.close()
  }
}

async function createRollbackBackup(): Promise<string> {
  ensurePrivateDirectory(BACKUP_DIR)
  const now = new Date()
  const rollbackPath = uniqueBackupPath('rollback-shikin', now)
  const recoveryPath = uniqueBackupPath('recovery-shikin', now)
  // SQLite may recover a hot journal or change the WAL/SHM even while opening
  // the ledger. Preserve the whole family first whenever sidecars exist.
  const hasSidecars = SQLITE_SIDECAR_SUFFIXES.some((suffix) => existsSync(`${DB_PATH}${suffix}`))
  if (hasSidecars) copySqliteFamily(DB_PATH, recoveryPath)

  try {
    assertSqliteHeader(DB_PATH)
    checkpointActiveDatabaseWal()
    await backupDatabasePath(DB_PATH, rollbackPath)
    const snapshot = new Database(rollbackPath, { readonly: true, fileMustExist: true })
    try {
      assertDatabaseIntegrity(snapshot, rollbackPath)
    } finally {
      snapshot.close()
    }
    syncPath(rollbackPath)
    syncPath(BACKUP_DIR)
  } catch (error) {
    rmSync(rollbackPath, { force: true })
    removeSqliteSidecarFiles(rollbackPath)
    if (!isDatabaseCorruption(error)) throw error
    if (!hasSidecars) copySqliteFamily(DB_PATH, recoveryPath)
    return recoveryPath
  }

  if (hasSidecars) {
    removeSqliteSidecarFiles(recoveryPath)
    rmSync(recoveryPath, { force: true })
  }
  return rollbackPath
}

function normalizeProcFdTarget(target: string): string {
  return target.endsWith(' (deleted)') ? target.slice(0, -' (deleted)'.length) : target
}

function comparableSqliteFamilyPaths(dbPath = DB_PATH): Set<string> {
  const paths = new Set<string>()
  for (const familyPath of sqliteFamilyPaths(dbPath)) {
    paths.add(resolve(familyPath))
    try {
      if (existsSync(familyPath)) paths.add(realpathSync(familyPath))
    } catch {
      // Best-effort process scan; resolved path remains in the set.
    }
  }
  return paths
}

function readProcessCommand(pid: number): string {
  try {
    const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
    const command = raw.split('\0').filter(Boolean).join(' ')
    return command || `pid:${pid}`
  } catch {
    return `pid:${pid}`
  }
}

function listActiveDatabaseHandles(dbPath = DB_PATH): ActiveDatabaseHandle[] {
  if (process.platform !== 'linux' || !existsSync('/proc')) return []

  const targetPaths = comparableSqliteFamilyPaths(dbPath)
  const targetIdentities = sqliteFamilyFileIdentities(dbPath)
  const handles: ActiveDatabaseHandle[] = []

  for (const entry of readdirSync('/proc', { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue
    const pid = Number(entry.name)
    const fdDir = `/proc/${pid}/fd`
    let fds: string[]

    try {
      fds = readdirSync(fdDir)
    } catch {
      continue
    }

    for (const fd of fds) {
      const fdPath = `${fdDir}/${fd}`
      let target: string
      try {
        target = normalizeProcFdTarget(readlinkSync(fdPath))
      } catch {
        continue
      }
      if (!target.startsWith('/')) continue

      if (targetPaths.has(target) || targetIdentities.has(fileIdentity(fdPath) ?? '')) {
        handles.push({ pid, fd, path: target, command: readProcessCommand(pid) })
      }
    }
  }

  return handles
}

function assertRestorePlatformSupported(): void {
  if (process.platform !== 'linux' || !existsSync('/proc')) {
    throw new DatabaseRestoreBlockedError(
      'CLI restore cannot safely verify external database handles on this platform. Use the Shikin app restore flow, or stop all Shikin processes and replace the database manually after creating a backup.',
      [],
      'RESTORE_UNSUPPORTED_PLATFORM'
    )
  }
}

function assertNoActiveDatabaseHandles(dbPath = DB_PATH): void {
  const activeHandles = listActiveDatabaseHandles(dbPath)
  if (activeHandles.length > 0) {
    throw new DatabaseRestoreBlockedError(
      `Refusing to restore while ${activeHandles.length} process handle(s) still reference the active Shikin database. Close Shikin, the browser data-server, MCP server, and any other CLI sessions, then retry.`,
      activeHandles,
      'RESTORE_ACTIVE_HANDLES'
    )
  }
}

function hostedProcessMarkerExists(): boolean {
  let marker: string
  try {
    marker = readFileSync(HOSTED_PROCESS_PATH, 'utf8')
  } catch (error) {
    if (sqliteErrorCode(error) === 'ENOENT') return false
    throw error
  }
  // A marker still being published must also block restore.
  const data: unknown = safeJsonParse(marker, null)
  const pid = data && typeof data === 'object' && 'pid' in data ? data.pid : null
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = sqliteErrorCode(error)
    if (code === 'ESRCH') return false
    if (code === 'EPERM') return true
    throw error
  }
}

function assertHostedWebStopped(): void {
  if (hostedProcessMarkerExists()) {
    throw new DatabaseRestoreBlockedError(
      'Refusing to restore while hosted web access is running or starting. Stop it, then retry.'
    )
  }
}

function restoreLockExists(): boolean {
  try {
    lstatSync(RESTORE_LOCK_PATH)
    return true
  } catch (error) {
    if (sqliteErrorCode(error) === 'ENOENT') return false
    throw error
  }
}

function assertRestoreLockAbsent(): void {
  if (restoreLockExists()) {
    throw new DatabaseRestoreBlockedError(
      'A database restore is in progress or requires recovery. Check its status before retrying.',
      [],
      'RESTORE_LOCK_EXISTS'
    )
  }
}

function assertRestoreLockHeld(): void {
  if (!restoreLockExists()) throw new Error('The database restore lock was removed during restore')
}

function acquireRestoreLock(): () => void {
  let fd: number
  try {
    fd = openSync(RESTORE_LOCK_PATH, 'wx', PRIVATE_FILE_MODE)
  } catch (error) {
    if (sqliteErrorCode(error) !== 'EEXIST') throw error
    throw new DatabaseRestoreBlockedError(
      `Another database restore appears to be in progress (${RESTORE_LOCK_PATH}). If no restore is running, inspect the lock for recovery instructions before removing it.`,
      [],
      'RESTORE_LOCK_EXISTS'
    )
  }
  try {
    try {
      writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    rmSync(RESTORE_LOCK_PATH, { force: true })
    throw error
  }

  return () => rmSync(RESTORE_LOCK_PATH, { force: true })
}

function writeRestoreLockState(rollbackPath: string | null, candidatePath: string): void {
  const fd = openSync(RESTORE_LOCK_PATH, 'r+')
  try {
    const state = {
      pid: process.pid,
      stage: 'ready-to-restore',
      updatedAt: new Date().toISOString(),
      rollbackPath,
      candidatePath,
    }
    ftruncateSync(fd)
    writeFileSync(fd, JSON.stringify(state))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  syncPath(dirname(RESTORE_LOCK_PATH))
}

function getTableNames(db: Database.Database): Set<string> {
  const tableRows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>
  return new Set(tableRows.map((row) => row.name))
}

function getColumnNames(db: Database.Database, tableName: string): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>).map(
      (column) => column.name
    )
  )
}

function assertRequiredColumns(
  db: Database.Database,
  dbPath: string,
  tableName: string,
  requiredColumns: readonly string[]
): void {
  const existingColumns = getColumnNames(db, tableName)
  const missingColumns = requiredColumns.filter((column) => !existingColumns.has(column))
  if (missingColumns.length > 0) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        `Missing required columns on ${tableName}: ${missingColumns.join(', ')}. ` +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }
}

function normalizeSqlDefinition(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function normalizeTransactionStatusDefault(value: unknown): string {
  let normalized = normalizeSqlDefinition(value)
  while (normalized.startsWith('(') && normalized.endsWith(')')) {
    normalized = normalized.slice(1, -1).trim()
  }
  return normalized.replace(/^['"]|['"]$/g, '')
}

function hasVerifiedTrigger(
  triggers: Array<{ name: string; sql?: string | null }>,
  name: string,
  snippets: string[]
): boolean {
  const triggerSql = normalizeSqlDefinition(triggers.find((trigger) => trigger.name === name)?.sql)
  return snippets.every((snippet) => triggerSql.includes(snippet))
}

function assertTransactionStatusReady(db: Database.Database, dbPath: string): void {
  const statusColumn = (
    db.prepare('PRAGMA table_info(transactions)').all() as Array<{
      name: string
      notnull?: number
      dflt_value?: unknown
    }>
  ).find((column) => column.name === 'status')
  if (!statusColumn) return

  const defaultValue = normalizeTransactionStatusDefault(statusColumn.dflt_value)
  const hasPostedDefault = defaultValue === 'posted'
  const hasNoDefault = defaultValue === ''
  if (!hasPostedDefault && !hasNoDefault) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        'The transactions.status column has an unsafe default. ' +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }
  if (Number(statusColumn.notnull ?? 0) === 1 && !hasPostedDefault) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        'The transactions.status column is missing the posted default. ' +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }

  const triggers = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'transactions'"
    )
    .all() as Array<{ name: string; sql?: string | null }>
  const hasInsertDefaultTrigger = hasVerifiedTrigger(
    triggers,
    'trg_transactions_status_insert_default',
    ['after insert on transactions', "update transactions set status = 'posted' where id = new.id"]
  )
  const hasUpdateDefaultTrigger = hasVerifiedTrigger(
    triggers,
    'trg_transactions_status_update_default',
    [
      'after update of status on transactions',
      "update transactions set status = 'posted' where id = new.id",
    ]
  )
  if (!hasPostedDefault) {
    if (!hasInsertDefaultTrigger || !hasUpdateDefaultTrigger) {
      throw new Error(
        `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
          'The transactions.status column is missing default-status protection. ' +
          'Open the Shikin app to finish initializing or migrating the shared database.'
      )
    }
  }

  const validStatusSnippets = [
    "new.status not in ('pending', 'posted', 'cleared')",
    'raise(abort',
    'invalid transaction status',
  ]
  if (
    !hasVerifiedTrigger(triggers, 'trg_transactions_status_insert_valid', [
      'before insert on transactions',
      ...validStatusSnippets,
    ]) ||
    !hasVerifiedTrigger(triggers, 'trg_transactions_status_update_valid', [
      'before update of status on transactions',
      ...validStatusSnippets,
    ])
  ) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        'The transactions.status column is missing valid-status protection. ' +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }
}

function assertCliQolTablesReady(existingTables: ReadonlySet<string>, dbPath: string): void {
  const missingTables = Object.keys(REQUIRED_CLI_QOL_SCHEMA).filter(
    (tableName) => !existingTables.has(tableName)
  )

  if (missingTables.length > 0) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        `Missing required tables for 016_cli_qol_foundation: ${missingTables.join(', ')}. ` +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }
}

function assertCliQolSchemaReady(db: Database.Database, dbPath: string): void {
  assertCliQolTablesReady(getTableNames(db), dbPath)
  for (const [tableName, columns] of Object.entries(REQUIRED_CLI_QOL_SCHEMA)) {
    assertRequiredColumns(db, dbPath, tableName, columns)
  }

  assertTransactionStatusReady(db, dbPath)
}

export function assertShikinSchemaReady(db: Database.Database, dbPath = DB_PATH): void {
  const existingTables = getTableNames(db)
  const missingTables = REQUIRED_CORE_TABLES.filter((tableName) => !existingTables.has(tableName))

  if (missingTables.length > 0) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        `Missing required tables: ${missingTables.join(', ')}. ` +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }

  assertRequiredColumns(db, dbPath, '_migrations', CURRENT_SHIKIN_SCHEMA._migrations)

  const migrationRows = db
    .prepare<[], { id: number; name: string }>('SELECT id, name FROM _migrations')
    .all()
  assertSupportedSchemaVersion(migrationRows)
  const appliedMigrations = new Set(migrationRows.map(({ name }) => name))

  const missingMigrations = REQUIRED_MIGRATIONS.filter(
    (migration) => !appliedMigrations.has(migration)
  )

  if (missingMigrations.length > 0) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        `Missing required migration metadata: ${missingMigrations.join(', ')}. ` +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }

  assertCliQolTablesReady(existingTables, dbPath)
  const missingCurrentTables = Object.keys(CURRENT_SHIKIN_SCHEMA).filter(
    (tableName) => !existingTables.has(tableName)
  )
  if (missingCurrentTables.length > 0) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        `Missing required tables: ${missingCurrentTables.join(', ')}. ` +
        'Open the Shikin app to finish initializing or migrating the shared database.'
    )
  }
  for (const [tableName, columns] of Object.entries(CURRENT_SHIKIN_SCHEMA)) {
    if (tableName !== '_migrations') assertRequiredColumns(db, dbPath, tableName, columns)
  }

  assertTransactionStatusReady(db, dbPath)
  const { statements } = planQuoteRecurrenceImportIndexRepair(
    db.prepare<[], { name: string; sql: string | null }>(QUOTE_RECURRENCE_IMPORT_INDEX_QUERY).all()
  )
  if (statements.length) {
    throw new Error(
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ` +
        'Quote or transaction import indexes need repair. Open the Shikin app to finish migration.'
    )
  }
  assertScopedBudgetsReady(
    { budgets: [...getColumnNames(db, 'budgets')] },
    db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{
      name: string
      sql: string | null
    }>
  )
  const schemaObjects = db
    .prepare<
      [],
      { name: string; sql: string | null }
    >("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger')")
    .all()
  const budgetHistoryColumns = { budget_revisions: [...getColumnNames(db, 'budget_revisions')] }
  try {
    assertBudgetHistoryReady(budgetHistoryColumns, schemaObjects)
  } catch (error) {
    throw new DatabaseInitializationError(
      'DATABASE_SCHEMA_NOT_READY',
      `Shikin database at ${dbPath} is not ready for CLI/MCP use. ${errorMessage(error)}. ` +
        'Open the Shikin app to check the database, or restore a known-good backup.',
      error
    )
  }
  assertClassificationTypesReady(
    Object.fromEntries(
      Object.keys(CLASSIFICATION_TYPES_SCHEMA).map((table) => [
        table,
        [...getColumnNames(db, table)],
      ])
    ),
    schemaObjects
  )
  assertDatedFxReady(
    Object.fromEntries(
      Object.keys(DATED_FX_SCHEMA).map((table) => [table, [...getColumnNames(db, table)]])
    ),
    db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('index', 'trigger')")
      .all() as Array<{ name: string; sql: string | null }>
  )
  assertBackendFoundationReady(
    Object.fromEntries(
      Object.keys(BACKEND_FOUNDATION_SCHEMA).map((table) => [table, [...getColumnNames(db, table)]])
    ),
    db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('index', 'trigger')")
      .all() as Array<{ name: string; sql: string | null }>,
    db.prepare('SELECT * FROM app_data_state').all() as Array<{
      id: number
      database_id: string
      data_revision: number
    }>
  )
}

type DatabaseInitializationErrorCode =
  | 'DATABASE_MISSING'
  | 'DATABASE_PERMISSION'
  | 'DATABASE_OPEN'
  | 'DATABASE_INVALID'
  | 'DATABASE_SCHEMA_NOT_READY'

class DatabaseInitializationError extends Error {
  readonly code: DatabaseInitializationErrorCode

  constructor(code: DatabaseInitializationErrorCode, message: string, cause: unknown) {
    super(message, { cause })
    this.name = 'DatabaseInitializationError'
    this.code = code
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function databaseInitializationError(error: unknown): DatabaseInitializationError {
  if (error instanceof DatabaseInitializationError) return error

  const code = sqliteErrorCode(error)
  const message = errorMessage(error)
  let databasePathErrorCode: string | undefined
  try {
    statSync(DB_PATH)
  } catch (pathError) {
    databasePathErrorCode = sqliteErrorCode(pathError)
  }
  if (
    code === 'SQLITE_NOTADB' ||
    code === 'SQLITE_CORRUPT' ||
    /not a database|malformed/i.test(message)
  ) {
    return new DatabaseInitializationError(
      'DATABASE_INVALID',
      `The Shikin database at ${DB_PATH} is invalid or corrupt. Original error: ${message}`,
      error
    )
  }
  if (/not ready for CLI\/MCP use/i.test(message)) {
    return new DatabaseInitializationError('DATABASE_SCHEMA_NOT_READY', message, error)
  }
  if (
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'SQLITE_PERM' ||
    code === 'SQLITE_AUTH' ||
    code === 'SQLITE_READONLY' ||
    databasePathErrorCode === 'EACCES' ||
    databasePathErrorCode === 'EPERM' ||
    /permission denied|access denied|readonly|read-only/i.test(message)
  ) {
    return new DatabaseInitializationError(
      'DATABASE_PERMISSION',
      `Permission denied while opening the Shikin database at ${DB_PATH}. Check ownership and access permissions. Original error: ${message}`,
      error
    )
  }
  if (/does not exist|no such file/i.test(message) || databasePathErrorCode === 'ENOENT') {
    return new DatabaseInitializationError(
      'DATABASE_MISSING',
      `The Shikin database does not exist at ${DB_PATH}. Open the Shikin app once to initialize the shared database before using the CLI or MCP server. Original error: ${message}`,
      error
    )
  }
  return new DatabaseInitializationError(
    'DATABASE_OPEN',
    `Unable to open the Shikin database at ${DB_PATH}. Original error: ${message}`,
    error
  )
}

function openDb(): Database.Database {
  try {
    return new Database(DB_PATH, { fileMustExist: true, readonly: readOnlyLedger })
  } catch (error) {
    throw databaseInitializationError(error)
  }
}

/**
 * Open the ledger read-only for this process: SQLite itself then refuses every write, so a bug in
 * a tool cannot change data. It never prepares or migrates storage, changes the journal mode or
 * file permissions, and `transaction` takes a deferred read snapshot. Call it before the first
 * query; the mode lasts until the process ends.
 */
export function openDatabaseReadOnly(): void {
  if (_db && !_db.readonly) {
    throw new Error('The ledger is already open for writing; open it read-only before any query.')
  }
  readOnlyLedger = true
}

function getDb(): Database.Database {
  // An admitted transaction can finish while restore attempts to drain it.
  if (_db?.inTransaction) return _db
  assertRestoreLockAbsent()
  if (_db) {
    if (_dbIdentity === fileIdentity(DB_PATH)) return _db
    close()
  }

  // No initialization from the read-only MCP entry point.
  validateNativeSqliteBinding()
  if (!readOnlyLedger) {
    const live = fileIdentity(DB_PATH)
    const hasDistinctLegacyDatabase = LEGACY_DB_PATHS.some(
      (path) => existsSync(path) && (live === null || fileIdentity(path) !== live)
    )
    if (hasDistinctLegacyDatabase) {
      ensurePrivateDirectory(dirname(DB_PATH))
      const release = acquireRestoreLock()
      try {
        prepareStorageForWrite()
      } finally {
        release()
      }
    } else if (live !== null) {
      // With a current ledger and no distinct legacy database there is no
      // family to move. Do not run migration outside the restore fence.
      ensurePrivateDirectory(dirname(DB_PATH))
    } else {
      prepareStorageForWrite()
    }
  }

  const identity = fileIdentity(DB_PATH)
  let db: Database.Database | null = null
  try {
    db = openDb()
    assertRestoreLockAbsent()
    if (identity !== fileIdentity(DB_PATH)) {
      throw new Error('The ledger file was replaced while it was opening; retry the operation')
    }
    db.pragma('foreign_keys = ON')
    assertShikinSchemaReady(db)
    if (!readOnlyLedger) {
      db.pragma('journal_mode = WAL')
      for (const path of sqliteFamilyPaths()) hardenPathMode(path, PRIVATE_FILE_MODE)
    }
    _db = db
    _dbIdentity = identity
    return db
  } catch (error) {
    try {
      db?.close()
    } catch {
      // Retain the initialization error as the diagnostic cause.
    }
    if (error instanceof DatabaseRestoreBlockedError) throw error
    throw databaseInitializationError(error)
  }
}

function writeTransaction<T>(db: Database.Database, fn: () => T): T {
  // better-sqlite3 uses savepoints for nesting inside the already admitted writer.
  if (db.readonly || db.inTransaction) return db.transaction(fn)()
  return db
    .transaction(() => {
      assertRestoreLockAbsent()
      if (_dbIdentity !== fileIdentity(DB_PATH)) {
        throw new Error('The ledger file was replaced before the write; retry the operation')
      }
      return fn()
    })
    .immediate()
}

export function getDatabasePath(): string {
  return DB_PATH
}

export function getDatabaseBackupDirectory(): string {
  return BACKUP_DIR
}

export async function backupDatabase(): Promise<DatabaseBackupMetadata> {
  const db = getDb()
  ensurePrivateDirectory(BACKUP_DIR)

  const createdAtDate = new Date()
  const backupPath = uniqueBackupPath('shikin', createdAtDate)
  let metadata: DatabaseBackupMetadata

  try {
    const backup = await db.backup(backupPath)
    hardenPathMode(backupPath, PRIVATE_FILE_MODE)
    validateDatabaseFile(backupPath, backupPath)
    removeSqliteSidecarFiles(backupPath)
    hardenPathMode(backupPath, PRIVATE_FILE_MODE)

    metadata = {
      path: backupPath,
      createdAt: createdAtDate.toISOString(),
      sizeBytes: statSync(backupPath).size,
      totalPages: backup.totalPages,
      remainingPages: backup.remainingPages,
      sourcePath: DB_PATH,
      kind: 'manual',
    }
  } catch (error) {
    rmSync(backupPath, { force: true })
    removeSqliteSidecarFiles(backupPath)
    throw error
  }

  try {
    writeTransaction(db, () => recordBackupMetadata(db, metadata))
  } catch (error) {
    metadata.metadataWarning = metadataWarning('Backup', error)
  }

  return metadata
}

export async function restoreDatabase({
  sourcePath,
  dryRun = true,
}: {
  sourcePath: string
  dryRun?: boolean
}): Promise<DatabaseRestoreResult> {
  validateNativeSqliteBinding()
  if (dryRun) {
    const candidate = stageRestoreCandidate(sourcePath, tmpdir())
    try {
      return {
        dryRun: true,
        sourcePath: candidate.sourcePath,
        validatedAt: new Date().toISOString(),
        backupValidated: true,
        wouldRestore: true,
        wouldCreateRollback: [DB_PATH, ...LEGACY_DB_PATHS].some((path) => existsSync(path)),
        requiresApply: true,
        applyPreconditionsChecked: false,
        applyMayStillFailReasons: [
          'restore_unsupported_platform',
          'restore_lock_exists',
          'restore_active_handles',
        ],
        sizeBytes: candidate.sizeBytes,
        integrityCheck: candidate.integrityCheck,
        foreignKeyViolations: candidate.foreignKeyViolations,
      }
    } finally {
      cleanupRestoreCandidate(candidate)
    }
  }

  assertRestorePlatformSupported()
  ensurePrivateDirectory(dirname(DB_PATH))
  const releaseRestoreLock = acquireRestoreLock()
  const restoredAt = new Date().toISOString()
  let candidate: RestoreCandidate | undefined
  let rollbackPath: string | null = null
  let liveFamilyChanged = false
  let preserveLock = false
  let restoreMetadataWarning: string | undefined

  try {
    close()
    assertHostedWebStopped()
    assertNoActiveDatabaseHandles()
    for (const legacyPath of LEGACY_DB_PATHS) {
      if (existsSync(legacyPath)) assertNoActiveDatabaseHandles(legacyPath)
    }
    candidate = stageRestoreCandidate(sourcePath, dirname(DB_PATH))
    // Apply is the only restore path that may migrate a legacy ledger.
    prepareStorageForWrite()
    assertNoActiveDatabaseHandles()

    if (existsSync(DB_PATH)) rollbackPath = await createRollbackBackup()

    const { sourcePath: stagedSource, sizeBytes } = candidate
    const staged = new Database(candidate.tempPath, { fileMustExist: true })
    try {
      staged.pragma('foreign_keys = ON')
      try {
        recordRestoreMetadata(staged, {
          sourcePath: stagedSource,
          restoredAt,
          rollbackPath,
          sizeBytes,
        })
      } catch (error) {
        restoreMetadataWarning = metadataWarning('Restore', error)
      }
    } finally {
      staged.close()
    }
    syncPath(candidate.tempPath)
    assertHostedWebStopped()
    assertNoActiveDatabaseHandles()
    writeRestoreLockState(rollbackPath, candidate.tempPath)
    liveFamilyChanged = true
    removeSqliteSidecarFiles(DB_PATH)
    // A same-filesystem rename publishes the checked standalone file without
    // opening the damaged destination as SQLite.
    renameSync(candidate.tempPath, DB_PATH)
    syncPath(dirname(DB_PATH))

    return {
      sourcePath: candidate.sourcePath,
      restoredAt,
      rollbackPath,
      sizeBytes: candidate.sizeBytes,
      ...(restoreMetadataWarning ? { metadataWarning: restoreMetadataWarning } : {}),
      dryRun: false,
      integrityCheck: candidate.integrityCheck,
      foreignKeyViolations: candidate.foreignKeyViolations,
    }
  } catch (error) {
    if (liveFamilyChanged && rollbackPath && candidate) {
      try {
        const stagedRollback = join(dirname(candidate.tempPath), 'rollback.db')
        copySqliteFamily(rollbackPath, stagedRollback)
        removeSqliteSidecarFiles(DB_PATH)
        for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
          const from = `${stagedRollback}${suffix}`
          if (existsSync(from)) renameSync(from, `${DB_PATH}${suffix}`)
        }
        renameSync(stagedRollback, DB_PATH)
        syncPath(dirname(DB_PATH))
      } catch (rollbackError) {
        preserveLock = true
        throw new Error(
          `Database restore failed and automatic rollback could not be completed. Keep Shikin closed. The recovery file family is at ${rollbackPath}. Restore error: ${errorMessage(error)}. Rollback error: ${errorMessage(rollbackError)}`,
          { cause: rollbackError }
        )
      }
    }
    throw error
  } finally {
    try {
      if (candidate) cleanupRestoreCandidate(candidate)
    } finally {
      if (!preserveLock) releaseRestoreLock()
    }
  }
}

export function query<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[] {
  const db = getDb()
  const converted = convertParams(sql)
  const stmt = db.prepare(converted)
  const run = () => stmt.all(...(params || [])) as T[]
  return stmt.readonly || db.readonly || db.inTransaction ? run() : writeTransaction(db, run)
}

export function execute(
  sql: string,
  params?: unknown[]
): { rowsAffected: number; lastInsertId: number } {
  const db = getDb()
  const converted = convertParams(sql)
  const stmt = db.prepare(converted)
  const run = () => {
    const result = stmt.run(...(params || []))
    return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
  }
  return stmt.readonly || db.readonly || db.inTransaction ? run() : writeTransaction(db, run)
}

export function transaction<T>(fn: () => T): T {
  return writeTransaction(getDb(), fn)
}

export function close(): void {
  if (_db) {
    _db.close()
    _db = null
    _dbIdentity = null
  }
}
