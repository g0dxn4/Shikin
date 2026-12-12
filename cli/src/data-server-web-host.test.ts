// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let serverUrl = 'http://127.0.0.1:8480'
let serverProcess: ChildProcessWithoutNullStreams | null = null
let tempHomeDir = ''
let tempDataHomeDir = ''
let tempWebRoot = ''
let serverOutput = ''

const ALLOWED_TAILNET_HOST = 'shikin.tailnet.ts.net'

// fetch() cannot send an arbitrary Host header, so host-shaped cases use node:http.
async function hostedRequest(
  path: string,
  {
    method = 'GET',
    headers = {},
    body,
  }: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; body: string }> {
  const { port } = new URL(serverUrl)
  // The CLI targets ES2022, before Promise.withResolvers is available.
  return new Promise((resolveResponse, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        text += chunk
      })
      res.on('end', () => resolveResponse({ status: res.statusCode ?? 0, body: text }))
    })
    req.once('error', reject)
    req.end(body)
  })
}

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

async function waitForServerReady(processRef: ChildProcessWithoutNullStreams): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (processRef.exitCode !== null) {
      throw new Error(`hosted data-server exited early with code ${processRef.exitCode}`)
    }

    try {
      if ((await fetch(`${serverUrl}/api/store`)).ok) return
    } catch {
      // Server is still starting.
    }
    await delay(100)
  }

  throw new Error('Timed out waiting for hosted data-server to start')
}

async function stopServer(processRef: ChildProcessWithoutNullStreams): Promise<void> {
  if (processRef.exitCode !== null) return

  processRef.kill('SIGTERM')
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit) => processRef.once('exit', (code, signal) => resolveExit({ code, signal }))
  )
  expect(result).toEqual({ code: 0, signal: null })
}

beforeAll(async () => {
  const port = await getFreePort()
  serverUrl = `http://127.0.0.1:${port}`
  tempHomeDir = mkdtempSync(join(tmpdir(), 'shikin-hosted-web-test-'))
  tempDataHomeDir = join(tempHomeDir, 'xdg-data-home')
  tempWebRoot = join(tempHomeDir, 'web')
  mkdirSync(join(tempWebRoot, 'assets'), { recursive: true })
  writeFileSync(
    join(tempWebRoot, 'index.html'),
    '<!doctype html><html><body><div id="root">Hosted Shikin</div><script src="/assets/app-abc12345.js"></script></body></html>'
  )
  writeFileSync(join(tempWebRoot, 'assets', 'app-abc12345.js'), 'console.log("hosted")')
  writeFileSync(join(tempWebRoot, 'assets', 'app.css'), 'body { color: black; }')

  serverProcess = spawn('node', [resolve(process.cwd(), 'scripts/data-server.mjs')], {
    env: {
      ...process.env,
      HOME: tempHomeDir,
      XDG_DATA_HOME: tempDataHomeDir,
      SHIKIN_DATA_SERVER_PORT: String(port),
      SHIKIN_WEB_HOSTED: '1',
      SHIKIN_WEB_STATIC_ROOT: tempWebRoot,
      SHIKIN_WEB_ALLOWED_HOSTS: ALLOWED_TAILNET_HOST,
    },
    stdio: 'pipe',
  })
  serverProcess.stdout.setEncoding('utf8')
  serverProcess.stdout.on('data', (chunk) => {
    serverOutput += chunk
  })

  await waitForServerReady(serverProcess)
}, 30_000)

afterAll(async () => {
  if (serverProcess) await stopServer(serverProcess)
  if (tempDataHomeDir) {
    expect(existsSync(join(tempDataHomeDir, 'com.asf.shikin', '.shikin-web.pid'))).toBe(false)
  }
  if (tempHomeDir) rmSync(tempHomeDir, { recursive: true, force: true })
})

