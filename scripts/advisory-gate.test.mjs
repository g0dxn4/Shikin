// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { symlinkSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { evaluate, lookup, report } from './advisory-gate.mjs'

const linux = 'x86_64-unknown-linux-gnu'
const alias = 'GHSA-jh2m-fhpj-3vr7'
const id = 'RUSTSEC-2026-0486'

function inputs() {
  const npm = () => ({
    metadata: { vulnerabilities: { low: 0, moderate: 0, high: 0, critical: 0, info: 0 } },
    advisories: {},
  })
  return {
    npmProd: npm(),
    npmDev: npm(),
    ghsa: { [alias]: { ghsa_id: alias, severity: 'medium' } },
    graphs: Object.fromEntries(
      [linux, 'x86_64-pc-windows-msvc', 'aarch64-apple-darwin', 'x86_64-apple-darwin'].map(
        (target) => [target, 'shikin v1.2.1 (/checkout/src-tauri)\n']
      )
    ),
    cargoAudit: { vulnerabilities: { count: 0, list: [] }, warnings: {}, scores: {} },
    allowlist: [],
    today: '2026-11-19',
  }
}

function rust(input, { shipped = true, warning = false, score = 5, aliases = [alias] } = {}) {
  const row = {
    advisory: {
      id,
      aliases,
      cvss: score === null ? null : 'CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:H/I:N/A:N',
    },
    package: { name: 'rustix', version: '1.1.4' },
  }
  if (warning) input.cargoAudit.warnings.unsound = [row]
  else input.cargoAudit.vulnerabilities = { count: 1, list: [row] }
  if (score !== null) input.cargoAudit.scores[id] = score
  if (shipped) input.graphs[linux] += 'rustix v1.1.4\n'
}

function approval(overrides = {}) {
  return {
    id,
    aliases: [alias],
    package: 'rustix',
    version: '1.1.4',
    scope: 'shipped-linux',
    acceptedSeverity: 'medium',
    reason: 'Reviewed Linux dependency.',
    reviewed: '2026-11-18',
    expires: '2027-02-16',
    ...overrides,
  }
}

function npmHigh(report) {
  report.metadata.vulnerabilities.high = 1
  report.advisories['123'] = {
    id: 123,
    module_name: 'example',
    findings: [{ version: '1.2.3' }],
    severity: 'high',
  }
}

function messages(input) {
  return evaluate(input).join('\n')
}

