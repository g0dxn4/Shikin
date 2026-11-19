import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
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

// A ledger need not exist yet. Resolve symlinks in its existing parent directories
// and append the missing suffix. Permission errors and symlink loops must fail closed.
function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch (error) {
    const parent = dirname(path)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error
    return join(canonicalPath(parent), basename(path))
  }
}

function comparisonPath(path: string) {
  const absolute = resolve(path)
  return process.platform === 'darwin' || process.platform === 'win32'
    ? absolute.toLowerCase()
    : absolute
}

export function guardDataRoots(roots: string[]) {
  const protectedPaths = new Set(
    roots.flatMap((root) => [comparisonPath(root), comparisonPath(canonicalPath(root))])
  )
  return (directory: string, kind: 'home' | 'temp-parent' = 'home') => {
    for (const path of [comparisonPath(directory), comparisonPath(canonicalPath(directory))]) {
      for (const root of protectedPaths) {
        if (atOrBelow(path, root) || (kind === 'home' && atOrBelow(root, path))) {
          throw new Error(
            `Refusing Vitest directory ${directory}: overlaps real Shikin data root ${root}`
          )
        }
      }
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
  .map((path) => `${path}${sep}com.asf.shikin`)

// TMPDIR itself is inherited and might point (even via a symlink) into the ledger.
const temporaryRoot = tmpdir()
const assertOutsideDataRoots = guardDataRoots(protectedRoots)
assertOutsideDataRoots(temporaryRoot, 'temp-parent')
const canonicalRoot = realpathSync.native(temporaryRoot)
scrubStorageEnv(process.env)
const home = mkdtempSync(join(canonicalRoot, 'shikin-vitest-'))
// Check the narrower, owned HOME in both directions before registering recursive cleanup.
if (dirname(home) !== canonicalRoot) throw new Error(`Refusing unsafe Vitest HOME: ${home}`)
assertOutsideDataRoots(home)
afterAll(() => rmSync(home, { recursive: true, force: true }))
process.env.HOME = home
