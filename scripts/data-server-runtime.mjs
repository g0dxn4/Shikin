import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import dayjs from 'dayjs'
import {
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  renameSync,
  linkSync,
  rmSync,
  lstatSync,
  statSync,
  realpathSync,
  createReadStream,
} from 'node:fs'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { ulid } from 'ulidx'
import {
  planRecurringOccurrence,
  RECORDED_RECURRING_OCCURRENCES_SQL,
  recurringOccurrenceFailureMessage,
  validateRecurringOccurrences,
} from '@shikin/finance-core'
import { runMigrations } from './data-server-migrations.mjs'
import { PRIVATE_FILE_MODE, createStorageContext, prepareStorageContext } from './app-data-dir.mjs'
import { createDatabaseSession } from './data-server-session.mjs'
import { initializeRuntimeIdentity, readRuntimeIdentity } from './runtime-identity.mjs'
import {
  buildBridgeCorsHeaders,
  createHostedHostPolicy,
  HOSTED_ALLOWED_HOSTS_ENV,
  validateBridgePreflight,
  validateBridgeRequest,
  validateHostedHost,
  validateHostedOrigin,
} from './data-server-security.mjs'

// ── Configuration ──────────────────────────────────────────────────────────

const APPLICATION_VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
).version

let started = false
let startup
let startupError

// Preserve the executable module's once-only startup and cached failure without
// making import itself acquire storage, probe SQLite, install signals or listen.
export function startDataServer(options) {
  if (!started) {
    started = true
    try {
      startup = initializeDataServer(options)
    } catch (error) {
      startupError = { error }
    }
  }
  if (startupError) throw startupError.error
  return startup
}

