// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { request as requestHttp } from 'node:http'
import { createServer } from 'node:net'
import { EventEmitter, once } from 'node:events'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import Database from 'better-sqlite3'
import dayjs from 'dayjs'
import { createStorageContext } from './app-data-dir.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let SERVER_URL = 'http://127.0.0.1:1480'
const ORIGIN = 'http://localhost:1420'
const TOKEN = 'server-http-contract-token'

let tempHomeDir = ''
let tempDataHomeDir = ''
let sharedServer: ObservedServer | undefined

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const testServer = createServer()
    testServer.once('error', reject)
    testServer.listen(0, '127.0.0.1', () => {
      const address = testServer.address()

      if (!address || typeof address === 'string') {
        reject(new Error('Unable to determine ephemeral port'))
        return
      }

      const { port } = address
      testServer.close(() => {
        resolve(port)
      })
    })
  })
}

beforeAll(async () => {
  const port = await getFreePort()
  SERVER_URL = `http://127.0.0.1:${port}`
  sharedServer = await startObservedServer(port)
  tempHomeDir = sharedServer.root
  tempDataHomeDir = sharedServer.dataHome
}, 30_000)

afterAll(async () => {
  await sharedServer?.stop('SIGTERM')
})

interface ObservedServer {
  root: string
  dataHome: string
  url: string
  databasePath: string
  request: (id: string, path: string, body?: unknown, signal?: AbortSignal) => Promise<Response>
  observed: (event: string) => Promise<void>
  hasObserved: (event: string) => boolean
  responses: readonly string[]
  command: (command: string) => Promise<void>
  process: ChildProcessWithoutNullStreams
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  stop: (signal?: NodeJS.Signals) => Promise<void>
}

interface ObservedServerOptions {
  preload?: string
  clock?: 'controlled' | 'real'
}

