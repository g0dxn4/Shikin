import { lstatSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

export const BRIDGE_ALLOWED_ORIGIN = 'http://localhost:1420'
export const BRIDGE_HEADER_NAME = 'x-shikin-bridge'
const BRIDGE_TOKEN_ENV = 'SHIKIN_DATA_SERVER_BRIDGE_TOKEN'
const BRIDGE_ALLOW_HEADERS = ['Content-Type', 'Authorization', 'originator', 'X-Shikin-Bridge']
export const HOSTED_ALLOWED_HOSTS_ENV = 'SHIKIN_WEB_ALLOWED_HOSTS'
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

function hasAllowedOrigin(headers) {
  return headers?.origin === BRIDGE_ALLOWED_ORIGIN
}

function getHeaderValue(headers, name) {
  const value = headers?.[name]
  return Array.isArray(value) ? value[0] : value
}

function getHostedRequestHosts(headers) {
  return [getHeaderValue(headers, 'host'), getHeaderValue(headers, 'x-forwarded-host')]
    .flatMap((value) => String(value || '').split(','))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

function isMutationMethod(method) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(String(method || '').toUpperCase())
}

function createStatusError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

/** Parses a Host-style value (`name`, `name:port`, `[v6]:port`); null when malformed. */
function parseHost(value) {
  const host = String(value ?? '')
    .trim()
    .toLowerCase()
  if (!host || /[^a-z0-9.:[\]-]/.test(host)) return null

  try {
    const url = new URL(`http://${host}`)
    if (!url.hostname) return null
    return { host, hostname: url.hostname, port: url.port || '80', hasPort: /:\d+$/.test(host) }
  } catch {
    return null
  }
}

/**
 * Hosted mode accepts loopback host names on its own port, plus host names the
 * operator listed explicitly (comma-separated, optional `:port`). Anything else,
 * including a DNS-rebound attacker domain, is refused.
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

function isAllowedHost(value, policy) {
  const parsed = parseHost(value)
  if (!parsed) return false
  if (LOOPBACK_HOSTNAMES.has(parsed.hostname) && parsed.port === policy.port) return true
  return policy.allowedHosts.some(
    (entry) => entry.hostname === parsed.hostname && (!entry.hasPort || entry.port === parsed.port)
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

export function safePathNoSymlinks(base, userPath, { allowMissing = false } = {}) {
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
 * never reaches the API, store, files or static assets.
 */
export function validateHostedHost(req, policy) {
  const host = getHeaderValue(req.headers, 'host')
  if (!host) return 'Missing Host header'
  if (!isAllowedHost(host, policy)) return forbiddenHostMessage('host', host, policy)

  const forwardedHost = getHeaderValue(req.headers, 'x-forwarded-host')
  if (forwardedHost !== undefined) {
    for (const value of String(forwardedHost).split(',')) {
      if (!isAllowedHost(value, policy)) {
        return forbiddenHostMessage('forwarded host', value.trim(), policy)
      }
    }
  }

  return null
}

/**
 * Hosted mode is reached on loopback or through a proxy whose host the operator
 * allowed. A supplied Origin must still name that same host so a page on another
 * site cannot issue state-changing requests.
 */
export function validateHostedRequest(req, policy) {
  const hostError = validateHostedHost(req, policy)
  if (hostError) return hostError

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

  const requestHosts = getHostedRequestHosts(req.headers)
  if (!requestHosts.includes(originHost)) {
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
