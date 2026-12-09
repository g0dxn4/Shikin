import { useEffect, useState } from 'react'

/** The longest a finished page waits for slower sections before showing what it has. */
export const REVEAL_CAP_MS = 400

/**
 * Whether a page that had to load first should show its sections yet. After the first load the
 * page waits for its pending sections so they appear together as one screen; a section still
 * pending after {@link REVEAL_CAP_MS} arrives later in its reserved space. A page whose data was
 * already at hand when it opened shows at once, and once shown it never goes back.
 */
export function useRevealTogether(firstLoad: boolean, sectionsPending: boolean): boolean {
  const [revealed, setRevealed] = useState(!firstLoad)
  const [capped, setCapped] = useState(false)
  if (!revealed && !firstLoad && (!sectionsPending || capped)) setRevealed(true)
  const waiting = !revealed && !firstLoad
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setCapped(true), REVEAL_CAP_MS)
    return () => window.clearTimeout(timer)
  }, [waiting])
  return revealed && !firstLoad
}
