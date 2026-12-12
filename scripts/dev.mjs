import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  REAL_DATA_OPT_IN,
  isolatedAppDataEnvironment,
  shouldUseRealAppData,
} from './dev-environment.mjs'

const require = createRequire(import.meta.url)
const viteEntry = join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js')
const tscEntry = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc')

const compile = spawnSync(
  process.execPath,
  [tscEntry, '-p', 'packages/finance-core/tsconfig.json'],
  { stdio: 'inherit' }
)
if (compile.status !== 0) {
  process.exit(compile.status ?? 1)
}

const bridgeToken =
  process.env.SHIKIN_DATA_SERVER_BRIDGE_TOKEN ||
  process.env.VITE_DATA_SERVER_BRIDGE_TOKEN ||
  randomBytes(24).toString('hex')
const DEFAULT_DATA_SERVER_PORT = '1480'

function resolveDataServerUrl() {
  const configuredUrl = process.env.VITE_DATA_SERVER_URL || process.env.SHIKIN_DATA_SERVER_URL
  if (configuredUrl) {
    return configuredUrl.replace(/\/+$/, '')
  }

  const configuredPort = process.env.SHIKIN_DATA_SERVER_PORT || DEFAULT_DATA_SERVER_PORT
  return `http://localhost:${configuredPort}`
}

function resolveDataServerPort(dataServerUrl) {
  if (process.env.SHIKIN_DATA_SERVER_PORT) {
    return process.env.SHIKIN_DATA_SERVER_PORT
  }

  try {
    const parsed = new URL(dataServerUrl)
    if (parsed.port) return parsed.port
    return parsed.protocol === 'https:' ? '443' : '80'
  } catch {
    return DEFAULT_DATA_SERVER_PORT
  }
}

const dataServerUrl = resolveDataServerUrl()
const dataServerPort = resolveDataServerPort(dataServerUrl)
const useRealData = shouldUseRealAppData()
const isolatedDataRoot = useRealData
  ? null
  : mkdtempSync(join(realpathSync(tmpdir()), 'shikin-dev-data-'))

if (isolatedDataRoot) {
  const { dev, ino } = lstatSync(isolatedDataRoot, { bigint: true })
  process.once('exit', () => {
    try {
      const root = lstatSync(isolatedDataRoot, { bigint: true, throwIfNoEntry: false })
      if (root?.isDirectory() && root.dev === dev && root.ino === ino) {
        rmSync(isolatedDataRoot, { recursive: true, force: true })
      } else if (root) {
        throw new Error(`Temporary data directory was replaced: ${isolatedDataRoot}`)
      }
    } catch (error) {
      console.error('Could not remove Shikin temporary data:', error)
      process.exitCode ||= 1
    }
  })
}

if (useRealData) {
  console.warn(`Shikin dev server is using your real app data (${REAL_DATA_OPT_IN}=1).`)
} else {
  console.log(`Shikin dev server is using isolated temporary data: ${isolatedDataRoot}`)
}

const sharedEnv = {
  ...process.env,
  ...(isolatedDataRoot ? isolatedAppDataEnvironment(isolatedDataRoot) : {}),
  SHIKIN_DATA_SERVER_PORT: dataServerPort,
  SHIKIN_DATA_SERVER_BRIDGE_TOKEN: bridgeToken,
  VITE_DATA_SERVER_URL: dataServerUrl,
  VITE_DATA_SERVER_BRIDGE_TOKEN: bridgeToken,
}

const children = [
  spawn(process.execPath, ['scripts/data-server.mjs'], { stdio: 'inherit', env: sharedEnv }),
  spawn(process.execPath, [viteEntry], { stdio: 'inherit', env: sharedEnv }),
]

let shuttingDown = false
let forceStop
const running = new Set(children)

function stopChildren(signal) {
  for (const child of running) {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill(signal)
    }
  }
}

function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  process.exitCode = code
  stopChildren('SIGTERM')
  if (running.size) forceStop = setTimeout(() => stopChildren('SIGKILL'), 500)
}

for (const child of children) {
  child.once('error', (error) => {
    console.error('Shikin development server failed:', error)
    shutdown(1)
  })
  child.once('close', (code, signal) => {
    running.delete(child)
    shutdown(signal ? 1 : (code ?? 1))
    if (!running.size) clearTimeout(forceStop)
  })
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
