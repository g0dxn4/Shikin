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
  validateHostedRequest,
} from '../../scripts/data-server-security.mjs'

const loopbackOnly = createHostedHostPolicy({ port: 8480 })
const tailnetAllowed = createHostedHostPolicy({
  port: 8480,
  allowedHosts: ' Shikin.Tailnet.ts.net , pinned.example:9443',
})

function createRequest(headers: Record<string, string> = {}) {
  return { headers }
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
      validateHostedRequest(
        createRequest({
          host: 'shikin.tailnet.ts.net',
          origin: 'https://shikin.tailnet.ts.net',
        }),
        tailnetAllowed
      )
    ).toBeNull()
    expect(
      validateHostedRequest(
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
      validateHostedRequest({ method: 'GET', headers: { host: '127.0.0.1:8480' } }, loopbackOnly)
    ).toBeNull()
    expect(
      validateHostedRequest({ method: 'POST', headers: { host: '127.0.0.1:8480' } }, loopbackOnly)
    ).toBe('Missing Origin header for hosted mutation request')
    expect(
      validateHostedRequest(
        {
          method: 'GET',
          headers: { host: '127.0.0.1:8480', origin: 'https://wrong-origin.example' },
        },
        loopbackOnly
      )
    ).toContain('Forbidden origin')
  })

  it('accepts only loopback hosts on the server port unless more hosts are allowed', () => {
    for (const host of ['127.0.0.1:8480', 'localhost:8480', 'LOCALHOST:8480', '[::1]:8480']) {
      expect(validateHostedHost(createRequest({ host }), loopbackOnly)).toBeNull()
    }

    for (const host of [
      'evil.example:8480',
      'localhost:9999',
      'localhost',
      '127.0.0.1',
      'shikin.tailnet.ts.net',
      'localhost.evil.example:8480',
      'evil.example:8480@127.0.0.1:8480',
      '',
    ]) {
      expect(validateHostedHost(createRequest({ host }), loopbackOnly), host).not.toBeNull()
    }
    expect(validateHostedHost(createRequest(), loopbackOnly)).toBe('Missing Host header')
    expect(validateHostedHost(createRequest({ host: 'evil.example:8480' }), loopbackOnly)).toBe(
      'Forbidden host "evil.example:8480". Hosted access accepts localhost on port 8480 and hosts listed in SHIKIN_WEB_ALLOWED_HOSTS.'
    )

    expect(
      validateHostedHost(createRequest({ host: 'shikin.tailnet.ts.net' }), tailnetAllowed)
    ).toBeNull()
    expect(
      validateHostedHost(createRequest({ host: 'shikin.tailnet.ts.net:8443' }), tailnetAllowed)
    ).toBeNull()
    expect(
      validateHostedHost(createRequest({ host: 'pinned.example:9443' }), tailnetAllowed)
    ).toBeNull()
    expect(
      validateHostedHost(createRequest({ host: 'pinned.example:8480' }), tailnetAllowed)
    ).toContain('Forbidden host')
    expect(
      validateHostedHost(createRequest({ host: 'other.tailnet.ts.net' }), tailnetAllowed)
    ).toContain('Forbidden host')
  })

  it('refuses DNS-rebinding requests whose Origin matches the attacker host', () => {
    expect(
      validateHostedRequest(
        {
          method: 'POST',
          headers: { host: 'evil.example:8480', origin: 'http://evil.example:8480' },
        },
        loopbackOnly
      )
    ).toContain('Forbidden host')
    expect(
      validateHostedRequest({ method: 'GET', headers: { host: 'evil.example:8480' } }, loopbackOnly)
    ).toContain('Forbidden host')
  })

  it('trusts X-Forwarded-Host only when every forwarded value is allowed', () => {
    expect(
      validateHostedRequest(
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
      )
    ).toContain('Forbidden forwarded host')
    expect(
      validateHostedHost(
        createRequest({ host: '127.0.0.1:8480', 'x-forwarded-host': '' }),
        tailnetAllowed
      )
    ).toContain('Forbidden forwarded host')
  })

  it('rejects malformed or wildcard allowed-host entries at startup', () => {
    for (const allowedHosts of ['*', '*.ts.net', 'https://shikin.tailnet.ts.net', 'a/b', 'a b']) {
      expect(() => createHostedHostPolicy({ port: 8480, allowedHosts }), allowedHosts).toThrow(
        'Invalid SHIKIN_WEB_ALLOWED_HOSTS entry'
      )
    }
    expect(createHostedHostPolicy({ port: 8480, allowedHosts: ' , ' }).allowedHosts).toEqual([])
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