describe('advisory policy', () => {
  it('blocks a high shipped npm finding even if dev also reports it', () => {
    const input = inputs()
    npmHigh(input.npmProd)
    npmHigh(input.npmDev)
    expect(messages(input)).toMatch(/123.*example@1\.2\.3.*high.*shipped/)
  })
  it('reports a dev-only high as nonblocking', () => {
    const input = inputs()
    npmHigh(input.npmDev)
    expect(report(input)).toMatchObject({
      findings: [{ id: '123', severity: 'high', scope: 'dev-only', status: 'not allowlisted' }],
      failures: [],
    })
  })
  it('requires review of unscored vulnerabilities even when lock-only', () => {
    const input = inputs()
    rust(input, { shipped: false, score: null, aliases: [] })
    expect(messages(input)).toMatch(/unscored.*lock-only/)
  })
  it.each([false, true])('uses a higher GHSA even when warning=%s', (warning) => {
    const input = inputs()
    rust(input, { warning, score: warning ? null : 5 })
    input.ghsa[alias].severity = 'high'
    expect(messages(input)).toMatch(/high.*shipped-linux/)
  })
  it('also keeps a higher RustSec score', () => {
    const input = inputs()
    rust(input, { score: 9.1 })
    expect(messages(input)).toMatch(/critical.*shipped-linux/)
  })

  it('does not block on a confirmed withdrawal of an npm advisory', () => {
    const input = inputs()
    npmHigh(input.npmProd)
    input.npmProd.advisories['123'].github_advisory_id = alias
    input.ghsa[alias].withdrawn_at = '2026-11-19T00:00:00Z'
    input.allowlist = [
      approval({
        id: '123',
        package: 'example',
        version: '1.2.3',
        scope: 'shipped',
        acceptedSeverity: 'high',
        expires: input.today,
      }),
    ]
    expect(report(input)).toMatchObject({
      findings: [{ id: '123', status: 'withdrawn' }],
      failures: [],
    })
  })

  it('still requires review for an independent RustSec vulnerability after GHSA withdrawal', () => {
    const input = inputs()
    rust(input, { score: null })
    input.ghsa[alias] = { ghsa_id: alias, severity: 'critical', state: 'withdrawn' }
    expect(messages(input)).toMatch(/Unaccepted.*unscored.*shipped-linux/)
  })
  it('accepts an exact, reviewed medium', () => {
    const input = inputs()
    rust(input)
    input.allowlist = [approval()]
    expect(evaluate(input)).toEqual([])
  })
  it('expires on the stated UTC date', () => {
    const input = inputs()
    rust(input)
    input.allowlist = [approval({ expires: input.today })]
    expect(messages(input)).toMatch(/expired/i)
  })
  it('rejects an approval when the advisory disappears', () => {
    const input = inputs()
    input.allowlist = [approval()]
    expect(messages(input)).toMatch(/stale/i)
  })
  it.each([
    [{ version: '1.1.3' }, /version/i],
    [{ acceptedSeverity: 'low' }, /severity/i],
    [{ acceptedSeverity: 'unscored' }, /severity/i],
    [{ scope: 'lock-only' }, /scope/i],
    [{ aliases: [] }, /aliases/i],
  ])('requires fresh review after drift: %j', (override, expected) => {
    const input = inputs()
    rust(input)
    input.allowlist = [approval(override)]
    expect(messages(input)).toMatch(expected)
  })
  it('does not pass an unavailable GHSA even with a matching approval', () => {
    const input = inputs()
    rust(input)
    delete input.ghsa[alias]
    input.allowlist = [approval()]
    expect(messages(input)).toContain(alias)
  })
  it('does not silently interpret invalid audit JSON as a clean report', () => {
    const input = inputs()
    input.npmProd = '<html>bad gateway</html>'
    expect(messages(input)).toMatch(/npm prod/i)
  })
  it('refuses incomplete registry, RustSec and release graph reports', () => {
    const input = inputs()
    input.npmProd.metadata.vulnerabilities.high = 1
    expect(messages(input)).toMatch(/npm prod/i)
    input.npmProd = inputs().npmProd
    delete input.cargoAudit.warnings
    expect(messages(input)).toMatch(/warnings/i)
    input.cargoAudit = inputs().cargoAudit
    delete input.graphs[linux]
    expect(messages(input)).toContain(linux)
  })

  it('includes a dependency marked as a colored duplicate in the release graph', () => {
    const input = inputs()
    rust(input, { shipped: false })
    input.cargoAudit.vulnerabilities.list[0].package = { name: 'proc-macro2', version: '1.0.106' }
    input.graphs[linux] += 'proc-macro2 v1.0.106 \x1b[33m\x1b[2m(*)\x1b[39m\x1b[22m\n'

    expect(report(input).findings).toMatchObject([
      { package: 'proc-macro2', scope: 'shipped-linux', targets: [linux] },
    ])
  })

  it('rejects malformed release graph rows even when colored', () => {
    const input = inputs()
    input.graphs[linux] += 'proc-macro2 v1.0.106 \x1b[33munexpected text\x1b[39m\n'

    expect(messages(input)).toContain(`Invalid cargo tree row (${linux}):`)
  })
})

