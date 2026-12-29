// @vitest-environment node
import Database from 'better-sqlite3'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Ledger from './database.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

vi.mock(import('node:fs'), async (importOriginal) => {
  const fs = await importOriginal()
  return { ...fs, openSync: vi.fn(fs.openSync), renameSync: vi.fn(fs.renameSync) }
})

let home: string
let ledger: typeof Ledger

function seed(path: string, name: string, version?: 19 | 20 | 24): void {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  try {
    runHostedTestMigrations(db, version)
    db.prepare(
      "INSERT INTO accounts (id, name, type, currency) VALUES ('bank', ?, 'checking', 'MXN')"
    ).run(name)
  } finally {
    db.close()
  }
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'shikin-restore-safety-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  vi.stubEnv('XDG_DATA_HOME', join(home, '.local', 'share'))
  vi.stubEnv('SHIKIN_RESPECT_XDG_DATA_HOME', '0')
  vi.stubEnv('SHIKIN_MIGRATE_LEGACY_DATA', '0')
  // The database resolves its immutable storage context at module load.
  vi.resetModules()
  ledger = await import('./database.js')
})

afterEach(() => {
  ledger.close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.mocked(openSync).mockClear()
  vi.mocked(renameSync).mockClear()
  rmSync(home, { recursive: true, force: true })
})

it('opens a writable ledger without marking a hard-linked legacy entry as a restore', () => {
  const live = ledger.getDatabasePath()
  const legacy = join(home, '.config', 'com.asf.shikin', 'shikin.db')
  seed(live, 'before edit')
  mkdirSync(dirname(legacy), { recursive: true })
  linkSync(live, legacy)

  ledger.execute("UPDATE accounts SET name = 'after edit' WHERE id = 'bank'")

  expect(ledger.query("SELECT name FROM accounts WHERE id = 'bank'")).toEqual([
    { name: 'after edit' },
  ])
  expect(existsSync(legacy)).toBe(true)
  expect(openSync).not.toHaveBeenCalledWith(`${live}.restore.lock`, 'wx', expect.anything())
})

it('can restore the returned rollback immediately after replacing a WAL ledger', async () => {
  const live = ledger.getDatabasePath()
  const sourcePath = join(home, 'candidate.db')
  seed(live, 'original')
  seed(sourcePath, 'candidate')
  const writer = new Database(live)
  try {
    expect(writer.pragma('journal_mode = WAL', { simple: true })).toBe('wal')
    writer.exec("UPDATE accounts SET name = 'last committed edit'")
  } finally {
    writer.close()
  }
  const result = await ledger.restoreDatabase({ sourcePath, dryRun: false })
  if (result.dryRun || !result.rollbackPath) throw new Error('Expected a rollback')
  const rollback = { sourcePath: result.rollbackPath }
  expect(await ledger.restoreDatabase({ ...rollback, dryRun: true })).toMatchObject({
    backupValidated: true,
  })
  await ledger.restoreDatabase({ ...rollback, dryRun: false })
  expect(ledger.query('SELECT name FROM accounts')).toEqual([{ name: 'last committed edit' }])
})

it.each(['-wal', '-shm', '-journal'])(
  'preserves orphaned %s evidence when the main file is absent',
  async (suffix) => {
    const live = ledger.getDatabasePath()
    const sourcePath = join(home, 'candidate.db')
    seed(sourcePath, 'candidate')
    mkdirSync(dirname(live), { recursive: true })
    const evidence = Buffer.from('synthetic orphaned database evidence')
    writeFileSync(live + suffix, evidence)
    await expect(ledger.restoreDatabase({ sourcePath, dryRun: false })).rejects.toThrow(/sidecar/i)
    expect(existsSync(live)).toBe(false)
    expect(readFileSync(live + suffix)).toEqual(evidence)
    expect(existsSync(live + '.restore.lock')).toBe(false)
  }
)

it('refuses a competing CLI write after the rollback snapshot and before promotion', async () => {
  const live = ledger.getDatabasePath()
  const sourcePath = join(home, 'candidate.db')
  seed(live, 'before restore')
  seed(sourcePath, 'candidate')
  // Load an adapter with an independent SQLite connection to the same path.
  vi.resetModules()
  const competingCli = await import('./database.js')
  const backup = Database.prototype.backup
  const attempts: Array<string | undefined> = []
  // Use real SQLite connections for both adapters; only schedule the competitor
  // once SQLite finishes writing the rollback snapshot.
  vi.spyOn(Database.prototype, 'backup').mockImplementation(async function (
    this: Database.Database,
    destination,
    options
  ) {
    const result = await backup.call(this, destination, options)
    if (this.name === live && destination !== live) {
      try {
        competingCli.execute(
          "UPDATE accounts SET name = 'confirmed concurrent edit' WHERE id = 'bank'"
        )
        attempts.push('acknowledged')
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
        attempts.push(typeof code === 'string' ? code : undefined)
      } finally {
        competingCli.close()
      }
    }
    return result
  })

  const restore = await ledger.restoreDatabase({ sourcePath, dryRun: false })
  expect(attempts).toEqual(['RESTORE_LOCK_EXISTS'])
  if (restore.dryRun || !restore.rollbackPath)
    throw new Error('Expected applied restore with rollback')
  const rollback = new Database(restore.rollbackPath, { readonly: true })
  try {
    expect(rollback.prepare("SELECT name FROM accounts WHERE id = 'bank'").pluck().get()).toBe(
      'before restore'
    )
  } finally {
    rollback.close()
  }
  expect(ledger.query("SELECT name FROM accounts WHERE id = 'bank'")).toEqual([
    { name: 'candidate' },
  ])
})

