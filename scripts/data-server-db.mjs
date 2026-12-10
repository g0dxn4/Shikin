import {
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { PRIVATE_FILE_MODE, hardenPathMode } from './app-data-dir.mjs'
import { runMigrations as upgradeCandidate } from './data-server-migrations.mjs'

const SIDECARS = ['-wal', '-shm', '-journal']

const REQUIRED_SHIKIN_TABLES = {
  _migrations: ['id', 'name'],
  accounts: ['id', 'name', 'balance'],
  categories: ['id', 'name', 'type'],
  transactions: ['id', 'account_id', 'type', 'amount', 'date'],
}

function ensureRequiredTableColumns(database, tableName, requiredColumns) {
  const existingColumns = new Set(
    database.pragma(`table_info(${tableName})`).map((column) => column.name)
  )
  const missingColumns = requiredColumns.filter((column) => !existingColumns.has(column))

  if (missingColumns.length > 0) {
    throw new Error(
      `Imported SQLite database is missing required Shikin columns on ${tableName}: ${missingColumns.join(', ')}`
    )
  }
}

export function checkpointWal(database, { requireComplete = false } = {}) {
  const [result = {}] = database.pragma('wal_checkpoint(TRUNCATE)')
  const busy = Number(result.busy ?? 0)
  const log = Number(result.log ?? -1)
  const checkpointed = Number(result.checkpointed ?? -1)

  if (requireComplete && (busy !== 0 || (log >= 0 && checkpointed >= 0 && checkpointed !== log))) {
    throw new Error('Could not fully checkpoint the database WAL before continuing')
  }

  return result
}

function ensureSqliteDatabaseBuffer(buffer) {
  const header = buffer.subarray(0, 16).toString('ascii')
  if (!header.startsWith('SQLite format 3')) {
    throw new Error('Invalid SQLite database file')
  }
}

function removeSqliteSidecarFiles(dbPath) {
  for (const suffix of SIDECARS) {
    const sidecarPath = `${dbPath}${suffix}`
    if (existsSync(sidecarPath)) {
      unlinkSync(sidecarPath)
    }
  }
}

function validateShikinDatabase(database) {
  const tableRows = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
  const existingTables = new Set(tableRows.map((row) => row.name))

  const missingTables = Object.keys(REQUIRED_SHIKIN_TABLES).filter(
    (tableName) => !existingTables.has(tableName)
  )
  if (missingTables.length > 0) {
    throw new Error(
      `Imported SQLite database is not a Shikin database. Missing required tables: ${missingTables.join(', ')}`
    )
  }

  for (const [tableName, requiredColumns] of Object.entries(REQUIRED_SHIKIN_TABLES)) {
    ensureRequiredTableColumns(database, tableName, requiredColumns)
  }

  const coreMigration = database
    .prepare("SELECT name FROM _migrations WHERE name = '001_core_tables' LIMIT 1")
    .get()

  if (!coreMigration) {
    throw new Error('Imported SQLite database is missing required Shikin migration metadata')
  }
}

function validateDatabaseFile(dbPath, label = dbPath) {
  let database
  try {
    database = new Database(dbPath, { readonly: true, fileMustExist: true })
    const integrityCheck = database.pragma('integrity_check', { simple: true })
    if (integrityCheck !== 'ok') {
      throw new Error(`SQLite database failed integrity check (${label}): ${integrityCheck}`)
    }
    database.pragma('foreign_keys = ON')
    const foreignKeyViolations = database.pragma('foreign_key_check')
    if (foreignKeyViolations.length > 0) {
      throw new Error(
        `SQLite database failed foreign key check (${label}): ${JSON.stringify(foreignKeyViolations[0])}`
      )
    }
    validateShikinDatabase(database)
  } finally {
    database?.close()
  }
}

function stageImportedBuffer(path, runMigrations) {
  let candidate
  validateDatabaseFile(path, 'import candidate')
  try {
    candidate = new Database(path, { fileMustExist: true })
    candidate.pragma('foreign_keys = ON')
    runMigrations(candidate)
    checkpointWal(candidate, { requireComplete: true })
    candidate.pragma('journal_mode = DELETE')
  } finally {
    candidate?.close()
  }
  validateDatabaseFile(path, 'upgraded import candidate')
  if (SIDECARS.some((suffix) => existsSync(`${path}${suffix}`))) {
    throw new Error('Staged database was not closed as a standalone file')
  }
}

function syncPath(path) {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function fileIdentity(path) {
  try {
    const stat = statSync(path, { bigint: true })
    return `${stat.dev}:${stat.ino}`
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function assertNoActiveDatabaseHandles(dbPath) {
  const identities = new Set(['', ...SIDECARS].map((suffix) => fileIdentity(`${dbPath}${suffix}`)))
  identities.delete(null)
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue
    const descriptors = join('/proc', pid, 'fd')
    let fds
    try {
      fds = readdirSync(descriptors)
    } catch (error) {
      if (['ENOENT', 'EACCES', 'EPERM'].includes(error?.code)) continue
      throw error
    }
    for (const fd of fds) {
      let identity
      try {
        identity = fileIdentity(join(descriptors, fd))
      } catch (error) {
        if (['EACCES', 'EPERM'].includes(error?.code)) continue
        throw error
      }
      if (identities.has(identity)) {
        const error = new Error(
          'Close the Shikin app, MCP and CLI sessions before restoring the database.'
        )
        error.statusCode = 409
        error.restoreCode = 'RESTORE_CLOSE_DESKTOP_AND_CLIENTS'
        throw error
      }
    }
  }
}

async function publishDatabase(sourcePath, dbPath) {
  // This server can be running only over a readable ledger. SQLite's online
  // backup replaces its contents transactionally, without changing the inode
  // or independently removing a live WAL family.
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true })
  try {
    await source.backup(dbPath)
  } finally {
    source.close()
  }
}

async function backupInto(sourceDatabase, destinationPath) {
  if (existsSync(destinationPath)) unlinkSync(destinationPath)
  removeSqliteSidecarFiles(destinationPath)
  await sourceDatabase.backup(destinationPath)
  hardenPathMode(destinationPath, PRIVATE_FILE_MODE)
}

export async function exportDatabaseBuffer({
  db,
  dbPath,
  tempDbPath = `${dbPath}.export-${process.pid}-${Date.now()}`,
}) {
  try {
    await backupInto(db, tempDbPath)
    validateDatabaseFile(tempDbPath, 'export snapshot')
    return readFileSync(tempDbPath)
  } finally {
    if (existsSync(tempDbPath)) unlinkSync(tempDbPath)
    removeSqliteSidecarFiles(tempDbPath)
  }
}

export async function importDatabaseBuffer({
  db,
  dbPath,
  buffer,
  tempDbPath = `${dbPath}.import-check-${randomUUID()}`,
  runMigrations = upgradeCandidate,
  reopen,
}) {
  if (process.platform !== 'linux') {
    const error = new Error(
      'Cannot verify other database handles on this platform. Restore in the Shikin desktop app.'
    )
    error.restoreCode = 'RESTORE_USE_DESKTOP'
    throw error
  }
  const lockPath = `${dbPath}.restore.lock`
  let lock
  try {
    lock = openSync(lockPath, 'wx', PRIVATE_FILE_MODE)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const conflict = new Error('A database restore is in progress or requires recovery.')
    conflict.statusCode = 409
    conflict.restoreCode = 'RESTORE_IN_PROGRESS'
    throw conflict
  }

  const backupPath = `${dbPath}.backup-${randomUUID()}`
  let keepLock = false
  let hasStage = false
  try {
    writeFileSync(lock, JSON.stringify({ pid: process.pid }))
    ensureSqliteDatabaseBuffer(buffer)
    const temp = openSync(tempDbPath, 'wx', PRIVATE_FILE_MODE)
    hasStage = true
    try {
      writeFileSync(temp, buffer)
    } finally {
      closeSync(temp)
    }
    stageImportedBuffer(tempDbPath, runMigrations)
    syncPath(tempDbPath)

    // Drain any earlier admitted writer before checkpoint and rollback capture.
    db.exec('BEGIN IMMEDIATE')
    db.exec('COMMIT')
    checkpointWal(db, { requireComplete: true })
    await backupInto(db, backupPath)
    validateDatabaseFile(backupPath, 'rollback snapshot')
    syncPath(backupPath)
    db.close()
    assertNoActiveDatabaseHandles(dbPath)

    ftruncateSync(lock)
    writeSync(
      lock,
      JSON.stringify({
        pid: process.pid,
        stage: 'ready-to-restore',
        rollbackPath: backupPath,
        candidatePath: tempDbPath,
      }),
      0,
      'utf8'
    )
    fsyncSync(lock)
    syncPath(dirname(dbPath))
    try {
      await publishDatabase(tempDbPath, dbPath)
      validateDatabaseFile(dbPath, 'restored database')
      reopen?.()
    } catch (error) {
      try {
        await publishDatabase(backupPath, dbPath)
      } catch (rollbackError) {
        keepLock = true
        const refusal = new Error(
          `Database restore and automatic rollback failed. Keep Shikin closed. Recovery snapshot: ${backupPath}. Restore error: ${error.message}. Rollback error: ${rollbackError.message}`,
          { cause: rollbackError }
        )
        refusal.restoreCode = 'RESTORE_RECOVERY_REQUIRED'
        refusal.restorePath = lockPath
        throw refusal
      }
      throw error
    }
    return { backupPath }
  } finally {
    try {
      if (hasStage && !keepLock) {
        rmSync(tempDbPath, { force: true })
        removeSqliteSidecarFiles(tempDbPath)
      }
    } finally {
      closeSync(lock)
      if (!keepLock) rmSync(lockPath)
    }
  }
}