// Observe HTTP dispatch and pause native backups, not the server's ownership internals.
// IPC barriers keep queued/cancelled/restore ordering deterministic without sleeps.
async function startObservedServer(
  port: number,
  { preload = '', clock = 'controlled' }: ObservedServerOptions = {}
): Promise<ObservedServer> {
  const root = mkdtempSync(join(tmpdir(), 'shikin-session-boundary-'))
  const dataHome = join(root, 'data')
  const preloadPath = join(root, 'observe.mjs')
  writeFileSync(
    preloadPath,
    `${preload}
import { createRequire } from 'node:module'
import { Server } from 'node:http'
import { mock } from 'node:test'
import { writeFileSync } from 'node:fs'
const require = createRequire(process.env.SHIKIN_TEST_REQUIRE_FROM)
const Database = require('better-sqlite3')
const emit = Server.prototype.emit
Server.prototype.emit = function (event, ...args) {
  if (event === 'listening') {
    process.send('listening')
    this.once('close', () => {
      // After sockets close, shutdown cannot be waiting on HTTP: only the
      // paused restore owner can prevent it from exiting before this turn.
      setImmediate(() => process.send('server-closed'))
    })
  }
  if (event === 'request') {
    const [req, res] = args
    const id = req.headers['x-test-request']
    if (id) {
      setImmediate(() => process.send('request:' + id))
      const writeHead = res.writeHead
      res.writeHead = function (...headers) {
        process.send('response:' + id)
        return writeHead.apply(this, headers)
      }
      req.once('end', () => setImmediate(() => process.send('handled:' + id)))
      res.once('close', () => setImmediate(() => process.send('closed:' + id)))
    }
  }
  return emit.call(this, event, ...args)
}

// Transaction leases are controlled in the child; HTTP and SQLite are real.
if ('${clock}' === 'controlled') mock.timers.enable({ apis: ['setTimeout'] })
let elapsed = 0

let pause = null
let resume = null
process.on('message', command => {
  if (command === 'release') {
    resume?.()
    resume = null
  } else if (command.startsWith('advance:')) {
    const target = Number(command.slice('advance:'.length))
    mock.timers.tick(target - elapsed)
    elapsed = target
    // The timer can release queued work whose response is written in microtasks.
    setImmediate(() => process.send('command:' + command))
    return
  } else {
    pause = command
  }
  process.send('command:' + command)
})
const transaction = Database.prototype.transaction
Database.prototype.transaction = function (work) {
  return transaction.call(this, function (...args) {
    if (pause === 'publish-marker-after-begin') {
      pause = null
      writeFileSync(process.env.SHIKIN_TEST_DATABASE_PATH + '.restore.lock', '')
    }
    return work.apply(this, args)
  })
}
const backup = Database.prototype.backup
Database.prototype.backup = async function (destination, ...args) {
  if (pause === 'rollback' && this.name.includes('.import-check-')) {
    await backup.call(this, destination, ...args)
    throw new Error('injected publication failure after SQLite backup')
  }
  if ((pause === 'export' && destination.includes('.export-')) ||
      (pause === 'rollback' && this.name.includes('.backup-')) ||
      (pause === 'restore' && destination === process.env.SHIKIN_TEST_DATABASE_PATH)) {
    const event = 'paused:' + pause
    pause = null
    const { promise, resolve } = Promise.withResolvers()
    resume = resolve
    process.send(event)
    await promise
  }
  return backup.call(this, destination, ...args)
}
`
  )
  const url = `http://127.0.0.1:${port}`
  const storageEnv = { ...process.env, HOME: root, XDG_DATA_HOME: dataHome }
  const databasePath = createStorageContext(storageEnv).databasePath
  const child = spawn('node', ['--import', preloadPath, resolve('scripts/data-server.mjs')], {
    env: {
      ...storageEnv,
      SHIKIN_DATA_SERVER_PORT: String(port),
      SHIKIN_DATA_SERVER_BRIDGE_TOKEN: TOKEN,
      SHIKIN_SERVER_TRANSACTION_TTL_MS: '300',
      SHIKIN_TEST_REQUIRE_FROM: resolve('package.json'),
      SHIKIN_TEST_DATABASE_PATH: databasePath,
    },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  }) as ChildProcessWithoutNullStreams
  const events = new Set<string>()
  const responses: string[] = []
  let output = ''
  child.stdout.on('data', (chunk) => {
    output += chunk.toString()
  })
  child.stderr.on('data', (chunk) => {
    output += chunk.toString()
  })
  const childExit = new AbortController()
  const notifications = new EventEmitter()
  child.on('message', (message) => {
    const event = String(message)
    events.add(event)
    if (event.startsWith('response:')) responses.push(event.slice('response:'.length))
    notifications.emit(event)
  })
  const observed = async (event: string) => {
    if (events.has(event)) return
    try {
      await once(notifications, event, { signal: childExit.signal })
    } catch (cause) {
      throw new Error(`data-server exited before ${event}:\n${output}`, { cause })
    }
  }
  const exited = once(child, 'exit')
    .then(([code, signal]) => ({
      code: code as number | null,
      signal: signal as NodeJS.Signals | null,
    }))
    .finally(() => childExit.abort())
  const stop = async (signal: NodeJS.Signals = 'SIGKILL') => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
      await exited
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
  try {
    await observed('listening')
    const ready = await fetch(`${url}/api/store`, {
      headers: { Origin: ORIGIN, 'X-Shikin-Bridge': TOKEN },
    })
    expect(ready.ok, output).toBe(true)
    await ready.arrayBuffer()
  } catch (error) {
    await stop()
    throw error
  }
  return {
    root,
    dataHome,
    url,
    databasePath,
    request: (id, path, body, signal) => {
      const response = fetch(`${url}/api/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Origin: ORIGIN,
          'X-Shikin-Bridge': TOKEN,
          'X-Test-Request': id,
          'Content-Type':
            body instanceof Uint8Array ? 'application/octet-stream' : 'application/json',
        },
        body:
          body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
      // If an earlier assertion fails, stopping the child can reject in-flight requests.
      void response.catch(() => {})
      return response
    },
    observed,
    hasObserved: (event: string) => events.has(event),
    responses,
    command: async (command: string) => {
      events.delete(`command:${command}`)
      child.send(command)
      await observed(`command:${command}`)
    },
    process: child,
    exited,
    stop,
  }
}

async function withObservedServer(
  run: (server: ObservedServer) => Promise<void>,
  options?: ObservedServerOptions
): Promise<void> {
  const server = await startObservedServer(await getFreePort(), options)
  try {
    await run(server)
  } finally {
    await server.stop()
  }
}

// The bridge refuses raw transaction control, so failing COMMIT/ROLLBACK paths
// are forced in the child: after `fail-next-close`, the next COMMIT or ROLLBACK
// first rolls its connection back, and SQLite then rejects the requested one.
const FAIL_NEXT_TRANSACTION_CLOSE_PRELOAD = `process.on('message', command => {
  if (command !== 'fail-next-close') return
  const exec = Database.prototype.exec
  Database.prototype.exec = function (sql) {
    if (sql !== 'COMMIT' && sql !== 'ROLLBACK') return exec.call(this, sql)
    Database.prototype.exec = exec
    exec.call(this, 'ROLLBACK')
    return exec.call(this, sql)
  }
})
`

describe('data-server authenticated contract', () => {
  it('rolls back a RETURNING write if restore starts after BEGIN IMMEDIATE', async () => {
    await withObservedServer(async (server) => {
      await server.command('publish-marker-after-begin')
      const write = await server.request('returning-write', 'db/query', {
        sql: "INSERT INTO accounts (id, name, type) VALUES ('late', 'Late', 'checking') RETURNING id",
      })
      expect(write.status).toBe(409)
      expect((await write.json()).error).toContain('A database restore is in progress')
      rmSync(`${server.databasePath}.restore.lock`)
      const result = await server.request('query-after-fence', 'db/query', {
        sql: "SELECT id FROM accounts WHERE id = 'late'",
      })
      expect(result.status).toBe(200)
      expect(await result.json()).toEqual([])
    })
  })

  it('refuses to overwrite settings whose previous contents cannot be read', async () => {
    const path = join(tempDataHomeDir, 'com.asf.shikin', 'settings.json')
    const damaged = '{"theme":"owner-theme","other":'
    writeFileSync(path, damaged)
    try {
      const res = await fetch(`${SERVER_URL}/api/store/theme`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          'X-Shikin-Bridge': TOKEN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ value: 'another-theme' }),
      })
      expect(res.status).toBe(500)
      expect(readFileSync(path, 'utf8')).toBe(damaged)
    } finally {
      rmSync(path, { force: true })
    }
  })

  it('supports store and DB operations with valid bridge auth', async () => {
    const defaultHeaders = {
      Origin: ORIGIN,
      'X-Shikin-Bridge': TOKEN,
      'Content-Type': 'application/json',
    }

    expect(statSync(join(tempDataHomeDir, 'com.asf.shikin')).mode & 0o777).toBe(0o700)

    // Store set/get
    const setStoreRes = await fetch(`${SERVER_URL}/api/store/contract-key`, {
      method: 'PUT',
      headers: defaultHeaders,
      body: JSON.stringify({ value: 'contract-value' }),
    })

    expect(setStoreRes.status).toBe(200)

    const getStoreRes = await fetch(`${SERVER_URL}/api/store/contract-key`, {
      headers: defaultHeaders,
    })
    const getStoreJson = await getStoreRes.json()

    expect(getStoreRes.status).toBe(200)
    expect(getStoreJson).toEqual({ value: 'contract-value' })

    // DB execute/query using positional SQL params
    const executeRes = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: ['contract-account', 'Contract Account', 'checking', 7777],
      }),
    })
    const executeJson = await executeRes.json()

    expect(executeRes.status).toBe(200)
    expect(executeJson).toEqual(
      expect.objectContaining({
        rowsAffected: 1,
        lastInsertId: expect.any(Number),
      })
    )

    const queryRes = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'SELECT name, type, balance FROM accounts WHERE id = $1',
        params: ['contract-account'],
      }),
    })
    const queryJson = await queryRes.json()

    expect(queryRes.status).toBe(200)
    expect(queryJson).toEqual([
      {
        name: 'Contract Account',
        type: 'checking',
        balance: 7777,
      },
    ])
  })

  it('exports a SQLite snapshot with download headers', async () => {
    const response = await fetch(`${SERVER_URL}/api/db/export`, {
      headers: {
        Origin: ORIGIN,
        'X-Shikin-Bridge': TOKEN,
      },
    })

    const snapshot = new Uint8Array(await response.arrayBuffer())

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect(response.headers.get('content-disposition')).toContain('shikin.db')
    expect(Buffer.from(snapshot.subarray(0, 16)).toString('ascii')).toBe('SQLite format 3\u0000')
  })

  it('keeps browser-style transaction operations isolated until commit', async () => {
    await withObservedServer(async (server) => {
      const beginResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
      const beginJson = await beginResponse.json()
      expect(beginResponse.status).toBe(200)
      expect(beginJson.transactionId).toEqual(expect.any(String))

      const transactionId = beginJson.transactionId as string
      const accountId = 'server-transaction-account'
      const account = { id: accountId, name: 'Transaction Scoped Account', balance: 4321 }

      const insertResponse = await server.request('insert', 'db/execute', {
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: [accountId, account.name, 'checking', account.balance],
        transactionId,
      })
      expect(insertResponse.status).toBe(200)
      expect(await insertResponse.json()).toEqual(expect.objectContaining({ rowsAffected: 1 }))

      const selectAccount = {
        sql: 'SELECT id, name, balance FROM accounts WHERE id = $1',
        params: [accountId],
      }
      const insideQuery = await server.request('inside', 'db/query', {
        ...selectAccount,
        transactionId,
      })
      expect(insideQuery.status).toBe(200)
      expect(await insideQuery.json()).toEqual([account])

      const queued = server.request('queued', 'db/query', {
        sql: 'SELECT id FROM accounts WHERE id = $1',
        params: [accountId],
      })
      await server.observed('handled:queued')
      expect(server.hasObserved('response:queued')).toBe(false)

      const commitResponse = await server.request('commit', 'db/transaction', {
        action: 'commit',
        transactionId,
      })
      expect(commitResponse.status).toBe(200)
      expect(await commitResponse.json()).toEqual({ ok: true, status: 'committed' })

      const outsideQueryBeforeCommitResponse = await queued
      expect(outsideQueryBeforeCommitResponse.status).toBe(200)
      expect(await outsideQueryBeforeCommitResponse.json()).toEqual([{ id: accountId }])

      const outsideQueryAfterCommitResponse = await server.request(
        'after-commit',
        'db/query',
        selectAccount
      )
      expect(outsideQueryAfterCommitResponse.status).toBe(200)
      expect(await outsideQueryAfterCommitResponse.json()).toEqual([account])
    })
  })

  it('advances a recorded recurring bill over HTTP without inserting or debiting again', async () => {
    await withObservedServer(async ({ request }) => {
      for (const [id, sql] of [
        [
          'account',
          "INSERT INTO accounts (id,name,type,currency,balance) VALUES ('a','A','checking','USD',900)",
        ],
        [
          'rule',
          "INSERT INTO recurring_rules (id,description,amount,currency,type,frequency,next_date,end_date,account_id,anchor_kind,anchor_day) VALUES ('r','Rent',100,'USD','expense','monthly','2026-11-08','2026-11-08','a','fixed_day',8)",
        ],
        [
          'manual',
          "INSERT INTO transactions (id,account_id,type,amount,currency,description,date,status,recurring_rule_id) VALUES ('manual','a','expense',100,'USD','Rent','2026-11-08','cleared','r')",
        ],
      ]) {
        expect((await request(id, 'db/execute', { sql })).status).toBe(200)
      }
      const response = await request('materialize', 'recurring/materialize', {})
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ success: true, created: 0 })
      const state = await request('state', 'db/query', {
        sql: 'SELECT a.balance, r.next_date, r.active, t.id, t.status FROM recurring_rules r JOIN accounts a ON a.id = r.account_id JOIN transactions t ON t.recurring_rule_id = r.id',
      })
      expect(await state.json()).toEqual([
        { balance: 900, next_date: '2026-12-08', active: 0, id: 'manual', status: 'cleared' },
      ])
    })
  })

  it('rolls back both due rules and their revisions when the second occurrence fails over HTTP', async () => {
    await withObservedServer(async ({ request, databasePath }) => {
      for (const [id, sql] of [
        [
          'accounts',
          "INSERT INTO accounts (id, name, type, currency, balance) VALUES ('a', 'A', 'checking', 'USD', 1000)",
        ],
        [
          'rules',
          "INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, active, anchor_kind, anchor_day, end_date) VALUES ('r1', 'R1', 100, 'USD', 'expense', 'monthly', '2026-11-08', 'a', 1, 'fixed_day', 8, '2026-11-08'), ('r2', 'R2', 100, 'USD', 'expense', 'monthly', '2026-11-08', 'a', 1, 'fixed_day', 8, '2026-11-08')",
        ],
      ]) {
        expect((await request(id, 'db/execute', { sql })).status).toBe(200)
      }
      // The bridge refuses DDL, so the fault is installed in the child's
      // throwaway database file directly.
      const faultDb = new Database(databasePath, { fileMustExist: true })
      try {
        faultDb.exec(
          "CREATE TRIGGER fail_second BEFORE INSERT ON transactions WHEN NEW.recurring_rule_id = 'r2' BEGIN SELECT RAISE(ABORT, 'second occurrence failed'); END"
        )
      } finally {
        faultDb.close()
      }
      const before = await (
        await request('before', 'db/query', { sql: 'SELECT * FROM app_data_state' })
      ).json()
      const response = await request('materialize', 'recurring/materialize', {})
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: 'second occurrence failed' })
      expect(
        await (
          await request('state', 'db/query', {
            sql: 'SELECT a.balance, r.id, r.next_date, r.active, (SELECT COUNT(*) FROM transactions) AS count FROM accounts a JOIN recurring_rules r ON r.account_id = a.id ORDER BY r.id',
          })
        ).json()
      ).toEqual([
        { balance: 1000, id: 'r1', next_date: '2026-11-08', active: 1, count: 0 },
        { balance: 1000, id: 'r2', next_date: '2026-11-08', active: 1, count: 0 },
      ])
      expect(
        await (await request('after', 'db/query', { sql: 'SELECT * FROM app_data_state' })).json()
      ).toEqual(before)
    })
  })

  it('rolls back the full recurring batch over HTTP when a later credit would overflow', async () => {
    await withObservedServer(async ({ request }) => {
      for (const [id, sql] of [
        [
          'account',
          "INSERT INTO accounts (id,name,type,currency,balance) VALUES ('a','A','checking','USD',9007199254740990)",
        ],
        [
          'rule',
          "INSERT INTO recurring_rules (id,description,amount,currency,type,frequency,next_date,end_date,account_id) VALUES ('r','Credit',1,'USD','income','daily','2026-11-07','2026-11-08','a')",
        ],
      ]) {
        expect((await request(id, 'db/execute', { sql })).status).toBe(200)
      }
      const response = await request('materialize', 'recurring/materialize', {})
      expect(response.status).toBe(500)
      expect(await response.json()).toMatchObject({
        error: expect.stringMatching(/safe.*centavo/i),
      })
      const state = await request('state', 'db/query', {
        sql: 'SELECT a.balance,r.next_date,r.active,(SELECT COUNT(*) FROM transactions) AS count FROM accounts a JOIN recurring_rules r ON r.account_id=a.id',
      })
      expect(await state.json()).toEqual([
        { balance: Number.MAX_SAFE_INTEGER - 1, next_date: '2026-11-07', active: 1, count: 0 },
      ])
    })
  })

  it.each([-1, 0.5, 9007199254740992])(
    'rejects unsafe recurring money %s before any HTTP batch claim',
    async (amount) => {
      await withObservedServer(async ({ request }) => {
        expect(
          (
            await request('account', 'db/execute', {
              sql: "INSERT INTO accounts (id,name,type,currency,balance) VALUES ('a','A','checking','USD',1000)",
            })
          ).status
        ).toBe(200)
        expect(
          (
            await request('rules', 'db/execute', {
              sql: "INSERT INTO recurring_rules (id,description,amount,currency,type,frequency,next_date,end_date,account_id,active) VALUES ('r1','R1',100,'USD','expense','daily','2026-11-01','2026-11-01','a',1), ('r2','R2',$1,'USD','expense','daily','2026-11-01','2026-11-01','a',1)",
              params: [amount],
            })
          ).status
        ).toBe(200)
        const before = await (
          await request('before', 'db/query', { sql: 'SELECT * FROM app_data_state' })
        ).json()
        const response = await request('materialize', 'recurring/materialize', {})
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
          success: false,
          reason: 'invalid_ledger_evidence',
          message:
            'Recurring rule "R2" has invalid ledger evidence: amountCentavos must be a non-negative safe integer. Correct the rule and account evidence before materializing it.',
        })
        expect(
          await (await request('after', 'db/query', { sql: 'SELECT * FROM app_data_state' })).json()
        ).toEqual(before)
        expect(
          await (
            await request('state', 'db/query', {
              sql: 'SELECT a.balance,r.id,r.next_date,r.active,(SELECT COUNT(*) FROM transactions) AS count FROM accounts a JOIN recurring_rules r ON r.account_id=a.id ORDER BY r.id',
            })
          ).json()
        ).toEqual([
          { balance: 1000, id: 'r1', next_date: '2026-11-01', active: 1, count: 0 },
          { balance: 1000, id: 'r2', next_date: '2026-11-01', active: 1, count: 0 },
        ])
      })
    }
  )

  it.each(['archive-two', 'fractional-anchor'])(
    'pins legacy recurring %s handling at the HTTP boundary',
    async (scenario) => {
      await withObservedServer(async ({ request }) => {
        expect(
          (
            await request('account', 'db/execute', {
              sql: "INSERT INTO accounts (id, name, type, currency, balance, is_archived) VALUES ('a', 'A', 'checking', 'USD', 1000, $1)",
              params: [scenario === 'archive-two' ? 2 : 0],
            })
          ).status
        ).toBe(200)
        expect(
          (
            await request('rule', 'db/execute', {
              sql: "INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, active, anchor_kind, anchor_day, end_date) VALUES ('r', 'R', 100, 'USD', 'expense', 'monthly', '2026-11-08', 'a', 1, 'fixed_day', $1, '2026-11-08')",
              params: [scenario === 'fractional-anchor' ? 8.5 : 8],
            })
          ).status
        ).toBe(200)
        const response = await request('materialize', 'recurring/materialize', {})
        expect(response.status).toBe(scenario === 'archive-two' ? 200 : 500)
        expect(await response.json()).toEqual(
          scenario === 'archive-two'
            ? {
                success: false,
                reason: 'account_archived',
                message:
                  'Recurring rule "R" points at archived account a. Unarchive the account or pause the rule before materializing it.',
              }
            : { error: 'day-of-month recurrence anchor must be an integer from 1 through 31' }
        )
        const state = await request('state', 'db/query', {
          sql: 'SELECT a.balance, r.next_date, r.active, (SELECT COUNT(*) FROM transactions) AS count FROM accounts a JOIN recurring_rules r ON r.account_id = a.id',
        })
        expect(await state.json()).toEqual([
          { balance: 1000, next_date: '2026-11-08', active: 1, count: 0 },
        ])
      })
    }
  )

  it('materializes recurring rules atomically through the dedicated server endpoint', async () => {
    const defaultHeaders = {
      Origin: ORIGIN,
      'X-Shikin-Bridge': TOKEN,
      'Content-Type': 'application/json',
    }

    const accountId = 'recurring-contract-account'
    const ruleId = 'recurring-contract-rule'
    const dueDate = dayjs().format('YYYY-MM-DD')
    const nextDueDate = dayjs().add(1, 'month').format('YYYY-MM-DD')

    const insertAccountResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'INSERT INTO accounts (id, name, type, currency, balance) VALUES ($1, $2, $3, $4, $5)',
        params: [accountId, 'Recurring Contract Account', 'checking', 'USD', 10000],
      }),
    })

    expect(insertAccountResponse.status).toBe(200)

    const insertRuleResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        // Anchored like a rule saved today, so the 29th-31st need no legacy fallback.
        sql: `INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, end_date, account_id, to_account_id, category_id, subcategory_id, tags, notes, active, anchor_kind, anchor_day)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        params: [
          ruleId,
          'Contract recurring coffee',
          250,
          'USD',
          'expense',
          'monthly',
          dueDate,
          null,
          accountId,
          null,
          null,
          null,
          '[]',
          null,
          1,
          'fixed_day',
          dayjs().date(),
        ],
      }),
    })

    expect(insertRuleResponse.status).toBe(200)

    const materializeResponse = await fetch(`${SERVER_URL}/api/recurring/materialize`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({}),
    })
    const materializeJson = await materializeResponse.json()

    expect(materializeResponse.status).toBe(200)
    expect(materializeJson).toMatchObject({
      success: true,
      created: 1,
      message: 'Created 1 transaction(s) from recurring rules.',
    })

    const queryRuleStateResponse = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: `SELECT a.balance, r.next_date
              FROM accounts a
              JOIN recurring_rules r ON r.account_id = a.id
              WHERE a.id = $1 AND r.id = $2`,
        params: [accountId, ruleId],
      }),
    })
    const queryRuleStateJson = await queryRuleStateResponse.json()

    const queryTransactionStateResponse = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: `SELECT COUNT(*) AS recurring_count
              FROM transactions
              WHERE account_id = $1 AND description = $2 AND is_recurring = 1`,
        params: [accountId, 'Contract recurring coffee'],
      }),
    })
    const queryTransactionStateJson = await queryTransactionStateResponse.json()

    expect(queryRuleStateResponse.status).toBe(200)
    expect(queryRuleStateJson).toEqual([
      {
        balance: 9750,
        next_date: nextDueDate,
      },
    ])
    expect(queryTransactionStateResponse.status).toBe(200)
    expect(queryTransactionStateJson).toEqual([{ recurring_count: 1 }])
  })

  it('rolls back abandoned server-side transactions after the lease expires', async () => {
    await withObservedServer(async (server) => {
      const beginResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
      const { transactionId } = await beginResponse.json()
      const accountId = 'expired-transaction-account'

      const insert = await server.request('insert', 'db/execute', {
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: [accountId, 'Expired Transaction Account', 'checking', 999],
        transactionId,
      })
      expect(insert.status).toBe(200)
      expect(await insert.json()).toMatchObject({ rowsAffected: 1 })

      await server.command('advance:300')

      const query = { sql: 'SELECT id FROM accounts WHERE id = $1', params: [accountId] }
      const expiredQuery = await server.request('expired', 'db/query', { ...query, transactionId })
      expect(expiredQuery.status).toBe(409)
      expect((await expiredQuery.json()).error).toContain('expired rolled back')

      const outsideQuery = await server.request('outside', 'db/query', query)
      expect(outsideQuery.status).toBe(200)
      expect(await outsideQuery.json()).toEqual([])
    })
  })

  it('rejects invalid transactionId values and reports closed/unknown transaction states', async () => {
    const defaultHeaders = {
      Origin: ORIGIN,
      'X-Shikin-Bridge': TOKEN,
      'Content-Type': 'application/json',
    }

    const beginResponse = await fetch(`${SERVER_URL}/api/db/transaction`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({ action: 'begin' }),
    })
    const beginJson = await beginResponse.json()
    const transactionId = beginJson.transactionId as string

    const blankIdResponse = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [], transactionId: '   ' }),
    })
    const blankIdJson = await blankIdResponse.json()

    expect(blankIdResponse.status).toBe(400)
    expect(blankIdJson.error).toBe('Invalid transactionId')

    const missingIdResponse = await fetch(`${SERVER_URL}/api/db/transaction`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({ action: 'commit' }),
    })
    const missingIdJson = await missingIdResponse.json()

    expect(missingIdResponse.status).toBe(400)
    expect(missingIdJson.error).toBe('Missing transactionId')

    const commitResponse = await fetch(`${SERVER_URL}/api/db/transaction`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({ action: 'commit', transactionId }),
    })
    const commitJson = await commitResponse.json()

    expect(commitResponse.status).toBe(200)
    expect(commitJson).toEqual({ ok: true, status: 'committed' })

    const closedQueryResponse = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [], transactionId }),
    })
    const closedQueryJson = await closedQueryResponse.json()

    expect(closedQueryResponse.status).toBe(409)
    expect(closedQueryJson.error).toContain('already committed')

    const unknownTxResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({ sql: 'SELECT 1', params: [], transactionId: 'tx-does-not-exist' }),
    })
    const unknownTxJson = await unknownTxResponse.json()

    expect(unknownTxResponse.status).toBe(404)
    expect(unknownTxJson.error).toContain('Unknown transaction: tx-does-not-exist')
  })

  it('queues overlapping transaction begins without delaying the owner rollback', async () => {
    await withObservedServer(async (server) => {
      const firstResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
      const first = await firstResponse.json()

      const queued = server.request('queued', 'db/transaction', { action: 'begin' })
      await server.observed('handled:queued')
      expect(server.hasObserved('response:queued')).toBe(false)

      const rollbackResponse = await server.request('rollback', 'db/transaction', {
        action: 'rollback',
        transactionId: first.transactionId,
      })
      expect(rollbackResponse.status).toBe(200)

      const secondResponse = await queued
      const second = await secondResponse.json()
      expect(secondResponse.status).toBe(200)
      await server.observed('response:queued')
      expect(server.responses.slice(-2)).toEqual(['rollback', 'queued'])

      const secondQueryResponse = await server.request('second-query', 'db/query', {
        sql: 'SELECT 1 AS usable',
        params: [],
        transactionId: second.transactionId,
      })
      expect(await secondQueryResponse.json()).toEqual([{ usable: 1 }])

      const secondRollbackResponse = await server.request('second-rollback', 'db/transaction', {
        action: 'rollback',
        transactionId: second.transactionId,
      })
      expect(secondRollbackResponse.status).toBe(200)
    })
  })

  it('drops a disconnected queued write instead of executing it after the owner releases', async () => {
    await withObservedServer(async (server) => {
      const accountId = 'cancelled-queued-write-account'
      const beginResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
      const transaction = await beginResponse.json()

      const controller = new AbortController()
      const queuedWrite = server.request(
        'queued',
        'db/execute',
        {
          sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
          params: [accountId, 'Cancelled queued write', 'checking', 1],
        },
        controller.signal
      )
      await server.observed('handled:queued')
      controller.abort()
      await expect(queuedWrite).rejects.toThrow()
      await server.observed('closed:queued')

      await server.request('rollback', 'db/transaction', {
        action: 'rollback',
        transactionId: transaction.transactionId,
      })

      const queryResponse = await server.request('query', 'db/query', {
        sql: 'SELECT id FROM accounts WHERE id = $1',
        params: [accountId],
      })
      expect(await queryResponse.json()).toEqual([])

      const nextBeginResponse = await server.request('next-begin', 'db/transaction', {
        action: 'begin',
      })
      const nextTransaction = await nextBeginResponse.json()
      expect(nextBeginResponse.status).toBe(200)
      await server.request('next-rollback', 'db/transaction', {
        action: 'rollback',
        transactionId: nextTransaction.transactionId,
      })
    })
  })

  it('releases a queued transaction when the owner lease expires', async () => {
    await withObservedServer(async (server) => {
      const firstResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
      const first = await firstResponse.json()

      const queued = server.request('queued', 'db/transaction', { action: 'begin' })
      await server.observed('handled:queued')
      expect(server.hasObserved('response:queued')).toBe(false)
      await server.command('advance:300')
      expect(
        server.hasObserved('response:queued'),
        'lease expiry did not release the queued begin'
      ).toBe(true)

      const expiredResponse = await server.request('expired', 'db/transaction', {
        action: 'rollback',
        transactionId: first.transactionId,
      })
      expect(await expiredResponse.json()).toEqual({ ok: true, status: 'expired_rolled_back' })
      const secondResponse = await queued
      const second = await secondResponse.json()
      expect(secondResponse.status).toBe(200)

      const secondRollbackResponse = await server.request('second-rollback', 'db/transaction', {
        action: 'rollback',
        transactionId: second.transactionId,
      })
      expect(secondRollbackResponse.status).toBe(200)
    })
  })

  it('releases waiting SQL when the real lease timer fires', async () => {
    await withObservedServer(
      async (server) => {
        const begin = await server.request('begin', 'db/transaction', { action: 'begin' })
        expect(begin.status).toBe(200)
        expect(await begin.json()).toEqual({ transactionId: expect.any(String) })

        // No request closes or renews the owner. The real timer must release it.
        const queued = server.request(
          'queued',
          'db/query',
          { sql: 'SELECT 1 AS available' },
          AbortSignal.timeout(4_000)
        )
        await expect(
          queued.then(async (response) => ({
            status: response.status,
            rows: await response.json(),
          })),
          'the native lease timer did not release the waiting query'
        ).resolves.toEqual({ status: 200, rows: [{ available: 1 }] })
      },
      { clock: 'real' }
    )
  })

  it('queues autocommit SQL without blocking the active transaction commit', async () => {
    await withObservedServer(async (server) => {
      const accountId = 'queued-autocommit-account'
      const beginResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
      const transaction = await beginResponse.json()

      const write = server.request('queued', 'db/execute', {
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: [accountId, 'Queued autocommit', 'checking', 5],
      })
      await server.observed('handled:queued')
      expect(server.hasObserved('response:queued')).toBe(false)

      const commitResponse = await server.request('commit', 'db/transaction', {
        action: 'commit',
        transactionId: transaction.transactionId,
      })
      expect(commitResponse.status).toBe(200)

      const writeResponse = await write
      expect(writeResponse.status).toBe(200)
      await server.observed('response:queued')
      expect(server.responses.slice(-2)).toEqual(['commit', 'queued'])

      const queryResponse = await server.request('query', 'db/query', {
        sql: 'SELECT id FROM accounts WHERE id = $1',
        params: [accountId],
      })
      expect(await queryResponse.json()).toEqual([{ id: accountId }])
    })
  })

  it('releases ownership and reports a truthful status when COMMIT fails', async () => {
    await withObservedServer(
      async (server) => {
        const beginResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
        const transaction = await beginResponse.json()

        await server.command('fail-next-close')

        const failedCommitResponse = await server.request('commit', 'db/transaction', {
          action: 'commit',
          transactionId: transaction.transactionId,
        })
        expect(failedCommitResponse.status).toBe(500)

        const repeatedCommitResponse = await server.request('repeat', 'db/transaction', {
          action: 'commit',
          transactionId: transaction.transactionId,
        })
        expect(await repeatedCommitResponse.json()).toEqual({ ok: true, status: 'commit_failed' })

        const queryResponse = await server.request('query', 'db/query', {
          sql: 'SELECT 1 AS ok',
          params: [],
        })
        expect(await queryResponse.json()).toEqual([{ ok: 1 }])
      },
      { preload: FAIL_NEXT_TRANSACTION_CLOSE_PRELOAD }
    )
  })

  it('treats recurring rule and account currencies with casing or whitespace drift as equivalent', async () => {
    const defaultHeaders = {
      Origin: ORIGIN,
      'X-Shikin-Bridge': TOKEN,
      'Content-Type': 'application/json',
    }

    const accountId = 'recurring-normalized-account'
    const ruleId = 'recurring-normalized-rule'
    const dueDate = dayjs().format('YYYY-MM-DD')

    const insertAccountResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'INSERT INTO accounts (id, name, type, currency, balance) VALUES ($1, $2, $3, $4, $5)',
        params: [accountId, 'Recurring Normalized Account', 'checking', 'USD', 10000],
      }),
    })

    expect(insertAccountResponse.status).toBe(200)

    const insertRuleResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        // Anchored like a rule saved today, so the 29th-31st need no legacy fallback.
        sql: `INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, end_date, account_id, to_account_id, category_id, subcategory_id, tags, notes, active, anchor_kind, anchor_day)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        params: [
          ruleId,
          'Normalized recurring coffee',
          250,
          ' usd ',
          'expense',
          'monthly',
          dueDate,
          null,
          accountId,
          null,
          null,
          null,
          '[]',
          null,
          1,
          'fixed_day',
          dayjs().date(),
        ],
      }),
    })

    expect(insertRuleResponse.status).toBe(200)

    const materializeResponse = await fetch(`${SERVER_URL}/api/recurring/materialize`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({}),
    })
    const materializeJson = await materializeResponse.json()

    expect(materializeResponse.status).toBe(200)
    expect(materializeJson).toMatchObject({
      success: true,
      created: 1,
      message: 'Created 1 transaction(s) from recurring rules.',
    })

    const transactionCurrencyResponse = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'SELECT currency FROM transactions WHERE account_id = $1 AND description = $2',
        params: [accountId, 'Normalized recurring coffee'],
      }),
    })
    const transactionCurrencyJson = await transactionCurrencyResponse.json()

    expect(transactionCurrencyResponse.status).toBe(200)
    expect(transactionCurrencyJson).toEqual([{ currency: 'USD' }])
  })

  it('can import an exported snapshot and continue serving queries without restart', async () => {
    const defaultHeaders = {
      Origin: ORIGIN,
      'X-Shikin-Bridge': TOKEN,
      'Content-Type': 'application/json',
    }

    const seedAccountId = 'import-seed-account'
    const transientAccountId = 'import-transient-account'

    const insertSeedResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: [seedAccountId, 'Imported Snapshot Seed', 'checking', 1000],
      }),
    })

    expect(insertSeedResponse.status).toBe(200)

    const exportedSnapshotResponse = await fetch(`${SERVER_URL}/api/db/export`, {
      headers: {
        Origin: ORIGIN,
        'X-Shikin-Bridge': TOKEN,
      },
    })
    const exportedSnapshot = new Uint8Array(await exportedSnapshotResponse.arrayBuffer())

    expect(exportedSnapshotResponse.status).toBe(200)

    const insertTransientResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: [transientAccountId, 'Transient Account', 'checking', 2000],
      }),
    })

    expect(insertTransientResponse.status).toBe(200)

    const importResponse = await fetch(`${SERVER_URL}/api/db/import`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'X-Shikin-Bridge': TOKEN,
        'Content-Type': 'application/octet-stream',
      },
      body: exportedSnapshot,
    })
    const importJson = await importResponse.json()

    expect(importResponse.status).toBe(200)
    expect(importJson).toEqual({ ok: true, message: 'Database imported successfully.' })

    const queryResponse = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'SELECT id, name, balance FROM accounts WHERE id IN ($1, $2) ORDER BY id',
        params: [seedAccountId, transientAccountId],
      }),
    })
    const queryJson = await queryResponse.json()

    expect(queryResponse.status).toBe(200)
    expect(queryJson).toEqual([
      {
        id: seedAccountId,
        name: 'Imported Snapshot Seed',
        balance: 1000,
      },
    ])
  })

  it('rechecks transaction ownership after snapshot upload before restoring', async () => {
    await withObservedServer(async (server) => {
      const preservedAccountId = 'restore-upload-race-preserved-account'
      const snapshotResponse = await server.request('export', 'db/export')
      const snapshot = new Uint8Array(await snapshotResponse.arrayBuffer())
      expect(snapshotResponse.status).toBe(200)

      const insertResponse = await server.request('insert', 'db/execute', {
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: [preservedAccountId, 'Restore race preserved', 'checking', 10],
      })
      expect(insertResponse.status).toBe(200)

      let uploadController: ReadableStreamDefaultController<Uint8Array> | null = null
      const upload = new ReadableStream<Uint8Array>({
        start(controller) {
          uploadController = controller
          controller.enqueue(snapshot.subarray(0, 16))
        },
      })
      const importPromise = fetch(`${server.url}/api/db/import`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          'X-Shikin-Bridge': TOKEN,
          'X-Test-Request': 'upload',
          'Content-Type': 'application/octet-stream',
        },
        body: upload,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' })
      void importPromise.catch(() => {})

      await server.observed('request:upload')
      const beginResponse = await server.request('begin', 'db/transaction', { action: 'begin' })
      const transaction = await beginResponse.json()
      expect(beginResponse.status).toBe(200)

      const blockedExportResponse = await server.request('blocked-export', 'db/export')
      expect(blockedExportResponse.status).toBe(409)

      uploadController!.enqueue(snapshot.subarray(16))
      uploadController!.close()
      const importResponse = await importPromise
      expect(importResponse.status).toBe(409)

      await server.request('rollback', 'db/transaction', {
        action: 'rollback',
        transactionId: transaction.transactionId,
      })

      const queryResponse = await server.request('query', 'db/query', {
        sql: 'SELECT id FROM accounts WHERE id = $1',
        params: [preservedAccountId],
      })
      expect(await queryResponse.json()).toEqual([{ id: preservedAccountId }])
    })
  })

  it('rejects oversized JSON request bodies with a 413 response', async () => {
    const response = await fetch(`${SERVER_URL}/api/store/oversized`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'X-Shikin-Bridge': TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ value: 'x'.repeat(1_050_000) }),
    })

    const payload = await response.json()

    expect(response.status).toBe(413)
    expect(payload).toEqual({
      error: 'JSON request body exceeds the 1000000-byte limit.',
    })
  })

  it('waits for a disconnected database restore owner before exiting on SIGTERM', async () => {
    const defaultHeaders = {
      Origin: ORIGIN,
      'X-Shikin-Bridge': TOKEN,
      'Content-Type': 'application/json',
    }
    const restoredAccountId = 'shutdown-restore-account'
    const seedResponse = await fetch(`${SERVER_URL}/api/db/execute`, {
      method: 'POST',
      headers: defaultHeaders,
      body: JSON.stringify({
        sql: 'INSERT INTO accounts (id, name, type, balance) VALUES ($1, $2, $3, $4)',
        params: [restoredAccountId, 'Shutdown restore account', 'checking', 4321],
      }),
    })
    expect(seedResponse.status).toBe(200)

    const snapshotResponse = await fetch(`${SERVER_URL}/api/db/export`, {
      headers: {
        Origin: ORIGIN,
        'X-Shikin-Bridge': TOKEN,
      },
    })
    const snapshot = new Uint8Array(await snapshotResponse.arrayBuffer())
    expect(snapshotResponse.status).toBe(200)

    await withObservedServer(async (server) => {
      await server.command('restore')
      const importRequest = requestHttp(`${server.url}/api/db/import`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          'X-Shikin-Bridge': TOKEN,
          'X-Test-Request': 'restore',
          'Content-Type': 'application/octet-stream',
          'Content-Length': snapshot.byteLength,
        },
      })
      importRequest.on('response', (response) => response.resume())
      importRequest.on('error', () => {})
      importRequest.end(snapshot)
      await server.observed('paused:restore')
      // The pause occurs after rollback capture, before SQLite opens the
      // destination for publication. A separate ordinary CLI writer must fail.
      const competingWriter = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
          import { execute } from './cli/src/database.ts'
          try {
            execute("INSERT INTO accounts(id,name,type) VALUES ('late-writer','Late','checking')")
          } catch (error) {
            console.error(error.message)
            process.exitCode = 1
          }
        `,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: server.root,
            XDG_DATA_HOME: server.dataHome,
            SHIKIN_RESPECT_XDG_DATA_HOME: '1',
          },
        }
      )
      expect(competingWriter.status).toBe(1)
      expect(competingWriter.stderr).toMatch(/restore is in progress|requires recovery/i)

      importRequest.destroy()
      await server.observed('closed:restore')

      server.process.kill('SIGTERM')
      await server.observed('server-closed')
      expect(server.process.exitCode).toBeNull()

      await server.command('release')
      expect(await server.exited).toEqual({ code: 0, signal: null })

      const restoredDb = new Database(server.databasePath, { readonly: true, fileMustExist: true })
      try {
        expect(restoredDb.pragma('integrity_check', { simple: true })).toBe('ok')
        expect(
          restoredDb.prepare('SELECT name FROM _migrations ORDER BY id DESC LIMIT 1').get()
        ).toEqual({ name: '025_budget_history' })
        expect(
          restoredDb.prepare('SELECT id, balance FROM accounts WHERE id = ?').get(restoredAccountId)
        ).toEqual({
          id: restoredAccountId,
          balance: 4321,
        })
      } finally {
        restoredDb.close()
      }
    })
  }, 30_000)
})

