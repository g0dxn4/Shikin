import { lstatSync } from 'node:fs'
import { isIPv6 } from 'node:net'
import { isAbsolute, relative, resolve } from 'node:path'

export const BRIDGE_ALLOWED_ORIGIN = 'http://localhost:1420'
export const BRIDGE_HEADER_NAME = 'x-shikin-bridge'
const BRIDGE_TOKEN_ENV = 'SHIKIN_DATA_SERVER_BRIDGE_TOKEN'
const BRIDGE_ALLOW_HEADERS = ['Content-Type', 'Authorization', 'originator', 'X-Shikin-Bridge']
export const HOSTED_ALLOWED_HOSTS_ENV = 'SHIKIN_WEB_ALLOWED_HOSTS'
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])
// Ports a browser leaves out of Host for http and https.
const DEFAULT_PORTS = new Set(['80', '443'])
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/
const IPV4_OCTET = /^(?:0|[1-9]\d{0,2})$/
const PORT_PATTERN = /^[1-9]\d{0,4}$/

function hasAllowedOrigin(headers) {
  return headers?.origin === BRIDGE_ALLOWED_ORIGIN
}

function getHeaderValue(headers, name) {
  const value = headers?.[name]
  return Array.isArray(value) ? value[0] : value
}

function isMutationMethod(method) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(String(method || '').toUpperCase())
}

function createStatusError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

/**
 * Literal Host parser for `name`, `name:port`, canonical dotted-quad IPv4 and
 * `[ipv6]`. Nothing is rewritten the way URL parsing would (`127.1`, `1.2.3`,
 * trailing dots, empty ports and bare `.`/`-` labels are malformed), so allowlist
 * entries and request hosts are compared exactly as written. Null when malformed.
 */
function parseHost(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase()
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::([^:]*))?$/.exec(text)
  if (!match) return null

  const [, hostname, port] = match
  if (port !== undefined && !(PORT_PATTERN.test(port) && Number(port) <= 65535)) return null

  if (hostname.startsWith('[')) {
    if (!isIPv6(hostname.slice(1, -1))) return null
  } else {
    const labels = hostname.split('.')
    if (!labels.every((label) => HOST_LABEL.test(label))) return null
    // URL parsers read a numeric last label as IPv4 and rewrite it; accept only
    // the canonical four-octet form so nothing matches after silent rewriting.
    const isNumericName = /^(?:\d+|0x[0-9a-f]*)$/.test(labels[labels.length - 1])
    const isDottedQuad =
      labels.length === 4 && labels.every((label) => IPV4_OCTET.test(label) && Number(label) <= 255)
    if (isNumericName && !isDottedQuad) return null
  }

  return {
    host: port === undefined ? hostname : `${hostname}:${port}`,
    hostname,
    port: port ?? null,
  }
}

/**
 * Hosted mode accepts loopback host names only on its own port, plus host names
 * the operator listed explicitly (comma-separated, optional `:port`). An entry
 * without a port matches that name on any port; an entry with a port matches that
 * port, and also a port-less Host when the port is 80 or 443 (the defaults a
 * browser omits). Anything else, including a DNS-rebound attacker domain, is refused.
 */
export function createHostedHostPolicy({ port, allowedHosts } = {}) {
  const entries = String(allowedHosts ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parsed = parseHost(entry)
      if (!parsed) {
        throw new Error(
          `Invalid ${HOSTED_ALLOWED_HOSTS_ENV} entry "${entry}". List host names such as shikin.example.ts.net, optionally with :port, separated by commas.`
        )
      }
      return parsed
    })

  return Object.freeze({ port: String(port), allowedHosts: Object.freeze(entries) })
}

function isAllowedHost(parsed, policy) {
  if (LOOPBACK_HOSTNAMES.has(parsed.hostname)) {
    // The server speaks plain HTTP, so a port-less loopback Host means port 80.
    return (parsed.port ?? '80') === policy.port
  }
  return policy.allowedHosts.some(
    (entry) =>
      entry.hostname === parsed.hostname &&
      (entry.port === null ||
        entry.port === parsed.port ||
        (parsed.port === null && DEFAULT_PORTS.has(entry.port)))
  )
}

function forbiddenHostMessage(label, value, policy) {
  const received = JSON.stringify(String(value).slice(0, 255))
  return `Forbidden ${label} ${received}. Hosted access accepts localhost on port ${policy.port} and hosts listed in ${HOSTED_ALLOWED_HOSTS_ENV}.`
}

export function getBridgeToken(env = process.env) {
  return env[BRIDGE_TOKEN_ENV] || ''
}

export function safePath(base, userPath) {
  if (typeof userPath !== 'string' || userPath.length === 0) {
    throw createStatusError('Path is required', 400)
  }

  const resolvedBase = resolve(base)
  const resolvedPath = resolve(resolvedBase, userPath)
  const confinedPath = relative(resolvedBase, resolvedPath)

  if (confinedPath === '' || (!confinedPath.startsWith('..') && !isAbsolute(confinedPath))) {
    return resolvedPath
  }

  throw createStatusError('Path traversal detected', 403)
}

