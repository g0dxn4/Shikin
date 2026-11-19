// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import type * as DatabaseModule from './database.js'
import type { importTransactions as ImportTransactionsTool } from './tools/csv-import.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return { ...fs, open: vi.fn(fs.open) }
})

let dir: string
let file: string
let database: typeof DatabaseModule
let importTransactions: typeof ImportTransactionsTool

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shikin-csv-file-'))
  file = join(dir, 'statement.csv')
  vi.stubEnv('HOME', dir)
  vi.stubEnv('USERPROFILE', dir)
  vi.stubEnv('APPDATA', '')
  vi.stubEnv('XDG_DATA_HOME', '')
  vi.stubEnv('XDG_CONFIG_HOME', '')
  vi.stubEnv('SHIKIN_RESPECT_XDG_DATA_HOME', '')
  vi.stubEnv('SHIKIN_MIGRATE_LEGACY_DATA', '0')
  // Storage paths are bound on module load, after the test home is set.
  vi.resetModules()
  database = await import('./database.js')
  importTransactions = (await import('./tools/csv-import.js')).importTransactions

  const dbPath = database.getDatabasePath()
  expect(dbPath.startsWith(`${dir}${sep}`)).toBe(true)
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  try {
    runHostedTestMigrations(db)
    db.exec(`
      INSERT INTO settings (key, value) VALUES ('main_currency', 'USD');
      INSERT INTO accounts (id, name, type, currency, balance)
        VALUES ('bank', 'Checking', 'checking', 'USD', 10000);
    `)
  } finally {
    db.close()
  }
})

