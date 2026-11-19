// @vitest-environment node
import { describe, expect, it } from 'vitest'

import {
  BRIDGE_ALLOWED_ORIGIN,
  BRIDGE_HEADER_NAME,
  createHostedHostPolicy,
  getBridgeToken,
  safePath,
  validateBridgePreflight,
  validateBridgeRequest,
  validateHostedHost,
  validateHostedOrigin,
  type HostedHostPolicy,
} from '../../scripts/data-server-security.mjs'

type HostedRequest = { method?: string; headers: Record<string, string> }

const loopbackOnly = createHostedHostPolicy({ port: 8480 })
const tailnetAllowed = createHostedHostPolicy({
  port: 8480,
  allowedHosts: ' Shikin.Tailnet.ts.net , pinned.example:9443',
})

function createRequest(headers: Record<string, string> = {}) {
  return { headers }
}

// Mirrors the runtime order: Host gate first, then Origin against the validated hosts.
function hostedError(req: HostedRequest, policy: HostedHostPolicy) {
  const { error, hosts } = validateHostedHost(req, policy)
  return error ?? validateHostedOrigin(req, hosts)
}

function hostError(host: string, policy: HostedHostPolicy) {
  return validateHostedHost(createRequest({ host }), policy).error
}

describe('data server security helpers', () => {
  it('confines paths using path.relative instead of prefix matching', () => {
    expect(safePath('/tmp/shikin/data', 'notebook/entry.md')).toBe(
      '/tmp/shikin/data/notebook/entry.md'
    )
    expect(() => safePath('/tmp/shikin/data', '../data-evil/secrets.txt')).toThrow(
      'Path traversal detected'
    )
    expect(() => safePath('/tmp/shikin/data', '/etc/passwd')).toThrow('Path traversal detected')
  })

  it('accepts only the expected bridge request origin and header', () => {
    const token = 'test-bridge-token'

    expect(getBridgeToken({ SHIKIN_DATA_SERVER_BRIDGE_TOKEN: token })).toBe(token)
    expect(
      validateBridgeRequest(
        createRequest({
          origin: BRIDGE_ALLOWED_ORIGIN,
          [BRIDGE_HEADER_NAME]: token,
        }),
        token
      )
    ).toBeNull()

    expect(validateBridgeRequest(createRequest({ origin: BRIDGE_ALLOWED_ORIGIN }), token)).toBe(
      'Missing or invalid bridge header'
    )
    expect(
      validateBridgeRequest(
        createRequest({
          origin: 'http://evil.example',
          [BRIDGE_HEADER_NAME]: token,
        }),
        token
      )
    ).toContain('Forbidden origin')
  })

  it('requires a matching origin for hosted mutations while permitting origin-less reads', () => {
    expect(
      hostedError(
        createRequest({
          host: 'shikin.tailnet.ts.net',
          origin: 'https://shikin.tailnet.ts.net',
        }),
        tailnetAllowed
      )
    ).toBeNull()
    expect(
      hostedError(
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:8480',
            origin: 'https://shikin.tailnet.ts.net',
            'x-forwarded-host': 'shikin.tailnet.ts.net',
          },
        },
        tailnetAllowed
      )
    ).toBeNull()
    expect(
      hostedError({ method: 'GET', headers: { host: '127.0.0.1:8480' } }, loopbackOnly)
    ).toBeNull()
    expect(hostedError({ method: 'POST', headers: { host: '127.0.0.1:8480' } }, loopbackOnly)).toBe(
      'Missing Origin header for hosted mutation request'
    )
    expect(
      hostedError(
        {
          method: 'GET',
          headers: { host: '127.0.0.1:8480', origin: 'https://wrong-origin.example' },
        },
        loopbackOnly
      )
    ).toContain('Forbidden origin')
  })

  it('accepts loopback host names only on the server port', () => {
    for (const host of ['127.0.0.1:8480', 'localhost:8480', 'LOCALHOST:8480', '[::1]:8480']) {
      expect(hostError(host, loopbackOnly), host).toBeNull()
    }

    for (const host of [
      'evil.example:8480',
      'localhost:9999',
      'localhost',
      '127.0.0.1',
      'localhost:08480',
      'localhost:',
      'localhost.',
      'localhost.:8480',
      '[::ffff:127.0.0.1]:8480',
      '127.0.0.1.evil.example:8480',
      'localhost.evil.example:8480',
      '127.1:8480',
      '2130706433:8480',
      'evil.example:8480@127.0.0.1:8480',
      'shikin.tailnet.ts.net',
      '',
    ]) {
      expect(hostError(host, loopbackOnly), host).not.toBeNull()
    }
    expect(validateHostedHost(createRequest(), loopbackOnly).error).toBe('Missing Host header')
    expect(hostError('evil.example:8480', loopbackOnly)).toBe(
      'Forbidden host "evil.example:8480". Hosted access accepts localhost on port 8480 and hosts listed in SHIKIN_WEB_ALLOWED_HOSTS.'
    )

    // Listing a loopback name does not open other ports on it.
    const loopbackListed = createHostedHostPolicy({ port: 8480, allowedHosts: 'localhost' })
    expect(hostError('localhost:9999', loopbackListed)).toContain('Forbidden host')

    // The server speaks plain HTTP, so a port-less loopback Host means port 80.
    const portEighty = createHostedHostPolicy({ port: 80 })
    expect(hostError('localhost', portEighty)).toBeNull()
    expect(hostError('localhost:80', portEighty)).toBeNull()
    expect(hostError('localhost', loopbackOnly)).toContain('Forbidden host')
  })

  it('matches allowed hosts by name and port, treating a port-less Host as 80 or 443', () => {
    const policy = createHostedHostPolicy({
      port: 8480,
      allowedHosts: 'any.example, tls.example:443, plain.example:80, pinned.example:8480',
    })

    expect(hostError('any.example', policy)).toBeNull()
    expect(hostError('any.example:8443', policy)).toBeNull()

    expect(hostError('tls.example', policy)).toBeNull()
    expect(hostError('tls.example:443', policy)).toBeNull()
    expect(hostError('tls.example:8443', policy)).toContain('Forbidden host')

    expect(hostError('plain.example', policy)).toBeNull()

    expect(hostError('pinned.example:8480', policy)).toBeNull()
    expect(hostError('pinned.example', policy)).toContain('Forbidden host')
    expect(hostError('pinned.example:9443', policy)).toContain('Forbidden host')

    expect(hostError('shikin.tailnet.ts.net', tailnetAllowed)).toBeNull()
    expect(hostError('shikin.tailnet.ts.net:8443', tailnetAllowed)).toBeNull()
    expect(hostError('pinned.example:9443', tailnetAllowed)).toBeNull()
    expect(hostError('other.tailnet.ts.net', tailnetAllowed)).toContain('Forbidden host')
    expect(hostError('shikin.tailnet.ts.net.', tailnetAllowed)).toContain('Forbidden host')
  })

  it('refuses DNS-rebinding requests whose Origin matches the attacker host', () => {
    expect(
      hostedError(
        {
          method: 'POST',
          headers: { host: 'evil.example:8480', origin: 'http://evil.example:8480' },
        },
        loopbackOnly
      )
    ).toContain('Forbidden host')
    expect(
      hostedError({ method: 'GET', headers: { host: 'evil.example:8480' } }, loopbackOnly)
    ).toContain('Forbidden host')
  })

  it('trusts X-Forwarded-Host only when every forwarded value is allowed', () => {
    expect(
      hostedError(
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:8480',
            origin: 'http://evil.example',
            'x-forwarded-host': 'evil.example',
          },
        },
        loopbackOnly
      )
    ).toBe(
      'Forbidden forwarded host "evil.example". Hosted access accepts localhost on port 8480 and hosts listed in SHIKIN_WEB_ALLOWED_HOSTS.'
    )
    expect(
      validateHostedHost(
        createRequest({
          host: '127.0.0.1:8480',
          'x-forwarded-host': 'shikin.tailnet.ts.net, evil.example',
        }),
        tailnetAllowed
      ).error
    ).toContain('Forbidden forwarded host')
    expect(
      validateHostedHost(
        createRequest({ host: '127.0.0.1:8480', 'x-forwarded-host': '' }),
        tailnetAllowed
      ).error
    ).toContain('Forbidden forwarded host')
    expect(
      validateHostedHost(
        createRequest({
          host: 'SHIKIN.tailnet.ts.net',
          'x-forwarded-host': 'shikin.tailnet.ts.net',
        }),
        tailnetAllowed
      )
    ).toEqual({ error: null, hosts: ['shikin.tailnet.ts.net', 'shikin.tailnet.ts.net'] })
  })

  it('rejects malformed, wildcard or rewritten allowed-host entries at startup', () => {
    for (const allowedHosts of [
      '*',
      '*.ts.net',
      'https://shikin.tailnet.ts.net',
      'a/b',
      'a b',
      '.',
      '..',
      '-',
      'a..b',
      'host.',
      'host:',
      'host:0',
      'host:65536',
      'host:08480',
      '1.2.3',
      '127.1',
      '256.1.1.1',
      'under_score.example',
      '[.]',
      '[:]',
      '[1.2.3]',
    ]) {
      expect(() => createHostedHostPolicy({ port: 8480, allowedHosts }), allowedHosts).toThrow(
        `Invalid SHIKIN_WEB_ALLOWED_HOSTS entry "${allowedHosts}"`
      )
    }
    expect(createHostedHostPolicy({ port: 8480, allowedHosts: ' , ' }).allowedHosts).toEqual([])
    expect(hostError('[::1]:8480', loopbackOnly)).toBeNull()
    expect(hostError('[:]:8480', loopbackOnly)).toContain('Forbidden host')
    expect(
      createHostedHostPolicy({ port: 8480, allowedHosts: '100.64.0.1, [fd7a::1]:443' }).allowedHosts
    ).toEqual([
      { host: '100.64.0.1', hostname: '100.64.0.1', port: null },
      { host: '[fd7a::1]:443', hostname: '[fd7a::1]', port: '443' },
    ])
  })

  it('requires the bridge header during CORS preflight', () => {
    expect(
      validateBridgePreflight(
        createRequest({
          origin: BRIDGE_ALLOWED_ORIGIN,
          'access-control-request-headers': 'content-type, x-shikin-bridge',
        })
      )
    ).toBeNull()

    expect(
      validateBridgePreflight(
        createRequest({
          origin: BRIDGE_ALLOWED_ORIGIN,
          'access-control-request-headers': 'content-type',
        })
      )
    ).toBe('Missing required bridge preflight header')
  })
})
