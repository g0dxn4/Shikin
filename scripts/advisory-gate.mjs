import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, stripVTControlCharacters } from 'node:util'
import { isDirectExecution } from './is-direct-execution.mjs'

// Release matrix: the Ubuntu/Windows host defaults and both explicit Darwin targets.
const targets = [
  'x86_64-unknown-linux-gnu',
  'x86_64-pc-windows-msvc',
  'aarch64-apple-darwin',
  'x86_64-apple-darwin',
]
const levels = ['unscored', 'info', 'low', 'medium', 'high', 'critical']
const scopes = ['shipped', 'shipped-linux', 'dev-only', 'lock-only']
const ghsaId = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/
const githubRepository = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)(?:[/?#]|$)/i
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const rustDir = resolve(root, 'src-tauri')

function requireValue(ok, message) {
  if (!ok) throw new Error(message)
}
const record = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const text = (x) => typeof x === 'string' && x.trim().length > 0
const validDate = (x) =>
  typeof x === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(x) &&
  Number.isFinite(Date.parse(x)) &&
  new Date(x).toISOString().startsWith(x)

function level(value) {
  if (value === null) return 'unscored'
  if (value === 'moderate') return 'medium'
  requireValue(levels.includes(value), `Unknown advisory severity: ${value}`)
  return value
}

function rustLevel(advisory, scores) {
  if (advisory.cvss === null) return 'unscored'
  // cargo-audit emits a CVSS vector (v3 or v4) in JSON, its computed base score in SARIF.
  const n = scores?.[advisory.id]
  requireValue(
    text(advisory.cvss) && Number.isFinite(n) && n >= 0 && n <= 10,
    `Missing or invalid RustSec CVSS score for ${advisory.id}`
  )
  return n >= 9 ? 'critical' : n >= 7 ? 'high' : n >= 4 ? 'medium' : n > 0 ? 'low' : 'info'
}

function npmFindings(report, scope, source) {
  requireValue(
    record(report?.advisories) && record(report.metadata?.vulnerabilities),
    `${source}: invalid audit JSON`
  )
  const advisories = Object.entries(report.advisories)
  const counts = ['info', 'low', 'moderate', 'high', 'critical'].map(
    (k) => report.metadata.vulnerabilities[k]
  )
  requireValue(
    counts.every((n) => Number.isInteger(n) && n >= 0) &&
      counts.reduce((a, b) => a + b, 0) === advisories.length,
    `${source}: incomplete advisory list (check audit-level)`
  )
  return advisories.flatMap(([id, item]) => {
    requireValue(
      String(item?.id) === id &&
        text(item.module_name) &&
        Array.isArray(item.findings) &&
        item.findings.length,
      `${source}: invalid advisory ${id}`
    )
    const aliases = item.github_advisory_id == null ? [] : [item.github_advisory_id]
    requireValue(
      aliases.every((a) => ghsaId.test(a)),
      `${source}: invalid GHSA alias for ${id}`
    )
    return item.findings.map((f) => {
      requireValue(text(f?.version), `${source}: missing installed version for ${id}`)
      return {
        id,
        package: item.module_name,
        version: f.version,
        scope,
        aliases,
        severity: level(item.severity),
      }
    })
  })
}

function normalGraph(graphs, target) {
  const output = graphs?.[target]
  requireValue(text(output), `Missing cargo tree: ${target}`)
  const tree = stripVTControlCharacters(output)
  const packages = new Set()
  for (const line of tree.trim().split(/\r?\n/)) {
    const match = /^([\w-]+) v(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)(?: \([^\n]+\))*$/.exec(line)
    requireValue(match, `Invalid cargo tree row (${target}): ${line}`)
    packages.add(`${match[1]}@${match[2]}`)
  }
  requireValue(
    tree.startsWith('shikin v') && packages.size > 0,
    `Missing cargo tree root: ${target}`
  )
  return packages
}

function rustFindings(audit, graphs) {
  const packages = targets.map((t) => normalGraph(graphs, t))
  const vulns = audit?.vulnerabilities
  requireValue(
    Array.isArray(vulns?.list) && vulns.count === vulns.list.length,
    'Invalid cargo audit vulnerability list'
  )
  requireValue(record(audit.warnings), 'Invalid cargo audit warnings')
  const findings = []
  function add(row, kind) {
    const { advisory, package: pkg } = row
    requireValue(text(pkg?.name) && text(pkg.version), 'Invalid cargo audit package')
    if (kind === 'yanked' && advisory == null) return // A registry yank need not have an advisory ID.
    requireValue(
      text(advisory?.id) && Array.isArray(advisory.aliases) && advisory.aliases.every(text),
      'Invalid RustSec advisory'
    )
    requireValue(
      advisory.aliases.every((a) => !a.startsWith('GHSA-') || ghsaId.test(a)),
      `Invalid GHSA alias for ${advisory.id}`
    )
    const severity = rustLevel(advisory, audit.scores)
    if (kind && severity === 'unscored' && !advisory.aliases.some((a) => ghsaId.test(a))) return
    const shipped = targets.filter((_, i) => packages[i].has(`${pkg.name}@${pkg.version}`))
    const scope = !shipped.length
      ? 'lock-only'
      : shipped.length === 1 && shipped[0] === targets[0]
        ? 'shipped-linux'
        : 'shipped'
    findings.push({
      id: advisory.id,
      aliases: advisory.aliases,
      package: pkg.name,
      version: pkg.version,
      scope,
      targets: shipped,
      severity,
      kind: kind ?? 'vulnerability',
    })
  }
  for (const row of vulns.list) add(row)
  for (const [kind, rows] of Object.entries(audit.warnings)) {
    requireValue(Array.isArray(rows), `Invalid cargo audit warnings.${kind}`)
    for (const row of rows) add(row, kind)
  }
  return findings
}

const key = (f) => `${f.id} ${f.package}@${f.version}`
const label = (f) => `${key(f)} (${f.severity}, ${f.scope})`

function collect({ npmProd, npmDev, cargoAudit, graphs }) {
  // Root pnpm audit walks every importer of the shared lockfile, including cli and finance-core.
  const prod = npmFindings(npmProd, 'shipped', 'npm prod')
  const shipped = new Set(prod.map(key))
  const dev = npmFindings(npmDev, 'dev-only', 'npm dev').filter((f) => !shipped.has(key(f)))
  return [...prod, ...dev, ...rustFindings(cargoAudit, graphs)]
}

function applyGhsa(finding, ghsa) {
  let active = false
  let withdrawn = false
  for (const alias of finding.aliases) {
    if (!alias.startsWith('GHSA-')) continue
    const result = ghsa?.[alias]
    requireValue(
      ghsaId.test(alias) && result?.ghsa_id === alias && Object.hasOwn(result, 'severity'),
      `Missing or invalid GHSA response: ${alias}`
    )
    if (result.withdrawn_at != null) {
      requireValue(
        text(result.withdrawn_at) && Number.isFinite(Date.parse(result.withdrawn_at)),
        `Invalid GHSA withdrawal timestamp: ${alias}`
      )
    }
    if (result.state === 'withdrawn' || result.withdrawn_at != null) {
      withdrawn = true
      continue
    }
    active = true
    const rating = level(result.severity)
    if (levels.indexOf(rating) > levels.indexOf(finding.severity)) finding.severity = rating
  }
  // Withdrawal only removes GitHub's evidence, not an independent RustSec vulnerability or score.
  if (
    withdrawn &&
    !active &&
    (!finding.kind || (finding.kind !== 'vulnerability' && finding.severity === 'unscored'))
  ) {
    finding.status = 'withdrawn'
  }
}

function review(findings, allowlist, today) {
  requireValue(Array.isArray(allowlist) && validDate(today), 'Invalid allowlist or review date')
  const failures = []
  const entries = new Map()
  for (const entry of allowlist) {
    requireValue(
      record(entry) &&
        [entry.id, entry.package, entry.version, entry.reason].every(text) &&
        Array.isArray(entry.aliases) &&
        entry.aliases.every(text) &&
        scopes.includes(entry.scope) &&
        levels.includes(entry.acceptedSeverity) &&
        validDate(entry.reviewed) &&
        validDate(entry.expires) &&
        entry.reviewed <= today &&
        entry.reviewed < entry.expires,
      `Invalid allowlist entry: ${entry?.id ?? '(no ID)'}`
    )
    requireValue(!entries.has(key(entry)), `Duplicate allowlist entry: ${key(entry)}`)
    entries.set(key(entry), entry)
  }
  const seen = new Set()
  for (const f of findings) {
    if (f.status === 'withdrawn') {
      entries.delete(key(f))
      continue
    }
    const entry = entries.get(key(f))
    if (!entry) {
      if (allowlist.some((e) => e.id === f.id && e.package === f.package))
        failures.push(`Installed version changed: ${label(f)}`)
      if (
        f.severity === 'unscored' ||
        (f.scope.startsWith('shipped') && levels.indexOf(f.severity) >= levels.indexOf('high'))
      ) {
        failures.push(`Unaccepted ${label(f)}`)
      }
      f.status = 'not allowlisted'
      continue
    }
    seen.add(key(f))
    const changed = []
    if (entry.scope !== f.scope) changed.push('scope')
    if (JSON.stringify(entry.aliases.toSorted()) !== JSON.stringify(f.aliases.toSorted()))
      changed.push('aliases')
    if (
      levels.indexOf(f.severity) > levels.indexOf(entry.acceptedSeverity) ||
      (f.severity === 'unscored' && entry.acceptedSeverity !== 'unscored')
    )
      changed.push('severity')
    if (changed.length)
      failures.push(
        `Review ${changed.join(', ')}: ${label(f)}; accepted ${entry.acceptedSeverity}, ${entry.scope}`
      )
    f.status =
      changed.length || entry.expires <= today
        ? 'review required'
        : `accepted until ${entry.expires}`
  }
  for (const [k, entry] of entries) {
    if (entry.expires <= today) failures.push(`Expired ${entry.expires}: ${k}`)
    if (!seen.has(k)) failures.push(`Stale allowlist entry: ${k}`)
  }
  return failures
}

export function report(input) {
  try {
    const findings = collect(input)
    for (const f of findings) applyGhsa(f, input.ghsa)
    return { findings, failures: review(findings, input.allowlist, input.today) }
  } catch (error) {
    return { findings: [], failures: [error.message] }
  }
}

export function evaluate(input) {
  return report(input).failures
}

function command(program, args, cwd, audit = false) {
  const { stdout, stderr, status, error } = spawnSync(program, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CARGO_TERM_COLOR: 'never', FORCE_COLOR: '0', NO_COLOR: '1' },
    timeout: 300_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (error) throw error
  requireValue(
    status === 0 || (audit && status === 1 && stdout.trim()),
    `${program} ${args.join(' ')} failed (${status}): ${stderr.trim()}`
  )
  if (program === 'cargo' && args[0] === 'audit') {
    // 0.22 can return a complete-looking report even when the yanked-crate query failed.
    const sourceError = stderr.match(
      /couldn't (?:update|open) crates\.io index[^\n]*|couldn't check if the package is yanked[^\n]*/i
    )
    requireValue(!sourceError, `Incomplete crates.io audit: ${sourceError?.[0]}`)
    if (args.includes('terminal')) {
      requireValue(
        /Fetching\s+advisory database/.test(stderr) && /Updating\s+crates\.io index/.test(stderr),
        'cargo audit did not refresh both the RustSec database and the crates.io index'
      )
    }
  }
  return stdout
}

function auditJson(program, args, cwd) {
  const output = command(program, args, cwd, true)
  try {
    return JSON.parse(output)
  } catch {
    throw new Error(`${program} ${args.join(' ')} returned invalid JSON`)
  }
}

function repositoriesFor(audit, alias) {
  const repositories = new Set()
  for (const rows of [audit.vulnerabilities.list, ...Object.values(audit.warnings)]) {
    for (const { advisory } of rows) {
      if (!advisory?.aliases?.includes(alias)) continue
      for (const url of [advisory.url, ...(advisory.references ?? [])]) {
        const repository = githubRepository.exec(url)?.[1]
        if (repository) repositories.add(repository)
      }
    }
  }
  return repositories
}

function githubRequest(path, authenticated = true) {
  const token = authenticated && (process.env.GH_TOKEN || process.env.GITHUB_TOKEN)
  return fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  })
}

