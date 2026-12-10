import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockInstallUpdate } = vi.hoisted(() => ({ mockInstallUpdate: vi.fn() }))

vi.mock('@/lib/updater', () => ({ installUpdate: mockInstallUpdate }))

import type { AvailableUpdate } from '@/lib/updater'
import {
  installUpdateOnce,
  resetUpdateInstallState,
  useUpdateInstallStore,
} from '../update-install-store'

const update = (version: string) => ({ version }) as AvailableUpdate

describe('update install store', () => {
  beforeEach(() => {
    mockInstallUpdate.mockReset()
    resetUpdateInstallState()
  })

  it('shares one download between two surfaces that start the same install', async () => {
    let finish: () => void = () => {}
    mockInstallUpdate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )

    const fromStartupCard = installUpdateOnce(update('0.2.7'))
    const fromSettings = installUpdateOnce(update('0.2.7'))
    expect(useUpdateInstallStore.getState().installingVersion).toBe('0.2.7')

    finish()
    await Promise.all([fromStartupCard, fromSettings])

    expect(mockInstallUpdate).toHaveBeenCalledTimes(1)
    expect(useUpdateInstallStore.getState()).toMatchObject({
      installingVersion: null,
      readyVersion: '0.2.7',
    })
  })

  it('does not download a version that is already installed', async () => {
    mockInstallUpdate.mockResolvedValue(undefined)

    await installUpdateOnce(update('0.2.7'))
    await installUpdateOnce(update('0.2.7'))

    expect(mockInstallUpdate).toHaveBeenCalledTimes(1)
  })

  it('lets a failed install be retried and reports the failure to every caller', async () => {
    mockInstallUpdate.mockRejectedValueOnce(new Error('Download failed'))
    mockInstallUpdate.mockResolvedValueOnce(undefined)

    const first = installUpdateOnce(update('0.2.7'))
    const second = installUpdateOnce(update('0.2.7'))
    await expect(first).rejects.toThrow('Download failed')
    await expect(second).rejects.toThrow('Download failed')
    expect(useUpdateInstallStore.getState()).toMatchObject({
      installingVersion: null,
      readyVersion: null,
    })

    await installUpdateOnce(update('0.2.7'))

    expect(mockInstallUpdate).toHaveBeenCalledTimes(2)
    expect(useUpdateInstallStore.getState().readyVersion).toBe('0.2.7')
  })

  it('accumulates progress, treats a zero or missing total as unknown size, and restarts on a new download', async () => {
    mockInstallUpdate.mockImplementationOnce(
      async (_update: unknown, onProgress: (event: unknown) => void) => {
        onProgress({ event: 'Started', data: { contentLength: 100 } })
        onProgress({ event: 'Progress', data: { chunkLength: 30 } })
        onProgress({ event: 'Progress', data: { chunkLength: 20 } })
        onProgress({ event: 'Finished' })
        expect(useUpdateInstallStore.getState()).toMatchObject({
          downloadedBytes: 50,
          downloadTotalBytes: 100,
        })
        onProgress({ event: 'Started', data: {} })
        expect(useUpdateInstallStore.getState()).toMatchObject({
          downloadedBytes: 0,
          downloadTotalBytes: null,
        })
      }
    )

    await installUpdateOnce(update('0.2.7'))
  })
})