function initializeDataServer({
  port: PORT,
  hostedMode: HOSTED_MODE,
  staticRoot: STATIC_ROOT,
  storageEnvironment,
  allowedHosts,
}) {
  if (HOSTED_MODE && !STATIC_ROOT) {
    throw new Error('Hosted web mode requires SHIKIN_WEB_STATIC_ROOT.')
  }

  if (STATIC_ROOT) {
    const staticRootStats = statSync(STATIC_ROOT)
    if (!staticRootStats.isDirectory()) {
      throw new Error(`Hosted web static root is not a directory: ${STATIC_ROOT}`)
    }
  }

  const HOSTED_HOST_POLICY = HOSTED_MODE
    ? createHostedHostPolicy({ port: PORT, allowedHosts })
    : null

  const STORAGE_CONTEXT = createStorageContext(storageEnvironment)

  function validateNativeSqliteBinding() {
    let probe = null
    try {
      probe = new Database(':memory:')
      probe.close()
      probe = null
    } catch (error) {
      try {
        probe?.close()
      } catch {
        // Keep the native load failure as the diagnostic cause.
      }
      throw new Error(
        'The better-sqlite3 native binding could not be loaded for this Node.js runtime. Reinstall or rebuild the CLI dependencies for the active Node ABI.',
        { cause: error }
      )
    }
  }

  // Native validation must succeed before preparation can inspect or migrate any
  // existing storage. The context itself is pure and immutable.
  validateNativeSqliteBinding()
  const DATA_DIR = STORAGE_CONTEXT.appDataDir
  const DB_PATH = STORAGE_CONTEXT.databasePath
  const SETTINGS_PATH = join(DATA_DIR, 'settings.json')
  const HOSTED_PROCESS_PATH = join(DATA_DIR, '.shikin-web.pid')
  const RESTORE_LOCK_PATH = STORAGE_CONTEXT.restoreLockPath

  function processIsRunning(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return true
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return error?.code !== 'ESRCH'
    }
  }

  function readHostedProcessId() {
    try {
      const marker = JSON.parse(readFileSync(HOSTED_PROCESS_PATH, 'utf8'))
      return Number.isSafeInteger(marker?.pid) ? marker.pid : null
    } catch {
      return null
    }
  }

  function processStartId(pid) {
    if (process.platform !== 'linux') return undefined
    try {
      const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      // Field 22 follows the parenthesized command name, which can contain spaces and ')'.
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ', 20)[19]
      if (boot && /^\d+$/.test(ticks)) return `${boot}:${ticks}`
    } catch {
      // A PID without an inspectable start time is not proof of reuse.
    }
    return undefined
  }

  function unverifiedReapOwner(path) {
    const locale =
      storageEnvironment.LC_ALL || storageEnvironment.LC_MESSAGES || storageEnvironment.LANG
    const message = /^es(?:[-_.]|$)/i.test(locale ?? '')
      ? `No se pudo verificar quién inició el acceso web. Cierra Shikin y detén todos los procesos de acceso web de Shikin. Cambia el nombre solo de «${path}» a «${path}.saved» y vuelve a intentarlo. No borres archivos de datos.`
      : `Shikin could not verify who started hosted web access. Quit Shikin and stop all Shikin hosted web processes. Rename only "${path}" to "${path}.saved", then try again. Do not delete any data files.`
    return Object.assign(new Error(message), { code: 'HOSTED_REAP_UNVERIFIED' })
  }

  function assertReapOwnerIsGone(path) {
    let record
    try {
      if (!lstatSync(path).isFile()) throw unverifiedReapOwner(path)
      record = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      if (error instanceof SyntaxError) throw unverifiedReapOwner(path)
      throw error
    }
    if (!Number.isSafeInteger(record?.pid) || record.pid <= 0 || record.pid > 0x7fffffff) {
      throw unverifiedReapOwner(path)
    }
    if (processIsRunning(record.pid)) {
      const current = record.processStartId && processStartId(record.pid)
      if (!current || current === record.processStartId) {
        throw new Error('Hosted web access is already running or starting.')
      }
    }
    return true
  }

  function publishReapOwner(path, record) {
    const temporary = join(DATA_DIR, `.shikin-web-reap-${randomUUID()}`)
    const fd = openSync(temporary, 'wx', PRIVATE_FILE_MODE)
    try {
      try {
        writeFileSync(fd, record)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      try {
        linkSync(temporary, path)
        return true
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        return false
      }
    } finally {
      rmSync(temporary)
    }
  }

  function acquireReapGuard(path, record) {
    if (!publishReapOwner(path, record)) {
      assertReapOwnerIsGone(path)
      // All contenders for this stale guard must acquire its successor.
      // Recheck under that guard: another startup may now own the path.
      const releaseSuccessor = acquireReapGuard(`${path}.reap`, record)
      try {
        if (assertReapOwnerIsGone(path)) rmSync(path)
        if (!publishReapOwner(path, record)) {
          throw new Error('Hosted web access is already running or starting.')
        }
      } finally {
        releaseSuccessor()
      }
    }
    return () => rmSync(path)
  }

  function acquireHostedProcessMarker() {
    mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
    if (!lstatSync(DATA_DIR).isDirectory()) {
      throw new Error(`Refusing to use non-directory app data path: ${DATA_DIR}`)
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let markerFd = null
      try {
        markerFd = openSync(HOSTED_PROCESS_PATH, 'wx', PRIVATE_FILE_MODE)
        writeFileSync(
          markerFd,
          JSON.stringify({ pid: process.pid, port: PORT, startedAt: new Date().toISOString() })
        )
        closeSync(markerFd)
        markerFd = null
        return () => rmSync(HOSTED_PROCESS_PATH, { force: true })
      } catch (error) {
        if (markerFd !== null) {
          closeSync(markerFd)
          rmSync(HOSTED_PROCESS_PATH, { force: true })
        }
        if (error?.code !== 'EEXIST') throw error

        // Serialize stale-marker cleanup so another startup's empty, newly
        // created marker cannot be mistaken for the dead publisher's marker.
        const releaseCleanup = acquireReapGuard(
          `${HOSTED_PROCESS_PATH}.reap`,
          JSON.stringify({ pid: process.pid, processStartId: processStartId(process.pid) })
        )
        try {
          const existingPid = readHostedProcessId()
          if (existingPid === null || processIsRunning(existingPid)) {
            throw new Error('Hosted web access is already running or starting.')
          }
          rmSync(HOSTED_PROCESS_PATH, { force: true })
        } finally {
          releaseCleanup()
        }
      }
    }

    throw new Error('Could not acquire the hosted web process marker.')
  }

  const releaseHostedProcessMarker = acquireHostedProcessMarker()

  function assertNotRestoring() {
    try {
      lstatSync(RESTORE_LOCK_PATH)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    const error = new Error('A database restore is in progress or requires recovery.')
    error.statusCode = 409
    error.restoreCode = 'RESTORE_IN_PROGRESS'
    throw error
  }

  // ── Database Setup ─────────────────────────────────────────────────────────

  let databaseSession
  try {
    // A restore publishes its marker before checking ours; do not prepare
    // legacy storage or open SQLite until our side of that handshake is safe.
    assertNotRestoring()
    prepareStorageContext(STORAGE_CONTEXT)
    databaseSession = createDatabaseSession({ dbPath: DB_PATH, runMigrations, assertNotRestoring })
  } catch (error) {
    releaseHostedProcessMarker()
    throw error
  }

  // ── SQL Parameter Conversion ───────────────────────────────────────────────
  // The codebase uses $1, $2, ... positional params; better-sqlite3 uses ?

  function convertParams(sql) {
    return sql.replace(/\$(\d+)/g, '?')
  }

  try {
    databaseSession.initialize(() => {
      // Startup is the authorized initialization boundary. Reads never create or
      // repair this identity, and database restore leaves the sidecar untouched.
      initializeRuntimeIdentity(DATA_DIR, randomUUID())
    })
  } catch (error) {
    releaseHostedProcessMarker()
    throw error
  }

  // ── Settings (Key-Value Store) ─────────────────────────────────────────────

  function loadSettings() {
    let contents
    try {
      contents = readFileSync(SETTINGS_PATH, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return {}
      throw new Error('Could not read saved settings; the settings file was not changed.', {
        cause: error,
      })
    }
    try {
      const settings = JSON.parse(contents)
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new Error('Expected a settings object')
      }
      return settings
    } catch (error) {
      throw new Error('Saved settings are invalid; the settings file was not changed.', {
        cause: error,
      })
    }
  }

  function saveSettings(settings) {
    const temporaryPath = `${SETTINGS_PATH}.${randomUUID()}.tmp`
    const fd = openSync(temporaryPath, 'wx', PRIVATE_FILE_MODE)
    try {
      try {
        writeFileSync(fd, JSON.stringify(settings, null, 2), 'utf8')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(temporaryPath, SETTINGS_PATH)
    } finally {
      rmSync(temporaryPath, { force: true })
    }
  }

  // ── HTTP Helpers ───────────────────────────────────────────────────────────

  const MAX_JSON_BODY_BYTES = Number(
    process.env.SHIKIN_DATA_SERVER_MAX_JSON_BODY_BYTES || 1_000_000
  )
  const MAX_DB_IMPORT_BYTES = Number(
    process.env.SHIKIN_DATA_SERVER_MAX_DB_IMPORT_BYTES || 50_000_000
  )

  function createPayloadTooLargeError(label, maxBytes) {
    const error = new Error(`${label} exceeds the ${maxBytes}-byte limit.`)
    error.statusCode = 413
    return error
  }

  function readBuffer(req, { maxBytes, label }) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let totalBytes = 0
      let tooLargeError = null

      req.on('data', (chunk) => {
        if (tooLargeError) {
          return
        }

        totalBytes += chunk.length

        if (totalBytes > maxBytes) {
          tooLargeError = createPayloadTooLargeError(label, maxBytes)
          return
        }

        chunks.push(chunk)
      })

      req.on('end', () => {
        if (tooLargeError) {
          reject(tooLargeError)
          return
        }

        resolve(Buffer.concat(chunks))
      })
      req.on('error', reject)
    })
  }

  function readBody(req) {
    return readBuffer(req, { maxBytes: MAX_JSON_BODY_BYTES, label: 'JSON request body' }).then(
      (buffer) => {
        try {
          return JSON.parse(buffer.toString())
        } catch {
          return {}
        }
      }
    )
  }

  const HOSTED_SECURITY_HEADERS = {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://www.alphavantage.co https://api.coingecko.com https://finnhub.io https://github.com https://objects.githubusercontent.com; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  }

  function buildResponseHeaders(headers = {}) {
    return HOSTED_MODE
      ? { ...HOSTED_SECURITY_HEADERS, ...headers }
      : buildBridgeCorsHeaders(headers)
  }

  function sendJson(res, data, status = 200) {
    res.writeHead(
      status,
      buildResponseHeaders({
        'Content-Type': 'application/json',
      })
    )
    res.end(HOSTED_MODE && res.req?.method === 'HEAD' ? undefined : JSON.stringify(data))
  }

  function sendError(res, message, status = 500, code = undefined, path = undefined) {
    sendJson(res, { error: message, code, path }, status)
  }

  function advanceShortRecurringDate(date, frequency) {
    const d = dayjs(date)
    switch (frequency) {
      case 'daily':
        return d.add(1, 'day').format('YYYY-MM-DD')
      case 'weekly':
        return d.add(7, 'day').format('YYYY-MM-DD')
      case 'biweekly':
        return d.add(14, 'day').format('YYYY-MM-DD')
    }
  }

  function materializeRecurringBatch(db) {
    const today = dayjs().format('YYYY-MM-DD')
    const runBatch = db.transaction(() => {
      const dueRules = db
        .prepare(
          convertParams(`SELECT r.*, a.currency as account_currency,
                              a.is_archived as account_is_archived, a.account_mode
         FROM recurring_rules r
         LEFT JOIN accounts a ON r.account_id = a.id
         WHERE r.active = 1 AND r.next_date <= $1`)
        )
        .all(today)
      const failure = validateRecurringOccurrences(dueRules)
      if (failure) {
        return {
          success: false,
          reason: failure.reason,
          message: recurringOccurrenceFailureMessage(failure),
        }
      }

      let created = 0
      let advancedRecorded = false
      const readRecorded = db.prepare(convertParams(RECORDED_RECURRING_OCCURRENCES_SQL))
      for (const rule of dueRules) {
        let date = rule.next_date
        while (date <= today) {
          const plan = planRecurringOccurrence(
            rule,
            date,
            today,
            advanceShortRecurringDate(date, rule.frequency),
            readRecorded.all(rule.id, date)
          )
          if (!plan) break
          if (plan.kind === 'deactivate') {
            db.prepare(
              convertParams(
                "UPDATE recurring_rules SET active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $1 AND active = 1 AND next_date = $2"
              )
            ).run(rule.id, plan.date)
            break
          }
          const claimResult = db
            .prepare(
              convertParams(
                "UPDATE recurring_rules SET active = $1, next_date = $2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $3 AND active = 1 AND next_date = $4"
              )
            )
            .run(plan.active, plan.nextDate, rule.id, plan.date)
          if (claimResult.changes !== 1) break
          if (plan.kind === 'advance') {
            advancedRecorded = true
            if (plan.active === 0) break
            date = plan.nextDate
            continue
          }

          const occurrence = plan.transaction
          db.prepare(
            convertParams(`INSERT INTO transactions (id, account_id, category_id, subcategory_id, type, amount, currency, description, notes, date, tags, is_recurring, transfer_to_account_id, status, recurring_rule_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12, 'posted', $13)`)
          ).run(
            ulid(),
            occurrence.account_id,
            occurrence.category_id,
            occurrence.subcategory_id,
            occurrence.type,
            occurrence.amount,
            occurrence.currency,
            occurrence.description,
            occurrence.notes,
            occurrence.date,
            occurrence.tags,
            occurrence.transfer_to_account_id,
            occurrence.recurring_rule_id
          )
          db.prepare(
            convertParams(
              "UPDATE accounts SET balance = balance + $1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $2 AND COALESCE(account_mode, 'transactional') = 'transactional'"
            )
          ).run(plan.balanceDelta, occurrence.account_id)
          created += 1
          if (plan.active === 0) break
          date = plan.nextDate
        }
      }
      return {
        success: true,
        created,
        message:
          created > 0
            ? `Created ${created} transaction(s) from recurring rules.`
            : advancedRecorded
              ? 'Advanced recurring rules for already recorded transactions without posting again.'
              : 'No recurring transactions were due.',
      }
    })
    return runBatch.immediate()
  }

  function sendForbidden(res, message) {
    res.writeHead(
      403,
      HOSTED_MODE
        ? buildResponseHeaders({ 'Content-Type': 'application/json' })
        : {
            'Content-Type': 'application/json',
            Vary: 'Origin',
          }
    )
    res.end(
      HOSTED_MODE && res.req?.method === 'HEAD' ? undefined : JSON.stringify({ error: message })
    )
  }

  const STATIC_MIME_TYPES = {
    '.css': 'text/css; charset=utf-8',
    '.gif': 'image/gif',
    '.html': 'text/html; charset=utf-8',
    '.ico': 'image/x-icon',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  }

  function resolveStaticPath(pathname) {
    if (!STATIC_ROOT || pathname.includes('\0')) return null

    let decodedPath
    try {
      decodedPath = decodeURIComponent(pathname)
    } catch {
      return null
    }

    if (decodedPath.split(/[\\/]+/).includes('..')) return null

    const staticRoot = resolve(STATIC_ROOT)
    const staticPath = resolve(staticRoot, `.${decodedPath}`)
    const confinedPath = relative(staticRoot, staticPath)
    if (
      confinedPath === '..' ||
      confinedPath.startsWith(`..${'/'}`) ||
      confinedPath.startsWith(`..${'\\'}`) ||
      isAbsolute(confinedPath)
    ) {
      return null
    }

    try {
      const stats = lstatSync(staticPath)
      if (!stats.isFile() || stats.isSymbolicLink()) return null

      const realStaticRoot = realpathSync(staticRoot)
      const realStaticPath = realpathSync(staticPath)
      const realConfinedPath = relative(realStaticRoot, realStaticPath)
      if (
        realConfinedPath === '..' ||
        realConfinedPath.startsWith(`..${'/'}`) ||
        realConfinedPath.startsWith(`..${'\\'}`) ||
        isAbsolute(realConfinedPath)
      ) {
        return null
      }

      return realStaticPath
    } catch {
      return null
    }
  }

  function isHashedStaticAsset(pathname) {
    return /-[A-Za-z0-9_-]{8,}\.[^/]+$/.test(pathname)
  }

  function isStaticAssetPath(pathname) {
    return pathname.startsWith('/assets/') || extname(pathname) !== ''
  }

  function serveStaticFile(req, res, pathname) {
    const staticPath = resolveStaticPath(pathname)
    if (!staticPath) {
      if (isStaticAssetPath(pathname)) {
        return sendError(res, 'Not found', 404)
      }
      return serveStaticFile(req, res, '/index.html')
    }

    const stats = statSync(staticPath)
    const isIndex = staticPath === resolve(STATIC_ROOT, 'index.html')
    const cacheControl = isIndex
      ? 'no-cache'
      : isHashedStaticAsset(pathname)
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600'
    const mimeType =
      STATIC_MIME_TYPES[extname(staticPath).toLowerCase()] ?? 'application/octet-stream'

    res.writeHead(
      200,
      buildResponseHeaders({
        'Cache-Control': cacheControl,
        'Content-Length': stats.size,
        'Content-Type': mimeType,
      })
    )
    if (req.method === 'HEAD') return res.end()

    const stream = createReadStream(staticPath)
    stream.on('error', (error) => {
      console.error('[data-server] Static file error:', error.message)
      if (!res.headersSent) sendError(res, 'Unable to read static file', 500)
      else res.destroy(error)
    })
    return stream.pipe(res)
  }

  // ── Request Handlers ────────────────────────────────────────────────────────

  async function handleDbQuery(req, res) {
    const body = await readBody(req)
    const sql = convertParams(body.sql || '')
    const params = body.params || []
    return databaseSession.query(req, res, sql, params, body.transactionId, (rows) =>
      sendJson(res, rows)
    )
  }

  async function handleDbExecute(req, res) {
    const body = await readBody(req)
    const sql = convertParams(body.sql || '')
    const params = body.params || []
    return databaseSession.execute(req, res, sql, params, body.transactionId, (result) =>
      sendJson(res, result)
    )
  }

  async function handleTransaction(req, res) {
    const body = await readBody(req)

    if (body.action === 'begin') {
      return sendJson(res, { transactionId: await databaseSession.beginTransaction(req, res) })
    }

    if (body.action === 'commit' || body.action === 'rollback') {
      return sendJson(res, databaseSession.closeTransaction(body.transactionId, body.action))
    }

    return sendError(res, 'Unsupported transaction action', 400)
  }

  async function handleRecurringMaterialization(req, res) {
    const result = await databaseSession.runSynchronous(
      req,
      res,
      'recurring-materialization',
      materializeRecurringBatch,
      { write: true }
    )
    return sendJson(res, result)
  }

  function handleStoreGetAll(res) {
    return sendJson(res, loadSettings())
  }

  function handleStoreGetKey(res, storeKeyMatch) {
    const key = decodeURIComponent(storeKeyMatch[1])
    const settings = loadSettings()
    return sendJson(res, { value: Object.hasOwn(settings, key) ? (settings[key] ?? null) : null })
  }

  async function handleStorePutKey(req, res, storeKeyMatch) {
    const key = decodeURIComponent(storeKeyMatch[1])
    const body = await readBody(req)
    const settings = loadSettings()
    saveSettings({ ...settings, [key]: body.value })
    return sendJson(res, { ok: true })
  }

  async function handleRuntimeDiagnostics(req, res) {
    return databaseSession.runSynchronous(req, res, 'runtime-diagnostics', (db) => {
      const migration = db
        .prepare('SELECT id, name FROM _migrations ORDER BY id DESC LIMIT 1')
        .get()
      const state = db
        .prepare(
          'SELECT database_id, data_revision, last_financial_write_at FROM app_data_state WHERE id = 1'
        )
        .get()
      if (!migration || !state) {
        throw new Error('Runtime diagnostics metadata is unavailable.')
      }

      return sendJson(res, {
        success: true,
        build: HOSTED_MODE ? 'hosted-web' : 'browser-development',
        version: APPLICATION_VERSION,
        schemaVersion: migration.id,
        schemaMigration: migration.name,
        databaseLineageId: state.database_id,
        localInstance: readRuntimeIdentity(DATA_DIR),
        dataRevision: state.data_revision,
        lastFinancialWriteAt: state.last_financial_write_at,
      })
    })
  }

  async function handleDbExport(req, res) {
    return databaseSession.exportSnapshot(req, res, (bytes) => {
      res.writeHead(
        200,
        buildResponseHeaders({
          'Content-Type': 'application/octet-stream',
          'Content-Length': bytes.length,
          'Content-Disposition': 'attachment; filename="shikin.db"',
        })
      )
      res.end(HOSTED_MODE && res.req?.method === 'HEAD' ? undefined : bytes)
    })
  }

  async function handleDbImport(req, res) {
    if (HOSTED_MODE) {
      return sendError(
        res,
        'Database import and restore are unavailable while hosted access is running. Stop hosted access and use the desktop app.',
        409,
        'RESTORE_HOSTED_USE_DESKTOP'
      )
    }

    databaseSession.assertCanImport()
    const buffer = await readBuffer(req, {
      maxBytes: MAX_DB_IMPORT_BYTES,
      label: 'Database import payload',
    })

    // Validate: SQLite files start with "SQLite format 3\0"
    const header = buffer.slice(0, 16).toString('ascii')
    if (!header.startsWith('SQLite format 3')) {
      return sendError(res, 'Invalid SQLite database file', 400)
    }

    return databaseSession.importSnapshot(req, res, buffer, (result) => sendJson(res, result))
  }

  function dispatchRequest(req, res, path) {
    const requestMethod = HOSTED_MODE && req.method === 'HEAD' ? 'GET' : req.method
    const route = `${requestMethod} ${path}`

    switch (route) {
      // ── Database: Query ────────────────────────────────────────────
      case 'POST /api/db/query':
        return handleDbQuery(req, res)

      // ── Database: Execute ──────────────────────────────────────────
      case 'POST /api/db/execute':
        return handleDbExecute(req, res)

      // ── Database: Transaction lifecycle ───────────────────────────
      case 'POST /api/db/transaction':
        return handleTransaction(req, res)

      // ── Recurring: Materialize server-side atomically ───────────────
      case 'POST /api/recurring/materialize':
        return handleRecurringMaterialization(req, res)

      // ── Store: Get all ─────────────────────────────────────────────
      case 'GET /api/store':
        return handleStoreGetAll(res)
    }

    const storeKeyMatch = path.match(/^\/api\/store\/(.+)$/)
    if (storeKeyMatch) {
      if (req.method === 'GET') {
        return handleStoreGetKey(res, storeKeyMatch)
      }

      if (req.method === 'PUT') {
        return handleStorePutKey(req, res, storeKeyMatch)
      }
    }

    switch (route) {
      // ── Runtime diagnostics (read-only, no public paths) ───────────
      case 'GET /api/runtime/diagnostics':
        return handleRuntimeDiagnostics(req, res)

      // ── DB: Export (binary) ────────────────────────────────────────
      case 'GET /api/db/export':
        return handleDbExport(req, res)

      // ── DB: Import (binary) ────────────────────────────────────────
      case 'POST /api/db/import':
        return handleDbImport(req, res)
    }

    // ── 404 ──────────────────────────────────────────────────────────
    return sendError(res, 'Not found', 404)
  }

  // ── Server ─────────────────────────────────────────────────────────────────

  const server = createServer(async (req, res) => {
    if (!HOSTED_MODE && req.method === 'OPTIONS') {
      const preflightError = validateBridgePreflight(req)
      if (preflightError) return sendForbidden(res, preflightError)

      res.writeHead(204, buildBridgeCorsHeaders())
      return res.end()
    }

    // Header-only gates run before the request target is parsed.
    const hostedHost = HOSTED_MODE ? validateHostedHost(req, HOSTED_HOST_POLICY) : null
    if (hostedHost?.error) return sendForbidden(res, hostedHost.error)

    if (!HOSTED_MODE) {
      const bridgeError = validateBridgeRequest(req)
      if (bridgeError) return sendForbidden(res, bridgeError)
    }

    let url
    try {
      url = new URL(req.url, `http://localhost:${PORT}`)
    } catch {
      return sendError(res, 'Invalid request URL', 400)
    }
    const path = url.pathname
    const isApiRequest = path === '/api' || path.startsWith('/api/')

    if (HOSTED_MODE && isApiRequest) {
      const originError = validateHostedOrigin(req, hostedHost.hosts)
      if (originError) return sendForbidden(res, originError)
    }

    if (HOSTED_MODE && !isApiRequest) {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const rawPath = String(req.url || '/').split(/[?#]/, 1)[0] || '/'
        return serveStaticFile(req, res, rawPath)
      }
      return sendError(res, 'Not found', 404)
    }

    try {
      await dispatchRequest(req, res, path)
    } catch (err) {
      console.error('[data-server] Error:', err.message)
      if (!res.destroyed && !res.writableEnded) {
        sendError(res, err.message, err.statusCode || 500, err.restoreCode, err.restorePath)
      }
    }
  })

  const shutdown = (signal) => databaseSession.shutdown(signal, server, releaseHostedProcessMarker)

  process.once('SIGINT', () => {
    void shutdown('SIGINT')
  })
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM')
  })

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[data-server] Listening on http://127.0.0.1:${PORT}`)
    console.log(`[data-server] Data directory: ${DATA_DIR}`)
    if (HOSTED_MODE) {
      const extraHosts = HOSTED_HOST_POLICY.allowedHosts.map((entry) => entry.host)
      console.log(
        extraHosts.length > 0
          ? `Allowed hosts besides loopback: ${extraHosts.join(', ')}`
          : `Only loopback hosts are allowed. Before using Tailscale Serve, restart with ${HOSTED_ALLOWED_HOSTS_ENV}=<machine>.<tailnet>.ts.net`
      )
      console.log(`tailscale serve --bg http://127.0.0.1:${PORT}`)
      console.log('Stop hosted access with: tailscale serve reset')
    }
  })

  return { server, shutdown }
}
