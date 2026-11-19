// @vitest-environment node
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { isDirectExecution } from './direct-execution.js'

const repoRoot = resolve(import.meta.dirname, '../..')
const cliEntry = resolve(repoRoot, 'cli/src/cli.ts')
const mcpEntry = resolve(repoRoot, 'cli/src/mcp-server.ts')
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'shikin-direct-exec-')))
  tempDirs.push(dir)
  return dir
}

function linkTo(target: string, name: string): string {
  const dir = makeTempDir()
  const link = join(dir, name)
  symlinkSync(target, link)
  return link
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { force: true, recursive: true })
})

describe('isDirectExecution', () => {
  it('is false without an entry point', () => {
    expect(isDirectExecution(pathToFileURL(cliEntry).href, undefined)).toBe(false)
    expect(isDirectExecution(pathToFileURL(cliEntry).href, '')).toBe(false)
  })

  it('matches the same path, a relative path and a symlink to the module', () => {
    const url = pathToFileURL(cliEntry).href

    expect(isDirectExecution(url, cliEntry)).toBe(true)
    expect(isDirectExecution(url, relative(process.cwd(), cliEntry))).toBe(true)
    expect(isDirectExecution(url, linkTo(cliEntry, 'shikin'))).toBe(true)
  })

  it('does not match a different entry, even through a symlink', () => {
    const url = pathToFileURL(cliEntry).href

    expect(isDirectExecution(url, mcpEntry)).toBe(false)
    expect(isDirectExecution(url, linkTo(mcpEntry, 'shikin-mcp'))).toBe(false)
  })

  it('falls back to a lexical comparison when the entry cannot be resolved', () => {
    const missing = join(makeTempDir(), 'missing.js')

    expect(isDirectExecution(pathToFileURL(missing).href, missing)).toBe(true)
    expect(isDirectExecution(pathToFileURL(missing).href, join(makeTempDir(), 'other.js'))).toBe(
      false
    )
  })
})

function runNode(args: string[], cwd = repoRoot) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
  })
  return { stdout: result.stdout, stderr: result.stderr, status: result.status }
}

// The cli tsconfig lib predates Promise.withResolvers, so the executor form is required here.
function initializeOverStdio(entry: string, cwd = repoRoot): Promise<string> {
  return new Promise((resolveResponse, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', entry], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 30_000,
      killSignal: 'SIGKILL',
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => (stderr += chunk))
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.includes('\n')) {
        child.kill('SIGTERM')
        resolveResponse(stdout)
      }
    })
    child.on('exit', () => {
      if (!stdout.includes('\n')) {
        reject(new Error(`MCP server produced no response; stderr: ${stderr}`))
      }
    })
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'direct-execution-test', version: '0.0.0' },
        },
      })}\n`
    )
  })
}

describe('entry points started through different path shapes', () => {
  it('prints the same CLI help directly, via a relative path and via a symlink', () => {
    const direct = runNode([cliEntry, '--help'])
    const relativePath = runNode([relative(repoRoot, cliEntry), '--help'])
    const symlink = runNode([linkTo(cliEntry, 'shikin.ts'), '--help'])

    expect(direct.status).toBe(0)
    expect(direct.stdout).toContain('Usage: shikin')
    expect(relativePath).toEqual(direct)
    expect(symlink).toEqual(direct)
  }, 60_000)

  it('answers MCP initialize directly, via a relative path and via a symlink', async () => {
    for (const entry of [
      mcpEntry,
      relative(repoRoot, mcpEntry),
      linkTo(mcpEntry, 'shikin-mcp.ts'),
    ]) {
      const response = JSON.parse(await initializeOverStdio(entry)) as {
        id: number
        result: { serverInfo: { name: string } }
      }
      expect(response.id).toBe(1)
      expect(response.result.serverInfo.name).toBeTruthy()
    }
  }, 120_000)

  it('does not run either main when the modules are only imported', () => {
    const dir = makeTempDir()
    const importer = join(dir, 'importer.mts')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      importer,
      `await import(${JSON.stringify(pathToFileURL(cliEntry).href)})\n` +
        `await import(${JSON.stringify(pathToFileURL(mcpEntry).href)})\n` +
        `console.log('imported')\n`
    )

    const result = runNode([importer])

    expect(result.stdout).toBe('imported\n')
    expect(result.status).toBe(0)
  }, 60_000)
})