it('restores a valid 019 backup over corrupt bytes and preserves the entire damaged family', async () => {
  const live = ledger.getDatabasePath()
  const sourcePath = join(home, 'candidate.db')
  seed(sourcePath, 'recovered account', 19)
  mkdirSync(dirname(live), { recursive: true })
  const damagedFamily = {
    '': Buffer.from('not an SQLite database\0\xff', 'latin1'),
    '-wal': Buffer.from([1, 2, 3, 255]),
    '-shm': Buffer.from([4, 5, 6, 255]),
    '-journal': Buffer.from([7, 8, 9, 255]),
  }
  for (const [suffix, bytes] of Object.entries(damagedFamily)) {
    writeFileSync(`${live}${suffix}`, bytes)
  }

  const restore = await ledger.restoreDatabase({ sourcePath, dryRun: false })
  if (restore.dryRun || !restore.rollbackPath)
    throw new Error('Expected applied restore with recovery copy')
  for (const [suffix, bytes] of Object.entries(damagedFamily)) {
    const path = `${restore.rollbackPath}${suffix}`
    expect(readFileSync(path).equals(bytes)).toBe(true)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    if (suffix) expect(existsSync(`${live}${suffix}`)).toBe(false)
  }
  expect(ledger.query("SELECT name FROM accounts WHERE id = 'bank'")).toEqual([
    { name: 'recovered account' },
  ])
})

it('previews a restore without migrating a legacy AppConfig ledger or creating AppData', async () => {
  const live = ledger.getDatabasePath()
  const legacy = join(home, '.config', 'com.asf.shikin', 'shikin.db')
  const sourcePath = join(home, 'candidate.db')
  seed(legacy, 'legacy account', 24)
  seed(sourcePath, 'backup account', 19)
  const originalBytes = readFileSync(legacy)

  await expect(ledger.restoreDatabase({ sourcePath })).resolves.toMatchObject({
    dryRun: true,
    backupValidated: true,
    wouldCreateRollback: true,
  })
  expect(existsSync(dirname(live))).toBe(false)
  expect(readFileSync(legacy).equals(originalBytes)).toBe(true)
})

it('refuses an unready 020 ledger without switching DELETE journal mode or chmodding it', () => {
  const live = ledger.getDatabasePath()
  seed(live, 'unready account', 20)
  chmodSync(live, 0o640)

  expect(() => ledger.query('SELECT name FROM accounts')).toThrow(/missing required migration/i)
  const db = new Database(live, { readonly: true })
  try {
    expect(db.pragma('journal_mode', { simple: true })).toBe('delete')
    expect(statSync(live).mode & 0o777).toBe(0o640)
  } finally {
    db.close()
  }
})

it('rechecks the restore marker after BEGIN IMMEDIATE on a cached CLI connection', () => {
  const live = ledger.getDatabasePath()
  seed(live, 'before restore')
  ledger.query('SELECT name FROM accounts')
  const marker = `${live}.restore.lock`
  const transaction = Database.prototype.transaction
  vi.spyOn(Database.prototype, 'transaction').mockImplementation(function (
    this: Database.Database,
    callback
  ) {
    return transaction.call(this, (...args: unknown[]) => {
      if (this.name === live && this.inTransaction) writeFileSync(marker, '{}')
      return callback(...args)
    })
  })

  expect(() =>
    ledger.transaction(() =>
      ledger.execute("UPDATE accounts SET name = 'lost edit' WHERE id = 'bank'")
    )
  ).toThrow(expect.objectContaining({ code: 'RESTORE_LOCK_EXISTS' }))
  rmSync(marker)
  expect(ledger.query('SELECT name FROM accounts')).toEqual([{ name: 'before restore' }])
})

it('reinstates the corrupt live family byte-for-byte if candidate publication fails', async () => {
  const live = ledger.getDatabasePath()
  const sourcePath = join(home, 'candidate.db')
  seed(sourcePath, 'recovered account', 19)
  mkdirSync(dirname(live), { recursive: true })
  writeFileSync(live, 'damaged database')
  writeFileSync(`${live}-wal`, 'damaged WAL')

  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error('injected publication failure')
  })
  await expect(ledger.restoreDatabase({ sourcePath, dryRun: false })).rejects.toThrow(
    'injected publication failure'
  )
  expect(readFileSync(live, 'utf8')).toBe('damaged database')
  expect(readFileSync(`${live}-wal`, 'utf8')).toBe('damaged WAL')
  expect(existsSync(`${live}.restore.lock`)).toBe(false)
})