async function advisoryJson(res, alias, path) {
  if (!res.ok) {
    const detail = await res
      .json()
      .then((body) => (text(body?.message) ? `: ${body.message}` : ''))
      .catch(() => '')
    throw new Error(
      `GHSA ${alias}: HTTP ${res.status} for ${path}${detail}${[401, 403, 429].includes(res.status) ? ' (rate limit or access denied; check GH_TOKEN)' : ''}`
    )
  }
  return res.json()
}

// Both advisory endpoints are public. A workflow token without advisory permission gets 403
// ("Resource not accessible by integration") where an anonymous request succeeds, so retry
// exactly that status anonymously. Any other failure, including an anonymous 403, still throws.
async function fetchPublic(request, path) {
  const response = await request(path, true)
  return response.status === 403 ? request(path, false) : response
}

export async function lookup(alias, audit, request = githubRequest) {
  requireValue(ghsaId.test(alias), `Invalid GHSA ID: ${alias}`)
  const globalPath = `/advisories/${alias}`
  const global = await fetchPublic(request, globalPath)
  // A published repository advisory need not appear in GitHub's global database.
  if (global.status === 404) {
    for (const repository of repositoriesFor(audit, alias)) {
      const path = `/repos/${repository}/security-advisories/${alias}`
      const response = await fetchPublic(request, path)
      if (response.status === 404) continue
      const advisory = await advisoryJson(response, alias, path)
      requireValue(
        advisory?.state === 'published' || advisory?.state === 'withdrawn',
        `Invalid repository advisory state: ${alias}`
      )
      return advisory
    }
  }
  return advisoryJson(global, alias, globalPath)
}

