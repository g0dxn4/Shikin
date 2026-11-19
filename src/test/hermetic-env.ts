import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { afterAll } from 'vitest'

const pathOverrides = [
  'XDG_DATA_HOME',
  'XDG_CONFIG_HOME',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'VITE_DATA_SERVER_URL',
  'VITE_DATA_SERVER_BRIDGE_TOKEN',
]

export function scrubStorageEnv(env: NodeJS.ProcessEnv) {
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('SHIKIN_') || pathOverrides.includes(key.toUpperCase())) {
      delete env[key]
    }
  }
}

function atOrBelow(directory: string, root: string) {
  const rest = relative(root, directory)
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
}

export function assertOutsideDataRoots(directory: string, roots: string[]) {
  for (const root of roots) {
    if (atOrBelow(directory, root)) {
      throw new Error(
        `Refusing Vitest directory ${directory}: inside real Shikin data root ${root}`
      )
    }
  }
}

const accountHome = userInfo().homedir
const protectedRoots = [
  join(accountHome, '.local', 'share'),
  join(accountHome, '.config'),
  join(accountHome, 'Library', 'Application Support'),
  join(accountHome, 'AppData', 'Roaming'),
  join(accountHome, 'AppData', 'Local'),
  process.env.XDG_DATA_HOME,
  process.env.XDG_CONFIG_HOME,
  process.env.APPDATA,
  process.env.LOCALAPPDATA,
]
  .filter((path): path is string => !!path && isAbsolute(path))
  .map((path) => join(path, 'com.asf.shikin'))

// TMPDIR itself is inherited and might point (even via a symlink) into the ledger.
const temporaryRoot = tmpdir()
assertOutsideDataRoots(temporaryRoot, protectedRoots)
const canonicalRoot = realpathSync(temporaryRoot)
assertOutsideDataRoots(canonicalRoot, protectedRoots)
scrubStorageEnv(process.env)
const home = mkdtempSync(join(canonicalRoot, 'shikin-vitest-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
process.env.HOME = home
// HOME is now the only source of every storage path, including legacy migration paths.
if (
  dirname(process.env.HOME) !== canonicalRoot ||
  protectedRoots.some((root) => atOrBelow(root, process.env.HOME!))
) {
  throw new Error(`Refusing unsafe Vitest HOME: ${process.env.HOME}`)
}
assertOutsideDataRoots(process.env.HOME, protectedRoots)
