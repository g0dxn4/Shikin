import { createContext, useContext, useId, useLayoutEffect } from 'react'

export interface PageReadiness {
  report: (id: string, ready: boolean) => void
}

export const PageReadinessContext = createContext<PageReadiness | null>(null)

/**
 * Tells the app shell whether this part of a newly opened page has its first read on screen.
 * Until every reporting part is ready (or a short cap passes), the shell keeps showing the page
 * the user came from, so moving between pages never passes through a blank or placeholder frame.
 */
export function usePageReady(ready: boolean) {
  const readiness = useContext(PageReadinessContext)
  const id = useId()
  useLayoutEffect(() => {
    readiness?.report(id, ready)
  }, [readiness, id, ready])
  useLayoutEffect(() => () => readiness?.report(id, true), [readiness, id])
}
