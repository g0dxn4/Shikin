// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { expect, it } from 'vitest'
import { storageContext } from './storage-context.js'

it('loads the CLI and starts bridge children with only a fresh test home', () => {
  const home = process.env.HOME!
  expect(dirname(home)).toBe(realpathSync.native(tmpdir()))
  expect(basename(home)).toMatch(/^shikin-vitest-/)
  expect(Object.keys(process.env).filter((key) => key.startsWith('SHIKIN_'))).toEqual([])
  for (const key of [
    'XDG_DATA_HOME',
    'XDG_CONFIG_HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]) {
    expect(process.env[key], key).toBeUndefined()
  }
  expect(process.env.VITE_DATA_SERVER_URL).toBeUndefined()
  expect(process.env.VITE_DATA_SERVER_BRIDGE_TOKEN).toBeUndefined()
  expect(storageContext.databasePath.startsWith(home + sep)).toBe(true)

  // Resolve, but never open a database, even if isolation regresses.
  const moduleUrl = new URL('../../scripts/app-data-dir.mjs', import.meta.url).href
  const bridgeDirectory = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { getAppDataDir } from ${JSON.stringify(moduleUrl)}; process.stdout.write(getAppDataDir())`,
    ],
    { encoding: 'utf8' }
  )
  expect(join(bridgeDirectory, 'shikin.db')).toBe(storageContext.databasePath)
})