describe('database session ownership boundaries', () => {
  it('serves multiple queued operations in FIFO order', async () => {
    await withObservedServer(async (server) => {
      await server.command('export')
      const owner = server.request('owner', 'db/export')
      await server.observed('paused:export')
      const insert = server.request('insert', 'db/execute', {
        sql: "INSERT INTO accounts (id, name, type, balance) VALUES ('fifo', 'FIFO', 'checking', 1)",
      })
      await server.observed('handled:insert')
      const update = server.request('update', 'db/execute', {
        sql: "UPDATE accounts SET balance = balance + 1 WHERE id = 'fifo'",
      })
      await server.observed('handled:update')
      const query = server.request('query', 'db/query', {
        sql: "SELECT balance FROM accounts WHERE id = 'fifo'",
      })
      await server.observed('handled:query')
      await server.command('release')
      expect((await owner).status).toBe(200)
      expect((await insert).status).toBe(200)
      expect((await update).status).toBe(200)
      expect(await (await query).json()).toEqual([{ balance: 2 }])
    })
  })

  it('displaces queued work for pending maintenance and cancels a disconnected restore', async () => {
    await withObservedServer(async (server) => {
      const snapshot = new Uint8Array(
        await (await server.request('snapshot', 'db/export')).arrayBuffer()
      )
      await server.command('export')
      const owner = server.request('owner', 'db/export')
      await server.observed('paused:export')
      const displaced = server.request('displaced', 'db/execute', {
        sql: "INSERT INTO accounts (id, name, type) VALUES ('displaced', 'Displaced', 'checking')",
      })
      await server.observed('handled:displaced')
      const controller = new AbortController()
      const restore = server.request('restore', 'db/import', snapshot, controller.signal).then(
        () => 'completed',
        () => 'cancelled'
      )
      await server.observed('handled:restore')
      const displacedResponse = await displaced
      expect(displacedResponse.status).toBe(409)
      expect(await displacedResponse.json()).toEqual({
        error: 'Database restore started before this queued database request ran.',
        code: 'RESTORE_IN_PROGRESS',
      })
      const blocked = await server.request('blocked', 'db/query', { sql: 'SELECT 1' })
      expect(blocked.status).toBe(409)
      expect(await blocked.json()).toEqual({
        error: 'Database restore is in progress.',
        code: 'RESTORE_IN_PROGRESS',
      })
      const secondRestore = await server.request('second-restore', 'db/import', snapshot)
      expect(secondRestore.status).toBe(409)
      expect(await secondRestore.json()).toEqual({
        error: 'Cannot import a database snapshot while another database restore is in progress.',
        code: 'RESTORE_IN_PROGRESS',
      })
      controller.abort()
      expect(await restore).toBe('cancelled')
      await server.observed('closed:restore')
      const query = server.request('after-cancel', 'db/query', {
        sql: "SELECT id FROM accounts WHERE id = 'displaced'",
      })
      await server.observed('handled:after-cancel')
      await server.command('release')
      expect((await owner).status).toBe(200)
      const response = await query
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual([])
    })
  })

  it('keeps publication rollback exclusive until original data is restored', async () => {
    const fixture = new Database(':memory:')
    try {
      runHostedTestMigrations(fixture, 21)
      await withObservedServer(async (server) => {
        expect(
          (
            await server.request('seed', 'db/execute', {
              sql: "INSERT INTO accounts (id, name, type, balance) VALUES ('preserved', 'Preserved', 'checking', 321)",
            })
          ).status
        ).toBe(200)
        await server.command('rollback')
        const restore = server.request('restore', 'db/import', fixture.serialize())
        await server.observed('paused:rollback')
        const blocked = await server.request('blocked', 'db/query', { sql: 'SELECT 1' })
        expect(blocked.status).toBe(409)
        expect(await blocked.json()).toEqual({
          error: 'Database restore is in progress.',
          code: 'RESTORE_IN_PROGRESS',
        })
        await server.command('release')
        expect((await restore).status).toBe(500)
        const query = await server.request('after-rollback', 'db/query', {
          sql: 'SELECT id, balance FROM accounts',
        })
        expect(query.status).toBe(200)
        expect(await query.json()).toEqual([{ id: 'preserved', balance: 321 }])
        const begin = await server.request('begin', 'db/transaction', { action: 'begin' })
        expect(begin.status).toBe(200)
        const { transactionId } = await begin.json()
        expect(
          (
            await server.request('rollback', 'db/transaction', {
              action: 'rollback',
              transactionId,
            })
          ).status
        ).toBe(200)
      })
    } finally {
      fixture.close()
    }
  })

  it('rejects queued work and releases an active transaction during shutdown', async () => {
    await withObservedServer(async (server) => {
      expect((await server.request('begin', 'db/transaction', { action: 'begin' })).status).toBe(
        200
      )
      const queued = server.request('queued', 'db/query', { sql: 'SELECT 1' })
      await server.observed('handled:queued')
      server.process.kill('SIGTERM')
      const response = await queued
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'Database server is shutting down.' })
      expect(await server.exited).toEqual({ code: 0, signal: null })
    })
  })

  it('renews the lease deadline after one owner query', async () => {
    await withObservedServer(async (server) => {
      const begin = await server.request('begin', 'db/transaction', { action: 'begin' })
      expect(begin.status).toBe(200)
      const { transactionId } = await begin.json()

      await server.command('advance:150')
      const query = await server.request('renew', 'db/query', {
        sql: 'SELECT 1 AS ok',
        transactionId,
      })
      expect(query.status).toBe(200)
      expect(await query.json()).toEqual([{ ok: 1 }])

      // Export observes ownership without renewing it: the initial 300 ms
      // deadline is cancelled, and the replacement lease lasts until 450 ms.
      for (const time of [300, 449]) {
        await server.command(`advance:${time}`)
        const blocked = await server.request(`export:${time}`, 'db/export')
        expect(blocked.status).toBe(409)
        expect(await blocked.json()).toEqual({
          error: 'Cannot export the database while server-side transactions are active.',
        })
      }

      await server.command('advance:450')
      const expired = await server.request('expired', 'db/transaction', {
        action: 'commit',
        transactionId,
      })
      expect(expired.status).toBe(200)
      expect(await expired.json()).toEqual({ ok: true, status: 'expired_rolled_back' })
      const released = await server.request('released', 'db/query', {
        sql: 'SELECT 1 AS ok',
      })
      expect(released.status).toBe(200)
      expect(await released.json()).toEqual([{ ok: 1 }])
    })
  })

  it.each(['committed', 'rolled_back', 'rollback_failed'] as const)(
    'retains %s across repeated terminal requests',
    async (status) => {
      await withObservedServer(
        async (server) => {
          let requestCount = 0
          const transaction = async (body: unknown) =>
            server.request(`transaction:${(requestCount += 1)}`, 'db/transaction', body)
          const begin = await transaction({ action: 'begin' })
          expect(begin.status).toBe(200)
          const { transactionId } = await begin.json()
          if (status === 'rollback_failed') {
            await server.command('fail-next-close')
          }
          const close = await transaction({
            action: status === 'committed' ? 'commit' : 'rollback',
            transactionId,
          })
          expect(close.status).toBe(status === 'rollback_failed' ? 500 : 200)
          for (const action of ['commit', 'rollback']) {
            const repeated = await transaction({ action, transactionId })
            expect(repeated.status).toBe(200)
            expect(await repeated.json()).toEqual({ ok: true, status })
          }
        },
        { preload: FAIL_NEXT_TRANSACTION_CLOSE_PRELOAD }
      )
    }
  )
})

