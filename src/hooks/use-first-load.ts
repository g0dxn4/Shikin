import { useState } from 'react'

/**
 * Whether a view shows its first-load placeholder: only while loading with nothing to show yet.
 * Data already at hand (a revisit) shows at once, and once a read has settled, later re-reads
 * keep the content on screen (marked busy by the caller) instead of returning to the placeholder.
 */
export function useFirstLoad(isLoading: boolean, hasData: boolean): boolean {
  const [wasLoading, setWasLoading] = useState(isLoading)
  const [settled, setSettled] = useState(false)
  if (wasLoading !== isLoading) {
    setWasLoading(isLoading)
    if (!isLoading) setSettled(true)
  }
  return isLoading && !settled && !hasData
}
