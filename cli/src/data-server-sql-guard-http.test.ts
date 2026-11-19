// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createStorageContext } from './app-data-dir.js'

const BRIDGE_ORIGIN = 'http://localhost:1420'
const TOKEN = 'server-sql-guard-token'
const ROUTES = ['query', 'execute'] as const

async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Unable to determine ephemeral port'))
        return
      }
      probe.close((error) => (error ? reject(error) : resolvePort(address.port)))
    })
  })
}

// Dev mode (`pnpm dev`) authenticates with the bridge token; hosted mode
// (`shikin web`) with a same-origin request. The guard must hold in both.
describe.each([
  { mode: 'dev', hosted: false },
  { mode: 'hosted', hosted: true },
])('bridge SQL guard in $mode mode', ({ hosted }) => {
  let root = ''
  let databasePath = ''
  let serverUrl = ''
  let serverProcess: ChildProcessWithoutNullStreams | null = null
  let headers: Record<string, string> = {}

  async function post(path: string, body: unknown): Promise<Response> {
    return fetch(`${serverUrl}/api/${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  }

  async function sql(
    route: (typeof ROUTES)[number],
    statement: string,
    transactionId?: string
  ): Promise<{ status: number; body: unknown }> {
    const response = await post(`db/${route}`, { sql: statement, params: [], transactionId })
    return { status: response.status, body: await response.json() }
  }

  async function beginTransaction(): Promise<string> {
    const response = await post('db/transaction', { action: 'begin' })
    expect(response.status).toBe(200)
    const { transactionId } = await response.json()
    expect(typeof transactionId).toBe('string')
    return transactionId
  }

  async function expectServerAnswers(): Promise<void> {
    expect(await sql('query', 'SELECT 1 AS ok')).toEqual({ status: 200, body: [{ ok: 1 }] })
  }

  beforeAll(async () => {
    const port = await getFreePort()
    serverUrl = `http://127.0.0.1:${port}`
    root = mkdtempSync(join(tmpdir(), 'shikin-sql-guard-test-'))
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: root,
      XDG_DATA_HOME: join(root, 'xdg-data-home'),
      SHIKIN_DATA_SERVER_PORT: String(port),
    }
    if (hosted) {
      const webRoot = join(root, 'web')
      mkdirSync(webRoot)
      writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Shikin</title>')
      env.SHIKIN_WEB_HOSTED = '1'
      env.SHIKIN_WEB_STATIC_ROOT = webRoot
      headers = { 'Content-Type': 'application/json', Origin: serverUrl }
    } else {
      env.SHIKIN_DATA_SERVER_BRIDGE_TOKEN = TOKEN
      headers = {
        'Content-Type': 'application/json',
        Origin: BRIDGE_ORIGIN,
        'X-Shikin-Bridge': TOKEN,
      }
    }

    databasePath = createStorageContext(env).databasePath
    serverProcess = spawn('node', [resolve(process.cwd(), 'scripts/data-server.mjs')], {
      env,
      stdio: 'pipe',
    })
    for (let attempt = 0; ; attempt += 1) {
      if (serverProcess.exitCode !== null) {
        throw new Error(`data-server exited early with code ${serverProcess.exitCode}`)
      }
      try {
        if ((await post('db/query', { sql: 'SELECT 1', params: [] })).ok) break
      } catch {
        // Server is still starting.
      }
      if (attempt >= 50) throw new Error('Timed out waiting for data-server to start')
      await delay(100)
    }
  }, 30_000)

  afterAll(async () => {
    if (serverProcess && serverProcess.exitCode === null && serverProcess.signalCode === null) {
      const exited = once(serverProcess, 'exit')
      serverProcess.kill('SIGTERM')
      await exited
    }
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it.each(ROUTES)(
    'refuses ATTACH and VACUUM INTO on /api/db/%s without creating files',
    async (route) => {
      const attachedPath = join(root, `attached-${route}.db`)
      const vacuumPath = join(root, `vacuum-${route}.db`)

      for (const [statement, kind] of [
        [`ATTACH '${attachedPath}' AS leaked`, 'ATTACH'],
        [`VACUUM INTO '${vacuumPath}'`, 'VACUUM'],
        [`/**/ATTACH '${attachedPath}' AS leaked`, 'ATTACH'],
        [`-- note\nvacuum into '${vacuumPath}'`, 'VACUUM'],
      ]) {
        const result = await sql(route, statement)
        expect(result).toEqual({
          status: 400,
          body: { error: `Bridge SQL refused: ${kind} statements are not allowed.` },
        })
      }

      expect(existsSync(attachedPath)).toBe(false)
      expect(existsSync(vacuumPath)).toBe(false)
      await expectServerAnswers()
    }
  )

  it.each(ROUTES)(
    'refuses ATTACH and VACUUM INTO inside a transaction on /api/db/%s and keeps it usable',
    async (route) => {
      const attachedPath = join(root, `tx-attached-${route}.db`)
      const vacuumPath = join(root, `tx-vacuum-${route}.db`)
      const categoryId = `sql-guard-tx-${route}`
      const transactionId = await beginTransaction()

      expect(
        await sql(
          'execute',
          `INSERT INTO categories (id, name, type, sort_order) VALUES ('${categoryId}', 'Guard ${route}', 'expense', 990)`,
          transactionId
        )
      ).toMatchObject({ status: 200, body: { rowsAffected: 1 } })

      for (const statement of [
        `ATTACH '${attachedPath}' AS leaked`,
        `VACUUM INTO '${vacuumPath}'`,
      ]) {
        expect((await sql(route, statement, transactionId)).status).toBe(400)
      }

      expect(existsSync(attachedPath)).toBe(false)
      expect(existsSync(vacuumPath)).toBe(false)
      expect(
        await sql('query', `SELECT id FROM categories WHERE id = '${categoryId}'`, transactionId)
      ).toEqual({ status: 200, body: [{ id: categoryId }] })

      const commit = await post('db/transaction', { action: 'commit', transactionId })
      expect(await commit.json()).toEqual({ ok: true, status: 'committed' })
      expect(await sql('query', `SELECT id FROM categories WHERE id = '${categoryId}'`)).toEqual({
        status: 200,
        body: [{ id: categoryId }],
      })
    }
  )

  it('refuses raw transaction control and leaves the server-side transaction intact', async () => {
    const categoryId = 'sql-guard-raw-control'
    const transactionId = await beginTransaction()
    expect(
      await sql(
        'execute',
        `INSERT INTO categories (id, name, type, sort_order) VALUES ('${categoryId}', 'Guard raw control', 'expense', 991)`,
        transactionId
      )
    ).toMatchObject({ status: 200, body: { rowsAffected: 1 } })

    for (const route of ROUTES) {
      for (const [statement, kind] of [
        ['ROLLBACK', 'ROLLBACK'],
        ['COMMIT', 'COMMIT'],
        ['BEGIN', 'BEGIN'],
        ['SAVEPOINT guard', 'SAVEPOINT'],
      ]) {
        expect(await sql(route, statement, transactionId)).toEqual({
          status: 400,
          body: { error: `Bridge SQL refused: ${kind} statements are not allowed.` },
        })
      }
    }

    // The insert is still pending: other readers wait for the transaction, so
    // check it through the transaction itself, then commit it.
    expect(
      await sql('query', `SELECT id FROM categories WHERE id = '${categoryId}'`, transactionId)
    ).toEqual({ status: 200, body: [{ id: categoryId }] })
    const commit = await post('db/transaction', { action: 'commit', transactionId })
    expect(commit.status).toBe(200)
    expect(await commit.json()).toEqual({ ok: true, status: 'committed' })
    expect(await sql('query', `SELECT id FROM categories WHERE id = '${categoryId}'`)).toEqual({
      status: 200,
      body: [{ id: categoryId }],
    })

    // Raw BEGIN outside a transaction would otherwise hold the shared connection.
    expect((await sql('execute', 'BEGIN IMMEDIATE')).status).toBe(400)
    await expectServerAnswers()
  })

  it.each(ROUTES)(
    'relies on single-statement prepare: SELECT 1; ATTACH is refused on /api/db/%s',
    async (route) => {
      const attachedPath = join(root, `multi-${route}.db`)
      const result = await sql(route, `SELECT 1; ATTACH '${attachedPath}' AS leaked`)
      expect(result.status).toBe(500)
      expect(result.body).toEqual({
        error: 'The supplied SQL string contains more than one statement',
      })
      expect(existsSync(attachedPath)).toBe(false)
      await expectServerAnswers()
    }
  )

  it('has no file-reaching SQL functions', async () => {
    const writtenPath = join(root, 'writefile-target.txt')
    const loadExtension = await sql('query', "SELECT load_extension('x')")
    expect(loadExtension.status).toBe(500)
    expect(loadExtension.body).toEqual({ error: 'not authorized' })
    const writeFile = await sql('query', `SELECT writefile('${writtenPath}', 'y')`)
    expect(writeFile.status).toBe(500)
    expect(writeFile.body).toEqual({ error: 'no such function: writefile' })
    expect(existsSync(writtenPath)).toBe(false)
    await expectServerAnswers()
  })

  it('still runs the statements the app sends, including its two schema checks', async () => {
    await expectServerAnswers()
    const columnNames = (body: unknown) =>
      Array.isArray(body) ? body.map((column) => column?.name) : []

    // Migrations already add is_primary; remove it out-of-band so the app's own
    // ALTER really runs through the bridge.
    const directDb = new Database(databasePath, { fileMustExist: true })
    try {
      directDb.exec('ALTER TABLE accounts DROP COLUMN is_primary')
    } finally {
      directDb.close()
    }

    const before = await sql('query', 'PRAGMA table_info(accounts)')
    expect(before.status).toBe(200)
    expect(columnNames(before.body)).toContain('id')
    expect(columnNames(before.body)).not.toContain('is_primary')

    expect(
      await sql('execute', 'ALTER TABLE accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0')
    ).toMatchObject({ status: 200 })

    const after = await sql('query', 'PRAGMA main.table_info("accounts")')
    expect(after.status).toBe(200)
    expect(columnNames(after.body)).toContain('is_primary')
    expect(await sql('query', 'WITH x AS (SELECT 1 AS ok) SELECT ok FROM x')).toEqual({
      status: 200,
      body: [{ ok: 1 }],
    })
  })

  it.each(ROUTES)(
    'refuses any other ADD COLUMN on /api/db/%s and leaves the schema unchanged',
    async (route) => {
      const schema = async () =>
        sql('query', "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name")
      const before = await schema()
      expect(before.status).toBe(200)

      for (const statement of [
        "ALTER TABLE transactions ADD COLUMN zz TEXT CHECK (date < '2026-12-01')",
        'ALTER TABLE _migrations ADD COLUMN zz INTEGER',
        'ALTER TABLE accounts ADD COLUMN zz INTEGER',
        'ALTER TABLE accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK (0)',
      ]) {
        expect(await sql(route, statement)).toEqual({
          status: 400,
          body: {
            error:
              'Bridge SQL refused: only the accounts.is_primary ADD COLUMN migration is allowed.',
          },
        })
      }
      expect((await sql(route, 'PRAGMA table_info(transactions)')).status).toBe(400)

      expect(await schema()).toEqual(before)
    }
  )

  it.each(ROUTES)(
    'refuses table-valued pragma functions on /api/db/%s and never creates statistics tables',
    async (route) => {
      for (const statement of [
        'SELECT * FROM pragma_optimize',
        'SELECT * FROM pragma_optimize(0x10002)',
        'SELECT * FROM "PRAGMA_OPTIMIZE"(0x10002)',
        'SELECT * FROM main.[pragma_optimize]',
        "SELECT * FROM 'pragma_optimize'",
        "SELECT * FROM main.'pragma_optimize'",
        "SELECT * FROM 'pragma_optimize'(0x10002)",
        "SELECT * FROM accounts, 'pragma_optimize'",
      ]) {
        expect(await sql(route, statement)).toEqual({
          status: 400,
          body: { error: 'Bridge SQL refused: table-valued PRAGMA functions are not allowed.' },
        })
      }
      for (const statement of [
        "INSERT INTO sqlite_stat1 VALUES ('accounts', NULL, '1')",
        "INSERT INTO 'sqlite_stat1' VALUES ('accounts', NULL, '1')",
        'DELETE FROM "SQLITE_STAT4"',
      ]) {
        expect(await sql(route, statement)).toEqual({
          status: 400,
          body: { error: 'Bridge SQL refused: SQLite statistics tables are not allowed.' },
        })
      }

      expect(
        await sql('query', "SELECT name FROM sqlite_master WHERE name LIKE 'sqlite_stat%'")
      ).toEqual({ status: 200, body: [] })

      // The schema table passes the guard as data SQL; defensive mode refuses the write.
      const schemaWrite = await sql(
        route,
        "INSERT INTO 'sqlite_master' VALUES ('table', 'x', 'x', 0, 'CREATE TABLE x (a)')"
      )
      expect(schemaWrite).toEqual({
        status: 500,
        body: { error: 'table sqlite_master may not be modified' },
      })

      // A longer note naming the function is data, and so is an exact name bound
      // as a parameter, which is how the app sends user text.
      const noteKey = `sql-guard-note-${route}`
      expect(
        await sql(
          'execute',
          `INSERT INTO settings (key, value) VALUES ('${noteKey}', 'ran pragma_optimize today')`
        )
      ).toMatchObject({ status: 200, body: { rowsAffected: 1 } })
      const boundKey = `sql-guard-bound-${route}`
      const bound = await post('db/execute', {
        sql: 'INSERT INTO settings (key, value) VALUES ($1, $2)',
        params: [boundKey, 'pragma_optimize'],
      })
      expect(bound.status).toBe(200)
      expect(
        await sql(
          'query',
          `SELECT key, value FROM settings WHERE key IN ('${noteKey}', '${boundKey}') ORDER BY key`
        )
      ).toEqual({
        status: 200,
        body: [
          { key: boundKey, value: 'pragma_optimize' },
          { key: noteKey, value: 'ran pragma_optimize today' },
        ],
      })

      // The words are data inside a string literal, not a reference.
      const key = `sql-guard-literal-${route}`
      expect(
        await sql(
          'execute',
          `INSERT INTO settings (key, value) VALUES ('${key}', 'SELECT * FROM pragma_optimize; sqlite_stat1')`
        )
      ).toMatchObject({ status: 200, body: { rowsAffected: 1 } })
      expect(await sql('query', `SELECT value FROM settings WHERE key = '${key}'`)).toEqual({
        status: 200,
        body: [{ value: 'SELECT * FROM pragma_optimize; sqlite_stat1' }],
      })
    }
  )
})