async function run(allowlistFile) {
  const allowlist = JSON.parse(readFileSync(allowlistFile, 'utf8'))
  const npm = (flag) =>
    auditJson('pnpm', ['audit', '--json', '--color=never', flag, '--audit-level', 'info'], root)
  const npmProd = npm('--prod'),
    npmDev = npm('--dev')
  // JSON/SARIF mode hides index-open errors. Fetch once with diagnostics visible, then read
  // both machine-readable formats from that same freshly populated advisory DB and index.
  command('cargo', ['audit', '--format', 'terminal', '--color', 'never'], rustDir, true)
  const cargoAudit = auditJson('cargo', ['audit', '--json', '--no-fetch'], rustDir)
  const sarif = auditJson('cargo', ['audit', '--no-fetch', '--format', 'sarif'], rustDir)
  const rules = sarif.runs?.[0]?.tool?.driver?.rules
  requireValue(Array.isArray(rules), 'Invalid cargo audit SARIF rules')
  cargoAudit.scores = Object.fromEntries(
    rules.flatMap((rule) => {
      const score = rule.properties?.['security-severity']
      return score === undefined
        ? []
        : [[rule.id, /^\d+(\.\d+)?$/.test(score) ? Number(score) : NaN]]
    })
  )
  const graphs = Object.fromEntries(
    targets.map((target) => [
      target,
      command(
        'cargo',
        [
          'tree',
          '--locked',
          '--target',
          target,
          '-e',
          'normal',
          '--prefix',
          'none',
          '--format',
          '{p}',
        ],
        rustDir
      ),
    ])
  )
  const input = {
    allowlist,
    npmProd,
    npmDev,
    cargoAudit,
    graphs,
    today: new Date().toISOString().slice(0, 10),
    ghsa: {},
  }
  const aliases = new Set(
    collect(input)
      .flatMap((f) => f.aliases)
      .filter((a) => a.startsWith('GHSA-'))
  )
  for (const alias of aliases) input.ghsa[alias] = await lookup(alias, cargoAudit)
  return report(input)
}

async function main() {
  const { values } = parseArgs({
    options: {
      json: { type: 'boolean' },
      'self-check': { type: 'boolean' },
      allowlist: { type: 'string', default: resolve(root, '.github/advisory-allowlist.json') },
    },
  })
  if (values['self-check']) {
    console.log('Advisory gate rules v1')
    return
  }
  const result = await run(values.allowlist).catch((error) => ({
    findings: [],
    failures: [error.message],
  }))
  if (values.json) console.log(JSON.stringify(result, null, 2))
  else {
    for (const f of result.findings) console.log(`${label(f)}: ${f.status}`)
    for (const failure of result.failures) console.error(`FAIL: ${failure}`)
    console.log(`${result.findings.length} findings; ${result.failures.length} failures`)
  }
  process.exitCode = result.failures.length ? 1 : 0
}

if (isDirectExecution(import.meta.url)) await main()
