// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let SERVER_URL = 'http://127.0.0.1:1480'
const ORIGIN = 'http://localhost:1420'
const TOKEN = 'server-http-test-token'

let serverProcess: ChildProcessWithoutNullStreams | null = null
let tempHomeDir = ''
let tempDataHomeDir = ''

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

async function waitForServerReady(processRef: ChildProcessWithoutNullStreams): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (processRef.exitCode !== null) {
      throw new Error(`data-server exited early with code ${processRef.exitCode}`)
    }

    try {
      const response = await fetch(`${SERVER_URL}/api/store`, {
        headers: {
          Origin: ORIGIN,
          'X-Shikin-Bridge': TOKEN,
        },
      })

      if (response.ok) return
    } catch {
      // Server still starting up.
    }

    await delay(100)
  }

  throw new Error('Timed out waiting for data-server to start')
}

beforeAll(async () => {
  const port = await getFreePort()
  SERVER_URL = `http://127.0.0.1:${port}`
  tempHomeDir = mkdtempSync(join(tmpdir(), 'shikin-data-server-http-test-'))
  tempDataHomeDir = join(tempHomeDir, 'xdg-data-home')
  const serverPath = resolve(process.cwd(), 'scripts/data-server.mjs')

  serverProcess = spawn('node', [serverPath], {
    env: {
      ...process.env,
      HOME: tempHomeDir,
      XDG_DATA_HOME: tempDataHomeDir,
      SHIKIN_DATA_SERVER_BRIDGE_TOKEN: TOKEN,
      SHIKIN_DATA_SERVER_PORT: String(port),
    },
    stdio: 'pipe',
  })

  await waitForServerReady(serverProcess)
}, 30_000)

afterAll(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill('SIGTERM')
    await delay(150)
  }

  if (tempHomeDir) {
    rmSync(tempHomeDir, { recursive: true, force: true })
  }
})

describe('data-server request gating', () => {
  it('rejects missing/invalid bridge headers and wrong origin before filesystem side effects', async () => {
    const blockedPath = 'notebook/security-test/blocked.md'
    const expectedFile = join(
      tempDataHomeDir,
      'com.asf.shikin',
      'notebook',
      'security-test',
      'blocked.md'
    )

    const missingHeaderRes = await fetch(`${SERVER_URL}/api/fs/write`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: blockedPath, content: 'forbidden' }),
    })

    expect(missingHeaderRes.status).toBe(403)
    expect(existsSync(expectedFile)).toBe(false)

    const invalidHeaderRes = await fetch(`${SERVER_URL}/api/fs/write`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'X-Shikin-Bridge': 'invalid',
      },
      body: JSON.stringify({ path: blockedPath, content: 'forbidden' }),
    })

    expect(invalidHeaderRes.status).toBe(403)
    expect(existsSync(expectedFile)).toBe(false)

    const wrongOriginRes = await fetch(`${SERVER_URL}/api/fs/write`, {
      method: 'PUT',
      headers: {
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
        'X-Shikin-Bridge': TOKEN,
      },
      body: JSON.stringify({ path: blockedPath, content: 'forbidden' }),
    })

    expect(wrongOriginRes.status).toBe(403)
    expect(existsSync(expectedFile)).toBe(false)

    const validTokenRes = await fetch(`${SERVER_URL}/api/fs/write`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'X-Shikin-Bridge': TOKEN,
      },
      body: JSON.stringify({ path: blockedPath, content: 'allowed' }),
    })

    expect(validTokenRes.status).toBe(200)
    expect(existsSync(expectedFile)).toBe(true)
  })

  it('refuses writes through an app-data symlink outside notebook/', async () => {
    const appDataDir = join(tempDataHomeDir, 'com.asf.shikin')
    const outsideDir = join(tempHomeDir, 'outside-symlink-target')
    const linkPath = join(appDataDir, 'symlinked')
    const escapedFile = join(outsideDir, 'escape.md')
    mkdirSync(outsideDir, { recursive: true })
    symlinkSync(outsideDir, linkPath, 'dir')

    const response = await fetch(`${SERVER_URL}/api/fs/write`, {
      method: 'PUT',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'X-Shikin-Bridge': TOKEN,
      },
      body: JSON.stringify({ path: 'symlinked/escape.md', content: 'escaped' }),
    })

    expect(response.status).toBe(403)
    expect(existsSync(escapedFile)).toBe(false)
  })
})