describe('GitHub advisory lookup', () => {
  const upstreamAlias = 'GHSA-hrj5-67jp-wqp9'

  function upstreamFinding() {
    const input = inputs()
    rust(input, { aliases: [upstreamAlias], score: null })
    input.cargoAudit.vulnerabilities.list[0].advisory.url =
      'https://github.com/servo/rust-url/pull/1186'
    return input
  }

  it('uses the linked repository advisory when the global GitHub entry is missing', async () => {
    const input = upstreamFinding()
    input.ghsa[upstreamAlias] = await lookup(upstreamAlias, input.cargoAudit, (path) =>
      path === `/repos/servo/rust-url/security-advisories/${upstreamAlias}`
        ? Response.json({ ghsa_id: upstreamAlias, severity: 'high', state: 'published' })
        : new Response(null, { status: 404 })
    )
    expect(messages(input)).toMatch(/Unaccepted.*high.*shipped-linux/)
  })

  it('fails closed when neither endpoint has confirmed the advisory', async () => {
    const { cargoAudit } = upstreamFinding()
    await expect(
      lookup(upstreamAlias, cargoAudit, () => new Response(null, { status: 404 }))
    ).rejects.toThrow(`GHSA ${upstreamAlias}: HTTP 404`)
  })

  it('retries a token-denied repository advisory anonymously', async () => {
    const { cargoAudit } = upstreamFinding()
    const calls = []
    const advisory = await lookup(upstreamAlias, cargoAudit, (path, authenticated) => {
      calls.push([path, authenticated])
      if (path.startsWith('/repos/') && authenticated) {
        return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
      }
      return path.startsWith('/repos/')
        ? Response.json({ ghsa_id: upstreamAlias, severity: 'medium', state: 'published' })
        : new Response(null, { status: 404 })
    })
    expect(advisory.state).toBe('published')
    expect(calls).toEqual([
      [`/advisories/${upstreamAlias}`, true],
      [`/repos/servo/rust-url/security-advisories/${upstreamAlias}`, true],
      [`/repos/servo/rust-url/security-advisories/${upstreamAlias}`, false],
    ])
  })

  it('fails with the endpoint and GitHub message when anonymous access is also denied', async () => {
    const { cargoAudit } = upstreamFinding()
    await expect(
      lookup(upstreamAlias, cargoAudit, (path) =>
        path.startsWith('/repos/')
          ? Response.json({ message: 'API rate limit exceeded' }, { status: 403 })
          : new Response(null, { status: 404 })
      )
    ).rejects.toThrow(
      `GHSA ${upstreamAlias}: HTTP 403 for /repos/servo/rust-url/security-advisories/${upstreamAlias}: API rate limit exceeded`
    )
  })

  it('does not mask an invalid token or a server error', async () => {
    const { cargoAudit } = upstreamFinding()
    for (const status of [401, 500]) {
      await expect(
        lookup(upstreamAlias, cargoAudit, () => new Response(null, { status }))
      ).rejects.toThrow(`HTTP ${status}`)
    }
  })
})

describe('advisory CLI (offline)', () => {
  const script = fileURLToPath(new URL('./advisory-gate.mjs', import.meta.url))
  const invoke = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

  it('prints the rules version when executed directly', () => {
    const { stdout, status } = invoke('--self-check')
    expect(status).toBe(0)
    expect(stdout.trim()).toMatch(/^Advisory gate rules v\d+$/)
  })

  it('runs through a symlinked checkout and a relative entry path', () => {
    const checkout = dirname(dirname(script))
    const linked = join(process.env.HOME, 'linked-checkout')
    symlinkSync(checkout, linked, 'junction')
    for (const entry of [
      join(linked, 'scripts', 'advisory-gate.mjs'),
      relative(checkout, script),
    ]) {
      const { status, stdout } = spawnSync(process.execPath, [entry, '--self-check'], {
        cwd: checkout,
        encoding: 'utf8',
      })
      expect(status).toBe(0)
      expect(stdout.trim()).toMatch(/^Advisory gate rules v\d+$/)
    }
  })

  it('does not run main on import', () => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `await import(${JSON.stringify(pathToFileURL(script).href)})`,
        '--',
        'importer.mjs',
        '--self-check',
      ],
      { encoding: 'utf8' }
    )
    expect(status).toBe(0)
    expect(stdout).toBe('')
    expect(stderr).toBe('')
  })

  it('rejects unknown flags', () => {
    const { stderr, status } = invoke('--unknown-flag')
    expect(status).toBe(1)
    expect(stderr).toContain('--unknown-flag')
  })

  it('fails before auditing if the allowlist is missing', () => {
    const missing = join(process.env.HOME, 'missing-allowlist.json')
    const { stdout, status } = invoke('--json', '--allowlist', missing)
    expect(status).toBe(1)
    expect(JSON.parse(stdout).failures).toEqual([expect.stringContaining(missing)])
  })
})