afterEach(() => {
  database?.close()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

async function importFile(input: Record<string, unknown> = {}) {
  return importTransactions.execute(
    importTransactions.schema.parse({ file, accountId: 'bank', ...input })
  )
}

function expectNoFileContents(result: unknown) {
  expect(JSON.stringify(result)).not.toMatch(/SECRET123/i)
}

function writeOversizedFile() {
  writeFileSync(file, 'SECRET123')
  truncateSync(file, 21 * 1024 * 1024)
}

describe('CSV import file boundary', () => {
  it.each([
    ['one-line credential', 'https://user:SECRET123@example.com', 1],
    ['NUL-separated environment', 'KEY=SECRET123\0OTHER=VALUE\0', 1],
    ['column-shaped canary without required headers', 'user,SECRETLOOKINGTOKEN123', 2],
  ])('does not echo a %s file', async (_name, contents, headerCellCount) => {
    writeFileSync(file, contents)
    const result = await importFile()
    expect(result).toMatchObject({
      success: false,
      reason: 'csv_validation_failed',
      headerCellCount,
      ignoredColumns: [],
      rows: [],
      errors: [{ messages: ['Missing required CSV columns: date, description, amount.'] }],
    })
    expect(result).not.toHaveProperty('previewToken')
    expectNoFileContents(result)
    expect(JSON.stringify(result)).not.toMatch(/SECRETLOOKINGTOKEN123/i)
  })

  it('does not plan rows or issue a token without required columns', async () => {
    writeFileSync(file, 'Date,Description,Currency\n2026-05-01,SECRET123,SECRET123\n')
    const result = await importFile()
    expect(result).toMatchObject({
      success: false,
      headerCellCount: 3,
      ignoredColumns: [],
      rows: [],
      errors: [{ messages: ['Missing required CSV columns: amount.'] }],
    })
    expect(result).not.toHaveProperty('previewToken')
    expectNoFileContents(result)
  })

  it('only names displayable duplicates in a transaction header', async () => {
    writeFileSync(
      file,
      'Date,Description,Amount,Memo,Memo,KEY=SECRET123,KEY=SECRET123\n2026-05-01,SECRET123,-4.50,x,y,a,b\n'
    )
    const result = await importFile()
    expect(result).toMatchObject({
      success: false,
      ignoredColumns: ['memo', 'memo'],
      unnamedIgnoredColumnCount: 2,
      rows: [],
      errors: [
        {
          messages: [
            'Duplicate CSV columns: memo.',
            'Duplicate CSV columns with names not shown: 1.',
          ],
        },
      ],
    })
    expect(result).not.toHaveProperty('previewToken')
    expectNoFileContents(result)
  })

  it.each(['directory', 'FIFO'])('refuses a %s for import and restore', async (kind) => {
    if (kind === 'directory') mkdirSync(file)
    else execFileSync('mkfifo', [file])

    const result = await importFile()
    expect(result).toMatchObject({ success: false, reason: 'csv_file_read_failed' })
    expectNoFileContents(result)
    await expect(database.restoreDatabase({ sourcePath: file })).rejects.toThrow(/not a file/i)
  })

  it('refuses a 21 MiB file', async () => {
    writeOversizedFile()
    const result = await importFile()
    expect(result).toMatchObject({
      success: false,
      reason: 'csv_file_read_failed',
      error: expect.stringMatching(/20 MB/),
    })
    expectNoFileContents(result)
  })

  it('enforces the read cap even if fstat reports zero bytes', async () => {
    writeOversizedFile()
    const fs = await vi.importActual<typeof fsPromises>('node:fs/promises')
    // Keep the reads real; change only the opened file's reported size.
    vi.mocked(fsPromises.open).mockImplementationOnce(async (path, flags, mode) => {
      const handle = await fs.open(path, flags, mode)
      const stats = await handle.stat()
      vi.spyOn(handle, 'stat').mockResolvedValueOnce(Object.assign(stats, { size: 0 }))
      return handle
    })
    const result = await importFile()
    expect(result).toMatchObject({
      success: false,
      reason: 'csv_file_read_failed',
      error: expect.stringMatching(/20 MB/),
    })
    expectNoFileContents(result)
  })

  it('refuses malformed UTF-8 after an otherwise valid header', async () => {
    writeFileSync(
      file,
      Buffer.concat([
        Buffer.from('Date,Description,Amount\n2026-05-01,SECRET123'),
        Buffer.from([0xc3, 0x28]),
        Buffer.from(',-4.50\n'),
      ])
    )
    const result = await importFile()
    expect(result).toMatchObject({
      success: false,
      reason: 'csv_file_read_failed',
      error: expect.stringMatching(/UTF-8/i),
    })
    expectNoFileContents(result)
  })

  it.each(['', 'Debit/Credit', 'Balance (€)', "Payee's name"])(
    'preserves bank CSV mapping with extra header %j while only naming Memo',
    async (extraHeader) => {
      writeFileSync(
        file,
        `\uFEFFDate,Description,Amount,Memo,${extraHeader}\n2026-05-01,Café,-4.50,PRIVATE MEMO,PRIVATE EXTRA\n`
      )
      const preview = await importFile()
      expect(preview).toMatchObject({
        success: true,
        mode: 'preview',
        ignoredColumns: ['memo'],
        unnamedIgnoredColumnCount: 1,
        summary: { totalRows: 1 },
        rows: [{ row: 2, lineNumber: 2, status: 'create' }],
        previewToken: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      })
      expect(database.query('SELECT id FROM transactions')).toEqual([])

      const applied = await importFile({ apply: true, previewToken: preview.previewToken })
      expect(applied).toMatchObject({
        success: true,
        mode: 'reviewed_atomic',
        ignoredColumns: ['memo'],
        unnamedIgnoredColumnCount: 1,
        summary: { totalRows: 1, importedRows: 1 },
      })
      expect(
        database.query(
          'SELECT account_id, date, description, type, amount, notes FROM transactions'
        )
      ).toEqual([
        {
          account_id: 'bank',
          date: '2026-05-01',
          description: 'Café',
          type: 'expense',
          amount: 450,
          notes: null,
        },
      ])
    }
  )
})
