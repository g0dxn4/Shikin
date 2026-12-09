import { lazy, type ComponentType } from 'react'

/**
 * A route page whose module can be fetched before anyone goes there. Once fetched it renders
 * directly, so arriving at the page never suspends on its chunk and never shows the fallback.
 */
function routePage(load: () => Promise<ComponentType>) {
  let component: ComponentType | null = null
  let pending: Promise<ComponentType> | null = null
  const preload = () =>
    (pending ??= load().then(
      (loaded) => (component = loaded),
      (error: unknown) => {
        // A failed fetch is tried again by the next preload or visit.
        pending = null
        throw error
      }
    ))
  const Deferred = lazy(() => preload().then((loaded) => ({ default: loaded })))
  function Page() {
    const Loaded = component
    return Loaded ? <Loaded /> : <Deferred />
  }
  return { Page, preload }
}

export const ROUTE_PAGES = {
  '/': routePage(() => import('@/pages/dashboard').then((m) => m.Dashboard)),
  '/transactions': routePage(() => import('@/pages/transactions').then((m) => m.Transactions)),
  '/accounts': routePage(() => import('@/pages/accounts').then((m) => m.Accounts)),
  '/investments': routePage(() => import('@/pages/investments').then((m) => m.Investments)),
  '/budgets': routePage(() => import('@/pages/budgets').then((m) => m.Budgets)),
  '/reports': routePage(() => import('@/pages/reports').then((m) => m.ReportsPage)),
  '/settings': routePage(() => import('@/pages/settings').then((m) => m.SettingsPage)),
}

/**
 * Fetches the page at `pathname` at once, then every other page while the browser is idle, so
 * moving between pages never waits on a chunk. A failed fetch surfaces only on a visit.
 */
export function preloadRoutePages(pathname: string) {
  const quiet = (page: { preload: () => Promise<unknown> }) => void page.preload().catch(() => {})
  const current = Object.entries(ROUTE_PAGES).find(([path]) => path === pathname)
  if (current) quiet(current[1])
  const rest = () => Object.values(ROUTE_PAGES).forEach(quiet)
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(rest, { timeout: 2000 })
  } else {
    window.setTimeout(rest, 500)
  }
}