function safePathNoSymlinks(base, userPath, { allowMissing = false } = {}) {
  const resolvedBase = resolve(base)
  const resolvedPath = safePath(resolvedBase, userPath)

  const baseStats = lstatSync(resolvedBase)
  if (baseStats.isSymbolicLink() || !baseStats.isDirectory()) {
    throw new Error('App data directory is not a safe directory')
  }

  const confinedPath = relative(resolvedBase, resolvedPath)
  if (!confinedPath) return resolvedPath

  let currentPath = resolvedBase
  for (const segment of confinedPath.split(/[\\/]+/)) {
    currentPath = resolve(currentPath, segment)
    try {
      const stats = lstatSync(currentPath)
      if (stats.isSymbolicLink()) {
        throw createStatusError('Path symlink detected', 403)
      }
    } catch (error) {
      if (error?.code === 'ENOENT' && allowMissing) {
        break
      }
      throw error
    }
  }

  return resolvedPath
}

/**
 * Data-server file endpoints serve only the notebook. Paths are resolved against
 * app data (absolute paths inside it are accepted) and must land in notebookDir
 * without passing through a symlink.
 */
export function safeNotebookPath(appDataDir, notebookDir, userPath, options) {
  const resolvedPath = safePath(appDataDir, userPath)
  const confinedPath = relative(resolve(notebookDir), resolvedPath)
  if (confinedPath !== '' && (confinedPath.startsWith('..') || isAbsolute(confinedPath))) {
    throw createStatusError('Path must be inside the notebook directory', 403)
  }

  return safePathNoSymlinks(appDataDir, resolvedPath, options)
}

export function validateBridgeRequest(req, expectedToken = getBridgeToken()) {
  if (!hasAllowedOrigin(req.headers)) {
    return `Forbidden origin. Expected ${BRIDGE_ALLOWED_ORIGIN}`
  }

  if (!expectedToken) {
    return 'Bridge token is not configured'
  }

  if (req.headers?.[BRIDGE_HEADER_NAME] !== expectedToken) {
    return 'Missing or invalid bridge header'
  }

  return null
}

export function validateBridgePreflight(req) {
  if (!hasAllowedOrigin(req.headers)) {
    return `Forbidden origin. Expected ${BRIDGE_ALLOWED_ORIGIN}`
  }

  const requestedHeaders = String(req.headers?.['access-control-request-headers'] || '')
    .split(',')
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean)

  if (!requestedHeaders.includes(BRIDGE_HEADER_NAME)) {
    return 'Missing required bridge preflight header'
  }

  return null
}

/**
 * Every hosted request must name an allowed host. X-Forwarded-Host is trusted
 * only when each forwarded value is itself allowed, so a rebound or spoofed name
 * never reaches the API, store, files or static assets. On success `hosts` holds
 * the normalized Host and forwarded hosts for the Origin check.
 */
export function validateHostedHost(req, policy) {
  const host = getHeaderValue(req.headers, 'host')
  if (!host) return { error: 'Missing Host header', hosts: [] }

  const values = [['host', host]]
  const forwardedHost = getHeaderValue(req.headers, 'x-forwarded-host')
  if (forwardedHost !== undefined) {
    for (const value of String(forwardedHost).split(',')) values.push(['forwarded host', value])
  }

  const hosts = []
  for (const [label, value] of values) {
    const parsed = parseHost(value)
    if (!parsed || !isAllowedHost(parsed, policy)) {
      return { error: forbiddenHostMessage(label, String(value).trim(), policy), hosts: [] }
    }
    hosts.push(parsed.host)
  }

  return { error: null, hosts }
}

/**
 * Hosted API requests come from loopback or through a proxy whose host the
 * operator allowed. A supplied Origin must still name one of those validated
 * hosts so a page on another site cannot issue state-changing requests.
 */
export function validateHostedOrigin(req, hosts) {
  const origin = getHeaderValue(req.headers, 'origin')
  const mutation = isMutationMethod(req.method)

  if (!origin) {
    return mutation ? 'Missing Origin header for hosted mutation request' : null
  }

  let originHost
  try {
    const originUrl = new URL(origin)
    if (!['http:', 'https:'].includes(originUrl.protocol) || originUrl.pathname !== '/') {
      throw new Error('invalid origin')
    }
    originHost = originUrl.host.toLowerCase()
  } catch {
    return 'Invalid Origin header'
  }

  if (!hosts.includes(originHost)) {
    return 'Forbidden origin. Origin host must match Host or X-Forwarded-Host'
  }

  return null
}

export function buildBridgeCorsHeaders(extraHeaders = {}) {
  return {
    'Access-Control-Allow-Origin': BRIDGE_ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': BRIDGE_ALLOW_HEADERS.join(', '),
    Vary: 'Origin',
    ...extraHeaders,
  }
}
