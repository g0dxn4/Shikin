// @vitest-environment node
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { expect, it } from 'vitest'
import { guardDataRoots, scrubStorageEnv } from './hermetic-env'

function linkDirectory(target: string, alias: string) {
  try {
    symlinkSync(target, alias, 'dir')
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') {
      throw error
    }
    // A directory junction exercises the same real-path check without symlink privilege.
    symlinkSync(target, alias, 'junction')
  }
}

it('refuses a data root and its descendants without rejecting similarly named siblings', () => {
  const root = resolve('synthetic', 'com.asf.shikin')
  const assertOutsideDataRoots = guardDataRoots([root])
  expect(() => assertOutsideDataRoots(root)).toThrow(/real Shikin data root/)
  expect(() => assertOutsideDataRoots(join(root, 'nested', 'tmp'))).toThrow(/real Shikin data root/)
  expect(() => assertOutsideDataRoots(`${root}-other`)).not.toThrow()
})

it('rejects TMPDIR inside the ledger when XDG_DATA_HOME is a symlink', () => {
  const parent = mkdtempSync(join(process.env.HOME!, 'xdg-'))
  const data = join(parent, 'data')
  const xdg = join(parent, 'xdg-alias')
  const temporaryRoot = join(data, 'com.asf.shikin', 'tmp')
  mkdirSync(temporaryRoot, { recursive: true })
  linkDirectory(data, xdg)
  const check = guardDataRoots([join(xdg, 'com.asf.shikin')])
  expect(() => check(temporaryRoot, 'temp-parent')).toThrow(/real Shikin data root/)
  // Even a symlink pointing back out must not make a lexical ledger path safe to clean up.
  const outside = join(parent, 'outside')
  mkdirSync(outside)
  linkDirectory(outside, join(temporaryRoot, 'alias'))
  expect(() => check(join(xdg, 'com.asf.shikin', 'tmp', 'alias'))).toThrow(/real Shikin data root/)
})

it('rejects a symlinked TMPDIR even with a trailing separator or literal .. segment', () => {
  const parent = mkdtempSync(join(process.env.HOME!, 'tmpdir-'))
  const root = join(parent, 'com.asf.shikin')
  const nested = join(root, 'child')
  const alias = join(parent, 'alias')
  mkdirSync(nested, { recursive: true })
  linkDirectory(nested, alias)
  const check = guardDataRoots([root])
  expect(() => check(`${alias}${sep}`, 'temp-parent')).toThrow(/real Shikin data root/)
  // OS path resolution follows the link before traversing '..' on POSIX.
  const pathWithParent = process.platform === 'win32' ? `${root}${sep}child` : alias
  expect(() => check(`${pathWithParent}${sep}..`, 'temp-parent')).toThrow(/real Shikin data root/)
})

it('protects a not-yet-created root under a symlinked parent in both directions', () => {
  const parent = mkdtempSync(join(process.env.HOME!, 'missing-'))
  const home = join(parent, 'home')
  const alias = join(parent, 'alias')
  mkdirSync(home)
  linkDirectory(home, alias)
  const check = guardDataRoots([join(alias, 'missing', 'com.asf.shikin')])
  expect(() => check(join(home, 'missing', 'com.asf.shikin', 'child'))).toThrow(
    /real Shikin data root/
  )
  expect(() => check(home)).toThrow(/real Shikin data root/)
  expect(() => check(home, 'temp-parent')).not.toThrow()
})

it('folds path case on macOS and Windows', () => {
  const parent = mkdtempSync(join(process.env.HOME!, 'case-'))
  const check = guardDataRoots([join(parent, 'com.asf.shikin')])
  const probe = () => check(join(parent, 'COM.ASF.SHIKIN'))
  if (process.platform === 'darwin' || process.platform === 'win32') {
    expect(probe).toThrow(/real Shikin data root/)
  } else {
    expect(probe).not.toThrow()
  }
})

it('removes real-data and migration opt-ins, including unknown Shikin flags', () => {
  const env = {
    SHIKIN_BROWSER_USE_REAL_DATA: '1',
    SHIKIN_MIGRATE_LEGACY_DATA: '1',
    SHIKIN_FUTURE_OVERRIDE: '1',
    VITE_DATA_SERVER_URL: 'https://example.invalid',
    VITE_DATA_SERVER_BRIDGE_TOKEN: 'unused',
    TZ: 'UTC',
  }
  scrubStorageEnv(env)
  expect(env).toEqual({ TZ: 'UTC' })
})
