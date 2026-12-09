import { useState } from 'react'

/**
 * The value while `settled`; otherwise the last value that was settled under the same `key`, so
 * a view keeps what it showed (marked as updating) while its replacement is read, instead of
 * blanking. A different `key` (another currency or authority) never inherits a held value.
 */
export function useHeldValue<T>(value: T, settled: boolean, key: string): T | undefined {
  const [held, setHeld] = useState<{ value: T; key: string } | null>(
    settled ? { value, key } : null
  )
  if (settled && (held?.value !== value || held.key !== key)) setHeld({ value, key })
  if (settled) return value
  return held?.key === key ? held.value : undefined
}
