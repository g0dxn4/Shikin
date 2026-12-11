import i18next from 'i18next'

function parseErrorPayload(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    return body
  }
}

function hasErrorDetails(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function rawMessageFor(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : error
  return typeof message === 'string' && message.trim() ? message : undefined
}

export function isCorruptDatabaseError(error: unknown): boolean {
  const message = rawMessageFor(error)
  const payload = message ? parseErrorPayload(message) : error
  return hasErrorDetails(payload) && payload.code === 'DATABASE_CORRUPT'
}

function getErrorDetail(payload: unknown): string | undefined {
  if (typeof payload === 'string') return payload.trim() ? payload : undefined

  if (!hasErrorDetails(payload)) return undefined
  const message = payload.error ?? payload.message
  if (typeof message !== 'string' || !message.trim()) return undefined

  const { code, path } = payload
  if (
    typeof code === 'string' &&
    /^(DATABASE_(CORRUPT|FOREIGN_KEYS)|RESTORE_[A-Z_]+|HOSTED_REAP_UNVERIFIED)$/.test(code)
  ) {
    return (
      i18next.t(`data.restoreErrors.${code}`, {
        ns: 'settings',
        path: typeof path === 'string' ? path : 'shikin.db.restore.lock',
        defaultValue: message,
      }) ?? message
    )
  }
  return message
}

export function getErrorMessage(error: unknown, fallback = 'Unknown error'): string {
  const rawMessage = rawMessageFor(error)
  if (!rawMessage) return getErrorDetail(error) ?? fallback

  if (/Cannot reach data server/i.test(rawMessage)) {
    return 'Unable to connect to the local data service.'
  }

  const response = rawMessage.match(
    /(?:DB request|Import|Export) failed(?:\s*\(\d+\))?:\s*([\s\S]*)$/i
  )
  if (response) {
    const body = response[1]?.trim()
    return (
      (body && (getErrorDetail(parseErrorPayload(body)) ?? body)) || 'A database request failed.'
    )
  }

  if (/Storage request failed/i.test(rawMessage)) {
    return 'A settings request failed.'
  }

  if (/Failed to (write|create|remove) file/i.test(rawMessage)) {
    return 'A file operation failed.'
  }

  return rawMessage.trimStart().startsWith('{')
    ? (getErrorDetail(parseErrorPayload(rawMessage)) ?? rawMessage)
    : rawMessage
}
