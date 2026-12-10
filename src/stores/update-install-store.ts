import { create } from 'zustand'
import { installUpdate, type AvailableUpdate } from '@/lib/updater'

type DownloadProgress = Parameters<NonNullable<Parameters<typeof installUpdate>[1]>>[0]

interface UpdateInstallState {
  /** Version being downloaded and installed right now, whichever surface started it. */
  installingVersion: string | null
  /** Version whose install finished and only waits for a restart. */
  readyVersion: string | null
  downloadedBytes: number
  downloadTotalBytes: number | null
}

const initialState: UpdateInstallState = {
  installingVersion: null,
  readyVersion: null,
  downloadedBytes: 0,
  downloadTotalBytes: null,
}

/**
 * The startup prompt and Settings are two views of one install, so both read this state and both
 * start installs through `installUpdateOnce`.
 */
export const useUpdateInstallStore = create<UpdateInstallState>(() => initialState)

let inFlightInstall: Promise<void> | null = null

function applyProgress(progress: DownloadProgress) {
  if (progress.event === 'Started') {
    useUpdateInstallStore.setState({
      downloadTotalBytes: progress.data.contentLength ?? null,
      downloadedBytes: 0,
    })
  } else if (progress.event === 'Progress') {
    useUpdateInstallStore.setState((current) => ({
      downloadedBytes: current.downloadedBytes + progress.data.chunkLength,
    }))
  }
}

/**
 * Downloads and installs `update` unless that version is already installed (nothing to do) or an
 * install is already running (its promise is shared, so a second click never downloads twice).
 */
export function installUpdateOnce(update: AvailableUpdate): Promise<void> {
  if (useUpdateInstallStore.getState().readyVersion === update.version) return Promise.resolve()
  if (inFlightInstall) return inFlightInstall

  useUpdateInstallStore.setState({
    installingVersion: update.version,
    downloadedBytes: 0,
    downloadTotalBytes: null,
  })

  const run = installUpdate(update, applyProgress).then(
    () => {
      useUpdateInstallStore.setState({ installingVersion: null, readyVersion: update.version })
    },
    (error: unknown) => {
      useUpdateInstallStore.setState({ installingVersion: null })
      throw error
    }
  )
  const tracked = run.finally(() => {
    inFlightInstall = null
  })
  inFlightInstall = tracked
  return tracked
}

/** Back to the idle state; tests only. */
export function resetUpdateInstallState() {
  inFlightInstall = null
  useUpdateInstallStore.setState(initialState)
}