describe('hosted data-server', () => {
  it('publishes the hosted PID before checking for restore and before opening the ledger', () => {
    const startupHome = mkdtempSync(join(tempHomeDir, 'startup-race-'))
    const dataHome = join(startupHome, 'data')
    const root = join(dataHome, 'com.asf.shikin')
    const marker = join(root, '.shikin-web.pid')
    const lock = join(root, 'shikin.db.restore.lock')
    const runtime = new URL('../../scripts/data-server-runtime.mjs', import.meta.url).href
    const probe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          import fs from 'node:fs'
          import { syncBuiltinESMExports } from 'node:module'
          const open = fs.openSync
          fs.openSync = (path, flags, ...args) => {
            const fd = open(path, flags, ...args)
            if (path === ${JSON.stringify(marker)} && flags === 'wx') {
              fs.writeFileSync(${JSON.stringify(lock)}, '')
            }
            return fd
          }
          syncBuiltinESMExports()
          const { startDataServer } = await import(${JSON.stringify(runtime)})
          try {
            startDataServer({
              port: 0,
              hostedMode: true,
              staticRoot: ${JSON.stringify(tempWebRoot)},
              storageEnvironment: process.env,
            })
            process.exit(2)
          } catch (error) {
            console.error(error.message)
            process.exitCode = 1
          }
        `,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: startupHome, XDG_DATA_HOME: dataHome },
      }
    )
    expect(probe.status).toBe(1)
    expect(probe.stderr).toContain('A database restore is in progress')
    expect(existsSync(marker)).toBe(false)
    expect(existsSync(lock)).toBe(true)
    expect(existsSync(join(root, 'shikin.db'))).toBe(false)
  })

  it('does not start with an empty ledger when primary legacy promotion fails', () => {
    const startupHome = mkdtempSync(join(tempHomeDir, 'startup-migration-'))
    const appDataDir = join(startupHome, '.local', 'share', 'com.asf.shikin')
    const config = join(startupHome, '.config', 'com.asf.shikin')
    const legacy = join(config, 'shikin.db')
    mkdirSync(config, { recursive: true })
    writeFileSync(legacy, 'legacy ledger')
    const runtime = new URL('../../scripts/data-server-runtime.mjs', import.meta.url).href
    const probe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          import fs from 'node:fs'
          import { syncBuiltinESMExports } from 'node:module'
          const open = fs.openSync
          const sync = fs.fsyncSync
          let stagedFile
          fs.openSync = (path, ...args) => {
            const fd = open(path, ...args)
            if (String(path).includes('.shikin-legacy-')) stagedFile = fd
            return fd
          }
          fs.fsyncSync = (fd) => {
            if (fd === stagedFile) throw new Error('legacy file sync failed')
            sync(fd)
          }
          syncBuiltinESMExports()
          const { startDataServer } = await import(${JSON.stringify(runtime)})
          startDataServer({
            port: 0,
            hostedMode: true,
            staticRoot: ${JSON.stringify(tempWebRoot)},
            storageEnvironment: process.env,
          })
          process.exit(2)
        `,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: startupHome,
          XDG_DATA_HOME: '',
          XDG_CONFIG_HOME: '',
        },
      }
    )

    expect(probe.status).toBe(1)
    expect(probe.stderr).toContain('legacy file sync failed')
    expect(existsSync(join(appDataDir, 'shikin.db'))).toBe(false)
    expect(existsSync(join(appDataDir, '.shikin-web.pid'))).toBe(false)
    expect(readFileSync(legacy, 'utf8')).toBe('legacy ledger')
  })

  function probeAbandonedCleanup(reapContents: string, locale?: string) {
    const startupHome = mkdtempSync(join(tempHomeDir, 'startup-reap-'))
    const dataHome = join(startupHome, 'data')
    const root = join(dataHome, 'com.asf.shikin')
    const marker = join(root, '.shikin-web.pid')
    const reap = `${marker}.reap`
    const restore = join(root, 'shikin.db.restore.lock')
    mkdirSync(root, { recursive: true })
    writeFileSync(marker, JSON.stringify({ pid: 2147483647 }))
    writeFileSync(reap, reapContents)
    writeFileSync(restore, 'existing restore')

    const probe = spawnSync(process.execPath, [resolve(process.cwd(), 'scripts/data-server.mjs')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: startupHome,
        LC_ALL: locale,
        XDG_DATA_HOME: dataHome,
        SHIKIN_WEB_HOSTED: '1',
        SHIKIN_WEB_STATIC_ROOT: tempWebRoot,
      },
    })
    return { probe, root, marker, reap, restore }
  }

  it.each([
    { name: 'live', owner: { pid: process.pid }, recoverable: false },
    { name: 'dead', owner: { pid: 2147483647 }, recoverable: true },
    ...(process.platform === 'linux'
      ? [
          {
            name: 'reused',
            owner: { pid: process.pid, processStartId: 'old-boot:1' },
            recoverable: true,
          },
        ]
      : []),
  ])('handles a $name cleanup owner without touching SQLite', ({ owner, recoverable }) => {
    const { probe, root, marker, reap, restore } = probeAbandonedCleanup(JSON.stringify(owner))

    expect(probe.status).toBe(1)
    expect(probe.stderr).toContain(
      recoverable
        ? 'A database restore is in progress'
        : 'Hosted web access is already running or starting'
    )
    expect(probe.stderr).not.toContain('EEXIST')
    expect(existsSync(reap)).toBe(!recoverable)
    expect(existsSync(marker)).toBe(!recoverable)
    expect(readFileSync(restore, 'utf8')).toBe('existing restore')
    expect(existsSync(join(root, 'shikin.db'))).toBe(false)
  })

  it.each([
    ['en_US.UTF-8', 'Rename only'],
    ['es_MX.UTF-8', 'Cambia el nombre solo de'],
  ])('keeps an ownerless startup marker and gives exact steps in %s', (locale, instruction) => {
    const { probe, root, reap } = probeAbandonedCleanup('', locale)

    expect(probe.status).toBe(1)
    expect(probe.stderr).toContain(instruction)
    expect(probe.stderr).toContain(reap)
    expect(probe.stderr).not.toContain('already running or starting')
    expect(readFileSync(reap, 'utf8')).toBe('')
    expect(existsSync(join(root, 'shikin.db'))).toBe(false)
  })

  it('prints Tailscale Serve and reset guidance without invoking Tailscale', () => {
    expect(serverOutput).toContain(`Allowed hosts besides loopback: ${ALLOWED_TAILNET_HOST}`)
    expect(serverOutput).toContain(`tailscale serve --bg ${serverUrl}`)
    expect(serverOutput).toContain('tailscale serve reset')
  })

  it('refuses to start with a malformed allowed-host list', async () => {
    const invalidProcess = spawn('node', [resolve(process.cwd(), 'scripts/data-server.mjs')], {
      env: {
        ...process.env,
        HOME: tempHomeDir,
        XDG_DATA_HOME: tempDataHomeDir,
        SHIKIN_DATA_SERVER_PORT: String(await getFreePort()),
        SHIKIN_WEB_HOSTED: '1',
        SHIKIN_WEB_STATIC_ROOT: tempWebRoot,
        SHIKIN_WEB_ALLOWED_HOSTS: '*',
      },
      stdio: 'pipe',
    })
    let invalidError = ''
    invalidProcess.stderr.setEncoding('utf8')
    invalidProcess.stderr.on('data', (chunk) => {
      invalidError += chunk
    })
    const exitCode = await new Promise<number | null>((resolveExit) =>
      invalidProcess.once('exit', resolveExit)
    )

    expect(exitCode).toBe(1)
    expect(invalidError).toContain('Invalid SHIKIN_WEB_ALLOWED_HOSTS entry "*"')
  })

  it('owns one hosted process marker and refuses a second hosted server', async () => {
    const markerPath = join(tempDataHomeDir, 'com.asf.shikin', '.shikin-web.pid')
    expect(JSON.parse(readFileSync(markerPath, 'utf8')).pid).toBe(serverProcess?.pid)

    const secondPort = await getFreePort()
    const secondProcess = spawn('node', [resolve(process.cwd(), 'scripts/data-server.mjs')], {
      env: {
        ...process.env,
        HOME: tempHomeDir,
        XDG_DATA_HOME: tempDataHomeDir,
        SHIKIN_DATA_SERVER_PORT: String(secondPort),
        SHIKIN_WEB_HOSTED: '1',
        SHIKIN_WEB_STATIC_ROOT: tempWebRoot,
      },
      stdio: 'pipe',
    })
    let secondError = ''
    secondProcess.stderr.setEncoding('utf8')
    secondProcess.stderr.on('data', (chunk) => {
      secondError += chunk
    })
    const exitCode = await new Promise<number | null>((resolveExit) =>
      secondProcess.once('exit', resolveExit)
    )

    expect(exitCode).toBe(1)
    expect(secondError).toContain('Hosted web access is already running')
  })

  it('serves static files, SPA fallbacks, cache policy, and security headers without CORS', async () => {
    const indexResponse = await fetch(`${serverUrl}/`)
    const settingsResponse = await fetch(`${serverUrl}/settings`)
    const assetResponse = await fetch(`${serverUrl}/assets/app-abc12345.js`)
    const headResponse = await fetch(`${serverUrl}/assets/app-abc12345.js`, { method: 'HEAD' })

    expect(indexResponse.status).toBe(200)
    expect(await indexResponse.text()).toContain('Hosted Shikin')
    expect(indexResponse.headers.get('content-type')).toContain('text/html')
    expect(indexResponse.headers.get('cache-control')).toBe('no-cache')
    expect(indexResponse.headers.get('x-content-type-options')).toBe('nosniff')
    expect(indexResponse.headers.get('x-frame-options')).toBe('DENY')
    expect(indexResponse.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const connectSrc = indexResponse.headers
      .get('content-security-policy')
      ?.split('; ')
      .find((directive) => directive.startsWith('connect-src '))
    expect(connectSrc).toBe(
      "connect-src 'self' https://www.alphavantage.co https://api.coingecko.com https://finnhub.io https://github.com https://objects.githubusercontent.com"
    )
    expect(indexResponse.headers.get('access-control-allow-origin')).toBeNull()

    expect(settingsResponse.status).toBe(200)
    expect(await settingsResponse.text()).toContain('Hosted Shikin')
    expect(assetResponse.headers.get('content-type')).toContain('application/javascript')
    expect(assetResponse.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(headResponse.status).toBe(200)
    expect(await headResponse.text()).toBe('')
  })

  it('confines static paths and keeps API routes JSON rather than SPA fallbacks', async () => {
    const traversalResponse = await fetch(`${serverUrl}/assets/%2e%2e%2findex.html`)
    const missingApiResponse = await fetch(`${serverUrl}/api/not-found`)

    expect(traversalResponse.status).toBe(404)
    expect(await traversalResponse.json()).toEqual({ error: 'Not found' })
    expect(missingApiResponse.status).toBe(404)
    expect(missingApiResponse.headers.get('content-type')).toContain('application/json')
    expect(await missingApiResponse.json()).toEqual({ error: 'Not found' })
  })

  it('uses same-origin validation for hosted API mutations without bridge CORS', async () => {
    const validOrigin = serverUrl
    const noOriginRead = await fetch(`${serverUrl}/api/store`)
    const noOriginHead = await fetch(`${serverUrl}/api/store`, { method: 'HEAD' })
    const mismatchedRead = await fetch(`${serverUrl}/api/store`, {
      headers: { Origin: 'https://wrong-origin.example' },
    })
    const missingOriginMutation = await fetch(`${serverUrl}/api/db/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] }),
    })
    const mismatchedMutation = await fetch(`${serverUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://wrong-origin.example',
      },
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] }),
    })
    const validMutation = await fetch(`${serverUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: validOrigin,
      },
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] }),
    })
    const forwardedTailscaleMutation = await fetch(`${serverUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://shikin.tailnet.ts.net',
        'X-Forwarded-Host': 'shikin.tailnet.ts.net',
        'X-Forwarded-Proto': 'http',
      },
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] }),
    })

    expect(noOriginRead.status).toBe(200)
    expect(noOriginHead.status).toBe(200)
    expect(await noOriginHead.text()).toBe('')
    expect(mismatchedRead.status).toBe(403)
    expect(missingOriginMutation.status).toBe(403)
    expect(mismatchedMutation.status).toBe(403)
    expect(validMutation.status).toBe(200)
    expect(await validMutation.json()).toEqual([{ ok: 1 }])
    expect(forwardedTailscaleMutation.status).toBe(200)
    expect(forwardedTailscaleMutation.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('returns the unknown-route response for same-origin notebook reads and writes', async () => {
    const headers = { Origin: serverUrl, 'Content-Type': 'application/json' }
    const write = await hostedRequest('/api/fs/write', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ path: 'notebook/removed.md', content: 'removed' }),
    })
    const read = await hostedRequest('/api/fs/read?path=notebook/removed.md', { headers })
    for (const response of [write, read]) {
      expect(response.status).toBe(404)
      expect(JSON.parse(response.body)).toEqual({ error: 'Not found' })
    }
  })

  it('allows exports but blocks database import and restore while hosted access is active', async () => {
    const headers = { Origin: serverUrl }
    const exportResponse = await fetch(`${serverUrl}/api/db/export`, { headers })
    const importResponse = await fetch(`${serverUrl}/api/db/import`, {
      method: 'POST',
      headers,
      body: Buffer.from('SQLite format 3\0'),
    })

    expect(exportResponse.status).toBe(200)
    expect(
      Buffer.from(await exportResponse.arrayBuffer())
        .subarray(0, 16)
        .toString('ascii')
    ).toBe('SQLite format 3\0')
    expect(importResponse.status).toBe(409)
    const refusal = await importResponse.json()
    expect(refusal.error).toContain('Stop hosted access and use the desktop app')
    expect(refusal.code).toBe('RESTORE_HOSTED_USE_DESKTOP')
  })

  it('refuses DNS-rebinding requests on SQL, store and static endpoints', async () => {
    const { port } = new URL(serverUrl)
    const rebound = { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` }
    const json = { ...rebound, 'Content-Type': 'application/json' }

    const query = await hostedRequest('/api/db/query', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] }),
    })
    expect(query.status).toBe(403)
    expect(JSON.parse(query.body).error).toBe(
      `Forbidden host "evil.example:${port}". Hosted access accepts localhost on port ${port} and hosts listed in SHIKIN_WEB_ALLOWED_HOSTS.`
    )

    const execute = await hostedRequest('/api/db/execute', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ sql: 'DELETE FROM accounts', params: [] }),
    })
    expect(execute.status).toBe(403)

    // Same-origin reads after rebinding carry no Origin header at all.
    expect((await hostedRequest('/api/store', { headers: { Host: rebound.Host } })).status).toBe(
      403
    )
    expect((await hostedRequest('/api/store', { headers: rebound })).status).toBe(403)
    const storeWrite = await hostedRequest('/api/store/rebound-key', {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ value: 'attacker' }),
    })
    expect(storeWrite.status).toBe(403)
    expect(await (await fetch(`${serverUrl}/api/store/rebound-key`)).json()).toEqual({
      value: null,
    })

    expect((await hostedRequest('/', { headers: { Host: rebound.Host } })).status).toBe(403)
    expect(
      (await hostedRequest('/assets/app-abc12345.js', { headers: { Host: rebound.Host } })).status
    ).toBe(403)
  })

  it('accepts loopback hosts on the server port and explicitly allowed hosts', async () => {
    const { port } = new URL(serverUrl)
    const selectOne = JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] })

    const localhostQuery = await hostedRequest('/api/db/query', {
      method: 'POST',
      headers: {
        Host: `localhost:${port}`,
        Origin: `http://localhost:${port}`,
        'Content-Type': 'application/json',
      },
      body: selectOne,
    })
    expect(localhostQuery.status).toBe(200)
    expect(JSON.parse(localhostQuery.body)).toEqual([{ ok: 1 }])

    // Tailscale Serve keeps the tailnet Host and adds X-Forwarded-Host/Proto.
    const tailnet = {
      Host: ALLOWED_TAILNET_HOST,
      Origin: `https://${ALLOWED_TAILNET_HOST}`,
      'X-Forwarded-Host': ALLOWED_TAILNET_HOST,
      'X-Forwarded-Proto': 'https',
    }
    const tailnetJson = { ...tailnet, 'Content-Type': 'application/json' }

    const tailnetQuery = await hostedRequest('/api/db/query', {
      method: 'POST',
      headers: tailnetJson,
      body: selectOne,
    })
    expect(tailnetQuery.status).toBe(200)
    expect(JSON.parse(tailnetQuery.body)).toEqual([{ ok: 1 }])
    expect((await hostedRequest('/api/store', { headers: tailnet })).status).toBe(200)

    const tailnetWrite = await hostedRequest('/api/store/tailnet-key', {
      method: 'PUT',
      headers: tailnetJson,
      body: JSON.stringify({ value: 'from tailnet' }),
    })
    expect(tailnetWrite.status).toBe(200)
    const tailnetRead = await hostedRequest('/api/store/tailnet-key', {
      headers: tailnet,
    })
    expect(tailnetRead.status).toBe(200)
    expect(JSON.parse(tailnetRead.body)).toEqual({ value: 'from tailnet' })

    const tailnetIndex = await hostedRequest('/', { headers: { Host: ALLOWED_TAILNET_HOST } })
    expect(tailnetIndex.status).toBe(200)
    expect(tailnetIndex.body).toContain('Hosted Shikin')
  })

  it('refuses forwarded hosts that are not allowed and loopback on another port', async () => {
    const { port } = new URL(serverUrl)
    const forwarded = {
      Host: `127.0.0.1:${port}`,
      Origin: 'http://evil.example',
      'X-Forwarded-Host': 'evil.example',
      'Content-Type': 'application/json',
    }

    const forwardedQuery = await hostedRequest('/api/db/query', {
      method: 'POST',
      headers: forwarded,
      body: JSON.stringify({ sql: 'SELECT 1 AS ok', params: [] }),
    })
    expect(forwardedQuery.status).toBe(403)
    expect(JSON.parse(forwardedQuery.body).error).toContain(
      'Forbidden forwarded host "evil.example"'
    )
    expect(
      (
        await hostedRequest('/api/store', {
          headers: { Host: `127.0.0.1:${port}`, 'X-Forwarded-Host': 'evil.example' },
        })
      ).status
    ).toBe(403)
    expect(
      (
        await hostedRequest('/', {
          headers: { Host: `127.0.0.1:${port}`, 'X-Forwarded-Host': 'evil.example' },
        })
      ).status
    ).toBe(403)

    const otherPort = String(Number(port) === 65535 ? 1024 : Number(port) + 1)
    expect(
      (await hostedRequest('/api/store', { headers: { Host: `localhost:${otherPort}` } })).status
    ).toBe(403)
  })

  it('answers an unparsable request target with 400 and keeps serving', async () => {
    const { port } = new URL(serverUrl)
    // HTTP clients normalize `//`, so write the request line on a raw socket.
    const sendRaw = (host: string) =>
      new Promise<string>((resolveResponse, reject) => {
        const socket = connect(Number(port), '127.0.0.1')
        let text = ''
        socket.setEncoding('utf8')
        socket.on('data', (chunk) => {
          text += chunk
        })
        socket.once('end', () => resolveResponse(text))
        socket.once('error', reject)
        socket.write(`GET // HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
      })

    const loopbackResponse = await sendRaw(`127.0.0.1:${port}`)
    expect(loopbackResponse).toMatch(/^HTTP\/1\.1 400 /)
    expect(loopbackResponse).toContain('{"error":"Invalid request URL"}')

    // The Host gate runs before the target is parsed.
    expect(await sendRaw(`evil.example:${port}`)).toMatch(/^HTTP\/1\.1 403 /)

    const nextResponse = await fetch(`${serverUrl}/api/store`)
    expect(nextResponse.status).toBe(200)
    expect(serverProcess?.exitCode).toBeNull()
  })
})
