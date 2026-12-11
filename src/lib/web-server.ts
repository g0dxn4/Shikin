import { getErrorMessage } from '@/lib/errors'

export interface WebServerSettings {
  enabled: boolean
  port: number
}

export interface WebServerStatus {
  running: boolean
  port: number | null
  error: string | null
}

interface TauriCoreModule {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>
}

async function invokeWebServerStatus(
  command: string,
  args?: Record<string, unknown>
): Promise<WebServerStatus> {
  const { invoke } = (await import('@tauri-apps/api/core')) as TauriCoreModule
  const status = await invoke<WebServerStatus>(command, args)
  if (status.error?.startsWith('{')) status.error = getErrorMessage(status.error)
  return status
}

export function getWebServerStatus(): Promise<WebServerStatus> {
  return invokeWebServerStatus('get_web_server_status')
}

export function applyWebServerSettings(settings: WebServerSettings): Promise<WebServerStatus> {
  return invokeWebServerStatus('apply_web_server_settings', {
    enabled: settings.enabled,
    port: settings.port,
  })
}
