interface BridgeRequestLike {
  method?: string
  headers?: Record<string, string | string[] | undefined>
}

interface HostedHostPolicy {
  readonly port: string
  readonly allowedHosts: readonly {
    host: string
    hostname: string
    port: string
    hasPort: boolean
  }[]
}

export const BRIDGE_ALLOWED_ORIGIN: string
export const BRIDGE_HEADER_NAME: string
export const BRIDGE_TOKEN_ENV: string
export const BRIDGE_ALLOW_HEADERS: string[]
export const HOSTED_ALLOWED_HOSTS_ENV: string
export function getBridgeToken(env?: Record<string, string | undefined>): string
export function safePath(base: string, userPath: string): string
export function safePathNoSymlinks(
  base: string,
  userPath: string,
  options?: { allowMissing?: boolean }
): string
export function safeNotebookPath(
  appDataDir: string,
  notebookDir: string,
  userPath: string,
  options?: { allowMissing?: boolean }
): string
export function createHostedHostPolicy(options: {
  port: number | string
  allowedHosts?: string
}): HostedHostPolicy
export function validateBridgeRequest(req: BridgeRequestLike, expectedToken?: string): string | null
export function validateBridgePreflight(req: BridgeRequestLike): string | null
export function validateHostedHost(req: BridgeRequestLike, policy: HostedHostPolicy): string | null
export function validateHostedRequest(
  req: BridgeRequestLike,
  policy: HostedHostPolicy
): string | null
export function buildBridgeCorsHeaders(extraHeaders?: Record<string, string>): Record<string, string>
