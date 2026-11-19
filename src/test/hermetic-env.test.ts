// @vitest-environment node
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { assertOutsideDataRoots, scrubStorageEnv } from './hermetic-env'

it('refuses a data root and its descendants without rejecting similarly named siblings', () => {
  const root = resolve('synthetic', 'com.asf.shikin')
  expect(() => assertOutsideDataRoots(root, [root])).toThrow(/real Shikin data root/)
  expect(() => assertOutsideDataRoots(join(root, 'nested', 'tmp'), [root])).toThrow(
    /real Shikin data root/
  )
  expect(() => assertOutsideDataRoots(`${root}-other`, [root])).not.toThrow()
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
