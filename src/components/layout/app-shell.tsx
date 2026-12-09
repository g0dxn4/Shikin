import { lazy, Suspense, useLayoutEffect, useRef } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Sidebar } from './sidebar'
import { BottomNav, MobileHeader } from './bottom-nav'
import { getNavigationLocation, SETTINGS_PLACE } from './navigation-model'
import { LoadingSpinner } from '@/components/ui/loading-spinner'
import { TauriTitleBar } from '@/components/layout/tauri-title-bar'

const AccountDialog = lazy(() =>
  import('@/components/accounts/account-dialog').then((module) => ({
    default: module.AccountDialog,
  }))
)
const TransactionDialog = lazy(() =>
  import('@/components/transactions/transaction-dialog').then((module) => ({
    default: module.TransactionDialog,
  }))
)
const RecurringRuleDialog = lazy(() =>
  import('@/components/transactions/recurring-rule-dialog').then((module) => ({
    default: module.RecurringRuleDialog,
  }))
)
const BudgetDialog = lazy(() =>
  import('@/components/budgets/budget-dialog').then((module) => ({ default: module.BudgetDialog }))
)
const GoalDialog = lazy(() =>
  import('@/components/goals/goal-dialog').then((module) => ({ default: module.GoalDialog }))
)

export function AppShell() {
  const { t } = useTranslation('common')
  const { pathname } = useLocation()
  const mainRef = useRef<HTMLElement>(null)
  const previousPathname = useRef(pathname)
  const current = getNavigationLocation(pathname)
  const routeLabel =
    current.page.path === SETTINGS_PLACE.path
      ? t('nav.preferences', 'Preferences')
      : t(current.page.labelKey, current.page.fallbackLabel)

  // A new page starts at its top and moves focus to the main region for screen readers. This runs
  // before paint, so the new page never shows a frame at the old scroll offset. The page itself is
  // replaced by its route; the main region and its loading boundary stay mounted, so moving
  // between pages swaps content in place instead of blanking the whole region.
  useLayoutEffect(() => {
    if (previousPathname.current === pathname) return
    previousPathname.current = pathname
    const main = mainRef.current
    if (!main) return
    main.scrollTop = 0
    main.focus({ preventScroll: true })
  }, [pathname])

  return (
    <div className="bg-background flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <a
        href="#main-content"
        className="bg-primary text-primary-foreground sr-only fixed top-4 left-4 z-[70] rounded-lg px-3 py-2 focus:not-sr-only"
        onClick={(event) => {
          event.preventDefault()
          mainRef.current?.focus({ preventScroll: true })
        }}
      >
        {t('navigation.skipToContent')}
      </a>
      <TauriTitleBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar current={current} />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <MobileHeader current={current} />
          <main
            id="main-content"
            ref={mainRef}
            tabIndex={-1}
            aria-labelledby="page-title"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain focus:outline-none"
          >
            <h1 id="page-title" className="sr-only">
              {routeLabel}
            </h1>
            <div className="p-4 sm:p-5 lg:p-7 lg:pb-8 2xl:px-10 min-[160rem]:px-12">
              <Suspense fallback={<LoadingSpinner className="min-h-64" />}>
                <Outlet />
              </Suspense>
            </div>
          </main>
          <BottomNav current={current} />
        </div>
      </div>
      <Suspense>
        <AccountDialog />
        <TransactionDialog />
        <RecurringRuleDialog />
        <BudgetDialog />
        <GoalDialog />
      </Suspense>
    </div>
  )
}