describe('data-server file endpoints are confined to notebook/', () => {
  const bridgeHeaders = {
    Origin: ORIGIN,
    'X-Shikin-Bridge': TOKEN,
    'Content-Type': 'application/json',
  }
  const appDataDir = () => join(tempDataHomeDir, 'com.asf.shikin')
  const query = (path: string) => `path=${encodeURIComponent(path)}`

  const readFile = (path: string) =>
    fetch(`${SERVER_URL}/api/fs/read?${query(path)}`, { headers: bridgeHeaders })
  const fileExists = (path: string) =>
    fetch(`${SERVER_URL}/api/fs/exists?${query(path)}`, { headers: bridgeHeaders })
  const readDirectory = (path: string) =>
    fetch(`${SERVER_URL}/api/fs/readdir?${query(path)}`, { headers: bridgeHeaders })
  const removeFile = (path: string) =>
    fetch(`${SERVER_URL}/api/fs/remove?${query(path)}`, {
      method: 'DELETE',
      headers: bridgeHeaders,
    })
  const writeFile = (path: string, content: string) =>
    fetch(`${SERVER_URL}/api/fs/write`, {
      method: 'PUT',
      headers: bridgeHeaders,
      body: JSON.stringify({ path, content }),
    })
  const makeDirectory = (path: string) =>
    fetch(`${SERVER_URL}/api/fs/mkdir`, {
      method: 'POST',
      headers: bridgeHeaders,
      body: JSON.stringify({ path, recursive: true }),
    })

  it('refuses CLI support code, plugins, settings and the database', async () => {
    const cliPath = join(appDataDir(), 'cli-support', 'dist', 'cli.js')
    const settingsPath = join(appDataDir(), 'settings.json')
    const databasePath = join(appDataDir(), 'shikin.db')
    mkdirSync(join(appDataDir(), 'cli-support', 'dist'), { recursive: true })
    writeFileSync(cliPath, 'original cli')
    writeFileSync(settingsPath, JSON.stringify({ quoteApiKey: 'secret-key' }))
    expect(existsSync(databasePath)).toBe(true)

    for (const path of ['cli-support/dist/cli.js', cliPath, 'settings.json', 'shikin.db']) {
      const response = await readFile(path)
      expect(response.status, path).toBe(403)
      expect(await response.json()).toEqual({
        error: 'Path must be inside the notebook directory',
      })
      expect((await fileExists(path)).status, path).toBe(403)
    }

    expect((await writeFile('cli-support/dist/cli.js', 'replaced')).status).toBe(403)
    expect((await writeFile(cliPath, 'replaced')).status).toBe(403)
    expect(readFileSync(cliPath, 'utf8')).toBe('original cli')

    expect((await writeFile('extensions/x/index.js', 'plugin')).status).toBe(403)
    expect((await makeDirectory('extensions/x')).status).toBe(403)
    expect(existsSync(join(appDataDir(), 'extensions', 'x'))).toBe(false)

    expect((await writeFile('settings.json', '{}')).status).toBe(403)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({ quoteApiKey: 'secret-key' })

    expect((await removeFile('shikin.db')).status).toBe(403)
    expect(existsSync(databasePath)).toBe(true)

    for (const path of ['cli-support', appDataDir(), '.']) {
      expect((await readDirectory(path)).status, path).toBe(403)
    }
  })

  it('refuses traversal out of the notebook and out of app data', async () => {
    const outsideFile = join(tempHomeDir, 'outside-traversal.md')

    for (const path of [
      'notebook/../settings.json',
      'notebook/../cli-support/dist/cli.js',
      '../outside-traversal.md',
      'notebook/../../outside-traversal.md',
      outsideFile,
      '/etc/passwd',
    ]) {
      expect((await readFile(path)).status, path).toBe(403)
      expect((await writeFile(path, 'escaped')).status, path).toBe(403)
    }
    expect(existsSync(outsideFile)).toBe(false)
  })

  it('refuses a sibling folder that only shares the notebook name prefix', async () => {
    const siblingDir = join(appDataDir(), 'notebook-evil')
    mkdirSync(siblingDir, { recursive: true })
    writeFileSync(join(siblingDir, 'secret.md'), 'sibling secret')

    for (const path of [
      'notebook-evil/secret.md',
      join(siblingDir, 'secret.md'),
      'notebook/../notebook-evil/secret.md',
    ]) {
      const response = await readFile(path)
      expect(response.status, path).toBe(403)
      expect(await response.json()).toEqual({
        error: 'Path must be inside the notebook directory',
      })
    }
    expect((await writeFile('notebook-evil/new.md', 'escaped')).status).toBe(403)
    expect(existsSync(join(siblingDir, 'new.md'))).toBe(false)
  })

  it('refuses symlinks inside the notebook that point out of it', async () => {
    const notebookDir = join(appDataDir(), 'notebook')
    const outsideDir = join(tempHomeDir, 'outside-notebook-target')
    mkdirSync(notebookDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'secret.md'), 'outside secret')
    symlinkSync(outsideDir, join(notebookDir, 'linked'), 'dir')
    symlinkSync(join(appDataDir(), 'settings.json'), join(notebookDir, 'settings-link.md'))

    expect((await writeFile('notebook/linked/escape.md', 'escaped')).status).toBe(403)
    expect(existsSync(join(outsideDir, 'escape.md'))).toBe(false)
    expect((await readFile('notebook/linked/secret.md')).status).toBe(403)
    expect((await readDirectory('notebook/linked')).status).toBe(403)

    const linkedSettings = await readFile('notebook/settings-link.md')
    expect(linkedSettings.status).toBe(403)
    expect(await linkedSettings.json()).toEqual({ error: 'Path symlink detected' })
  })

  it('still reads, writes, lists and removes notes inside notebook/', async () => {
    const notePath = join(appDataDir(), 'notebook', 'reviews', 'week.md')

    expect((await makeDirectory('notebook/reviews')).status).toBe(200)
    expect((await writeFile('notebook/reviews/week.md', 'weekly review')).status).toBe(200)
    expect(readFileSync(notePath, 'utf8')).toBe('weekly review')

    const relativeRead = await readFile('notebook/reviews/week.md')
    expect(relativeRead.status).toBe(200)
    expect(await relativeRead.json()).toEqual({ content: 'weekly review' })

    // The frontend notebook sends absolute paths built from /api/fs/appdata.
    const absoluteRead = await readFile(notePath)
    expect(absoluteRead.status).toBe(200)
    expect(await absoluteRead.json()).toEqual({ content: 'weekly review' })

    const exists = await fileExists(notePath)
    expect(await exists.json()).toEqual({ exists: true })

    const rootListing = await readDirectory(join(appDataDir(), 'notebook'))
    expect(rootListing.status).toBe(200)
    expect((await rootListing.json()).entries).toEqual(
      expect.arrayContaining([{ name: 'reviews', isDirectory: true }])
    )

    expect((await removeFile('notebook/reviews/week.md')).status).toBe(200)
    expect(existsSync(notePath)).toBe(false)
  })

  it('refuses everything when the notebook directory itself is a symlink', async () => {
    const notebookDir = join(appDataDir(), 'notebook')
    const movedNotebookDir = join(appDataDir(), 'notebook-moved-for-test')
    const outsideDir = join(tempHomeDir, 'outside-notebook-root')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'secret.md'), 'outside secret')
    renameSync(notebookDir, movedNotebookDir)
    symlinkSync(outsideDir, notebookDir, 'dir')

    try {
      const read = await readFile('notebook/secret.md')
      expect(read.status).toBe(403)
      expect(await read.json()).toEqual({ error: 'Path symlink detected' })
      expect((await readDirectory('notebook')).status).toBe(403)
      expect((await fileExists('notebook')).status).toBe(403)
      expect((await makeDirectory('notebook/sub')).status).toBe(403)
      expect((await writeFile('notebook/escape.md', 'escaped')).status).toBe(403)
      expect(existsSync(join(outsideDir, 'escape.md'))).toBe(false)
      expect(existsSync(join(outsideDir, 'sub'))).toBe(false)
    } finally {
      unlinkSync(notebookDir)
      renameSync(movedNotebookDir, notebookDir)
    }
  })
})
