import Database from 'better-sqlite3'
import { closeSync, lstatSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  PRIVATE_FILE_MODE,
  createStorageContext,
  ensurePrivateDirectory,
  hasLegacyStorageToPrepare,
  prepareStorageContext,
  type StorageContext,
} from './app-data-dir.js'

export const storageContext = createStorageContext()

export class NativeSqliteBindingError extends Error {
  constructor(error: unknown) {
    super(
      'The better-sqlite3 native binding could not be loaded for this Node.js runtime. Reinstall or rebuild the CLI dependencies for the active Node ABI.',
      { cause: error }
    )
    this.name = 'NativeSqliteBindingError'
  }
}

export type ActiveDatabaseHandle = {
  pid: number
  fd: string
  path: string
  command: string
}

type DatabaseRestoreBlockedCode =
  | 'RESTORE_ACTIVE_HANDLES'
  | 'RESTORE_UNSUPPORTED_PLATFORM'
  | 'RESTORE_SOURCE_IS_ACTIVE_DB'
  | 'RESTORE_LOCK_EXISTS'

export class DatabaseRestoreBlockedError extends Error {
  constructor(
    message: string,
    readonly activeHandles: ActiveDatabaseHandle[] = [],
    readonly code: DatabaseRestoreBlockedCode = 'RESTORE_ACTIVE_HANDLES'
  ) {
    super(message)
    this.name = 'DatabaseRestoreBlockedError'
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

export function hostedProcessMarkerExists(appDataDir: string): boolean {
  const path = join(appDataDir, '.shikin-web.pid')
  const stats = lstatSync(path, { throwIfNoEntry: false })
  if (!stats) return false
  if (!stats.isFile()) return true

  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return false
    throw error
  }

  let pid: unknown
  try {
    pid = JSON.parse(raw)?.pid
  } catch {
    // A marker still being published must also block migration and restore.
    return true
  }
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
    return true
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (hasErrorCode(error, 'ESRCH')) return false
    if (hasErrorCode(error, 'EPERM')) return true
    throw error
  }
}

export function acquireRestoreLock(path: string): () => void {
  let fd: number
  try {
    fd = openSync(path, 'wx', PRIVATE_FILE_MODE)
  } catch (error) {
    if (!hasErrorCode(error, 'EEXIST')) throw error
    throw new DatabaseRestoreBlockedError(
      `Another database restore appears to be in progress (${path}). If no restore is running, inspect the lock for recovery instructions before removing it.`,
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
    rmSync(path, { force: true })
    throw error
  }

  return () => rmSync(path, { force: true })
}

type SqliteHandle = { close(): void }
type SqliteConstructor = new (filename: string) => SqliteHandle

const validatedBindings = new WeakMap<StorageContext, Set<SqliteConstructor>>()

/** Validate the native addon without reading or mutating any Shikin storage. */
export function validateNativeSqliteBinding(
  context: StorageContext = storageContext,
  Sqlite: SqliteConstructor = Database as unknown as SqliteConstructor
): void {
  let constructors = validatedBindings.get(context)
  if (constructors?.has(Sqlite)) return

  let database: SqliteHandle | null = null
  try {
    database = new Sqlite(':memory:')
    database.close()
    database = null
  } catch (error) {
    try {
      database?.close()
    } catch {
      // Keep the original native initialization failure as the cause.
    }
    throw new NativeSqliteBindingError(error)
  }

  if (!constructors) {
    constructors = new Set()
    validatedBindings.set(context, constructors)
  }
  constructors.add(Sqlite)
}

/** Native validation always precedes all directory preparation and legacy migration. */
export function prepareStorageForWrite(
  context: StorageContext = storageContext,
  Sqlite: SqliteConstructor = Database as unknown as SqliteConstructor
): string {
  validateNativeSqliteBinding(context, Sqlite)
  const migrate = hasLegacyStorageToPrepare(context)
  ensurePrivateDirectory(context.appDataDir)
  if (!migrate) return context.appDataDir

  const release = acquireRestoreLock(context.restoreLockPath)
  try {
    // Hosted startup publishes its PID before checking this lock. If it won,
    // never touch a WAL it may already be publishing, even without a base file.
    if (hostedProcessMarkerExists(context.appDataDir)) {
      if (lstatSync(context.databasePath, { throwIfNoEntry: false })?.isFile()) {
        return context.appDataDir
      }
      throw new DatabaseRestoreBlockedError(
        'Refusing to migrate the legacy ledger while hosted web access is running or starting. Stop it, then retry.'
      )
    }
    return prepareStorageContext(context)
  } finally {
    release()
  }
}