describe('dated FX browser restore boundary', () => {
  const headers = { Origin: ORIGIN, 'X-Shikin-Bridge': TOKEN }
  async function readRows(sql: string) {
    const result = await fetch(`${SERVER_URL}/api/db/query`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql, params: [] }),
    })
    expect(result.status).toBe(200)
    return result.json()
  }
  it.each([19, 20, 21, 22, 23] as const)(
    'restores schema%i with empty legacy authority or exact schema22 FX snapshots',
    async (version) => {
      const fixture = new Database(':memory:')
      fixture.pragma('foreign_keys = ON')
      try {
        runHostedTestMigrations(fixture, version)
        fixture.exec(
          "INSERT INTO accounts(id,name,type,balance) VALUES ('fx-account','Synthetic','checking',12345)"
        )
        if (version >= 22)
          fixture.exec(`
        INSERT INTO settings(key,value) VALUES ('main_currency','MXN');
        INSERT INTO manual_exchange_rates(id,from_currency,to_currency,rate_decimal,effective_from,created_at) VALUES ('fx-rate','USD','MXN','17','2025-09-01','2025-09-01T00:00:00Z');
        INSERT INTO transaction_fx_evidence(id,original_transaction_id,original_account_id,transaction_type,status,ledger_treatment,input_amount_centavos,input_currency,account_amount_centavos,account_currency,account_balance_delta_centavos,transaction_date,rate_id,rate_decimal,created_at)
        VALUES ('fx-evidence','deleted-transaction','deleted-account','expense','posted','normal',100,'USD',1700,'MXN',-1700,'2025-09-14','fx-rate','17','2025-09-14T00:00:00Z');
      `)
        const response = await fetch(`${SERVER_URL}/api/db/import`, {
          method: 'POST',
          headers,
          body: fixture.serialize(),
        })
        expect(response.status, await response.text()).toBe(200)
        expect(await readRows('SELECT name FROM _migrations WHERE id = 25')).toEqual([
          { name: '025_budget_history' },
        ])
        expect(await readRows("SELECT value FROM settings WHERE key = 'main_currency'")).toEqual(
          version >= 22 ? [{ value: 'MXN' }] : []
        )
        for (const table of ['manual_exchange_rates', 'transaction_fx_evidence'])
          expect(await readRows(`SELECT * FROM ${table}`)).toEqual(
            version >= 22 ? fixture.prepare(`SELECT * FROM ${table}`).all() : []
          )
        const exported = await fetch(`${SERVER_URL}/api/db/export`, { headers })
        expect(exported.status).toBe(200)
        const roundtripPath = join(tempHomeDir, `fx-roundtrip-${version}.db`)
        writeFileSync(roundtripPath, Buffer.from(await exported.arrayBuffer()))
        const roundtrip = new Database(roundtripPath)
        try {
          expect(roundtrip.prepare('SELECT balance FROM accounts').get()).toEqual({
            balance: 12345,
          })
          for (const table of ['manual_exchange_rates', 'transaction_fx_evidence'])
            expect(roundtrip.prepare(`SELECT * FROM ${table}`).all()).toEqual(
              await readRows(`SELECT * FROM ${table}`)
            )
        } finally {
          roundtrip.close()
        }
      } finally {
        fixture.close()
      }
    }
  )
  it('upgrades a 024 budget snapshot and preserves its revision on export and reimport', async () => {
    const fixture = new Database(':memory:')
    try {
      runHostedTestMigrations(fixture, 24)
      fixture.exec(`
        INSERT INTO budgets (id, name, amount, currency, period, scope_json, updated_at)
        VALUES ('old-budget', 'Old budget', 12345, 'CAD', 'monthly',
                '{"categoryIds":["deleted-category"]}', '2020-01-01 12:34:56');
      `)
      const state = fixture.prepare('SELECT * FROM app_data_state').get() as {
        database_id: string
        data_revision: number
        last_financial_write_at: string | null
      }
      const restore = await fetch(`${SERVER_URL}/api/db/import`, {
        method: 'POST',
        headers,
        body: fixture.serialize(),
      })
      expect(restore.status, await restore.text()).toBe(200)
      const diagnostics = await fetch(`${SERVER_URL}/api/runtime/diagnostics`, { headers })
      expect(diagnostics.status).toBe(200)
      expect(await diagnostics.json()).toMatchObject({
        schemaVersion: 25,
        schemaMigration: '025_budget_history',
        databaseLineageId: state.database_id,
        dataRevision: state.data_revision,
        lastFinancialWriteAt: state.last_financial_write_at,
      })
      const revisions = await readRows('SELECT * FROM budget_revisions')
      expect(revisions).toEqual([
        expect.objectContaining({
          budget_id: 'old-budget',
          currency: 'CAD',
          amount: 12345,
          scope_json: '{"categoryIds":["deleted-category"]}',
          origin: 'upgrade_baseline',
        }),
      ])

      const exported = await fetch(`${SERVER_URL}/api/db/export`, { headers })
      expect(exported.status).toBe(200)
      const snapshot = await exported.arrayBuffer()
      const reimport = await fetch(`${SERVER_URL}/api/db/import`, {
        method: 'POST',
        headers,
        body: snapshot,
      })
      expect(reimport.status, await reimport.text()).toBe(200)
      expect(await readRows('SELECT * FROM budget_revisions')).toEqual(revisions)
      expect(await readRows('SELECT * FROM app_data_state')).toEqual([state])
    } finally {
      fixture.close()
    }
  })

  const incompatibleRates = 'CREATE TABLE manual_exchange_rates (incompatible TEXT)'
  it.each([
    { version: 19, sql: incompatibleRates },
    { version: 20, sql: incompatibleRates },
    { version: 21, sql: incompatibleRates },
    { version: 24, sql: 'DELETE FROM _migrations WHERE id = 19' },
    { version: 24, sql: 'DELETE FROM _migrations WHERE id = 20' },
    { version: 25, sql: "INSERT INTO _migrations(id,name) VALUES (26,'026_future')" },
  ] as const)(
    'preserves populated live evidence when schema $version import fails ($sql)',
    async ({ version, sql }) => {
      const live = new Database(':memory:')
      const fixture = new Database(':memory:')
      try {
        runHostedTestMigrations(live)
        live.exec(`
          INSERT INTO accounts(id,name,type,balance) VALUES ('live-cash','Live cash','checking',12345);
          INSERT INTO settings(key,value) VALUES ('main_currency','MXN');
          INSERT INTO manual_exchange_rates(id,from_currency,to_currency,rate_decimal,effective_from,created_at)
          VALUES ('live-rate','USD','MXN','17','2025-09-01','2025-09-01T00:00:00Z');
          INSERT INTO transaction_fx_evidence(id,original_transaction_id,original_account_id,transaction_type,status,ledger_treatment,input_amount_centavos,input_currency,account_amount_centavos,account_currency,account_balance_delta_centavos,transaction_date,rate_id,rate_decimal,created_at)
          VALUES ('live-evidence','deleted-transaction','deleted-account','expense','posted','normal',100,'USD',1700,'MXN',-1700,'2025-09-14','live-rate','17','2025-09-01T00:00:00Z');
          INSERT INTO budgets(id,name,amount,currency,period) VALUES ('live-plan','Live plan',5000,'MXN','monthly');
          INSERT INTO audit_log(id,entity,entity_id,action)
          VALUES ('live-override','budget','live-plan','update');
          INSERT INTO budget_revisions(id,budget_id,superseded_on,amount,currency,period,basis,scope_json,origin,recorded_at,overridden_at,override_audit_id)
          VALUES ('live-revision','live-plan','2025-09-15',4000,'MXN','monthly','gross_cashflow','{}','recorded',
                  '2025-09-15T12:00:00.000Z','2025-09-17T12:00:00.000Z','live-override');
        `)
        const seed = await fetch(`${SERVER_URL}/api/db/import`, {
          method: 'POST',
          headers,
          body: live.serialize(),
        })
        expect(seed.status, await seed.text()).toBe(200)
        const queries = [
          'SELECT * FROM app_data_state',
          'SELECT * FROM accounts',
          "SELECT value FROM settings WHERE key = 'main_currency'",
          'SELECT * FROM manual_exchange_rates',
          'SELECT * FROM transaction_fx_evidence',
          'SELECT * FROM budgets',
          'SELECT * FROM budget_revisions',
          'SELECT * FROM audit_log',
        ]
        const expected = queries.map((query) => live.prepare(query).all())
        for (const [index, query] of queries.entries()) {
          expect(expected[index], query).toHaveLength(1)
          expect(await readRows(query), query).toEqual(expected[index])
        }

        runHostedTestMigrations(fixture, version)
        fixture.exec(sql)
        const response = await fetch(`${SERVER_URL}/api/db/import`, {
          method: 'POST',
          headers,
          body: fixture.serialize(),
        })
        expect(response.ok).toBe(false)
        for (const [index, query] of queries.entries())
          expect(await readRows(query), query).toEqual(expected[index])
      } finally {
        fixture.close()
        live.close()
      }
    }
  )
})
