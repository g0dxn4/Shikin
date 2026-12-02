import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, Navigate, Route, Routes, createBrowserRouter } from 'react-router'
// The DOM provider injects ReactDOM.flushSync, so `navigate(…, { flushSync: true })` renders at
// once; the core provider would fall back to a transition.
import { RouterProvider } from 'react-router/dom'
import { useTranslation } from 'react-i18next'
import { Toaster } from 'sonner'
import { ErrorBoundary } from '@/components/error-boundary'
import { AppShell } from '@/components/layout/app-shell'
import { ErrorBanner } from '@/components/ui/error-banner'
import { LoadingSpinner } from '@/components/ui/loading-spinner'
import {
  OneClickUpdateCard,
  type OneClickUpdatePhase,
} from '@/components/update/one-click-update-card'
import { useUpdateDownloadProgress } from '@/hooks/use-update-download-progress'
import { getErrorMessage } from '@/lib/errors'
import { useRecurringStore } from '@/stores/recurring-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { useAccountStore } from '@/stores/account-store'
import { useNetWorthStore } from '@/stores/net-worth-store'
import { initPriceScheduler, stopPriceScheduler } from '@/lib/price-scheduler'
import {
  getAvailableUpdate,
  installUpdate,
  relaunchToApplyUpdate,
  type AvailableUpdate,
} from '@/lib/updater'
import '@/i18n'
import '@/styles/globals.css'

const Dashboard = lazy(() => import('@/pages/dashboard').then((m) => ({ default: m.Dashboard })))
const Transactions = lazy(() =>
  import('@/pages/transactions').then((m) => ({ default: m.Transactions }))
)
const Accounts = lazy(() => import('@/pages/accounts').then((m) => ({ default: m.Accounts })))
const Budgets = lazy(() => import('@/pages/budgets').then((m) => ({ default: m.Budgets })))
const Investments = lazy(() =>
  import('@/pages/investments').then((m) => ({ default: m.Investments }))
)
const SettingsPage = lazy(() =>
  import('@/pages/settings').then((m) => ({ default: m.SettingsPage }))
)
const ReportsPage = lazy(() => import('@/pages/reports').then((m) => ({ default: m.ReportsPage })))

/** Old addresses of pages that became tabs or sections, or were retired, and where they land now. */
const REDIRECTS = [
  ['/insights', '/reports'],
  ['/bills', '/transactions?tab=upcoming'],
  ['/bill-calendar', '/transactions?tab=upcoming'],
  ['/goals', '/budgets?tab=goals'],
  ['/net-worth', '/reports?tab=net-worth'],
  ['/spending-heatmap', '/reports?tab=heatmap'],
  ['/categories', '/settings?section=categories'],
  ['/spending-insights', '/reports'],
  ['/forecast', '/'],
  ['/debt-payoff', '/budgets'],
  ['/receivables', '/accounts'],
  ['/extensions', '/settings'],
] as const

/** Route table: five places, Settings, and Investments (reached from Accounts and Home). */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/transactions" element={<Transactions />} />
        <Route path="/accounts" element={<Accounts />} />
        <Route path="/investments" element={<Investments />} />
        <Route path="/budgets" element={<Budgets />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        {REDIRECTS.map(([from, to]) => (
          <Route key={from} path={from} element={<Navigate replace to={to} />} />
        ))}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}

/** Startup work, app-wide banners and the routes, inside the router so they can link. */
function AppFrame() {
  const { t } = useTranslation('common')
  const [startupErrors, setStartupErrors] = useState<Record<string, string>>({})
  const [startupInProgress, setStartupInProgress] = useState(false)
  const [startupCompleted, setStartupCompleted] = useState(false)
  const [startupUpdate, setStartupUpdate] = useState<AvailableUpdate | null>(null)
  const [updatePromptDismissed, setUpdatePromptDismissed] = useState(false)
  const [updatePhase, setUpdatePhase] = useState<OneClickUpdatePhase>('available')
  const [updateError, setUpdateError] = useState<string | null>(null)
  const { downloadedBytes, downloadTotalBytes, resetDownloadProgress, onDownloadProgress } =
    useUpdateDownloadProgress()
  const [readyUpdateVersion, setReadyUpdateVersion] = useState<string | null>(null)
  const startupInFlightRef = useRef(false)
  const updateCheckInFlightRef = useRef(false)
  const updateInFlightRef = useRef(false)
  const readyUpdateVersionRef = useRef<string | null>(null)
  const materializeTransactions = useRecurringStore((s) => s.materializeTransactions)
  const recurringRefreshWarning = useRecurringStore((s) => s.refreshWarning)
  const loadRates = useCurrencyStore((s) => s.loadRates)
  const mainCurrency = useCurrencyStore((s) => s.mainCurrency)
  const fetchAccounts = useAccountStore((s) => s.fetch)
  const snapshotBalances = useAccountStore((s) => s.snapshotBalances)
  const refreshNetWorth = useNetWorthStore((s) => s.refresh)

  const clearStartupError = useCallback((key: string) => {
    setStartupErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }, [])

  const reportStartupError = useCallback((key: string, label: string, error: unknown) => {
    const message = `${label}: ${getErrorMessage(error)}`
    console.warn(`[startup] ${label}`, error)
    setStartupErrors((current) => {
      if (current[key] === message) return current
      return { ...current, [key]: message }
    })
  }, [])

  const checkStartupUpdate = useCallback(async () => {
    if (
      updateCheckInFlightRef.current ||
      updateInFlightRef.current ||
      readyUpdateVersionRef.current
    )
      return
    updateCheckInFlightRef.current = true

    try {
      const update = await getAvailableUpdate()
      if (!update || update.version === readyUpdateVersionRef.current) return

      setStartupUpdate(update)
      readyUpdateVersionRef.current = null
      setReadyUpdateVersion(null)
      setUpdatePhase('available')
      setUpdateError(null)
      resetDownloadProgress()
      setUpdatePromptDismissed(false)
    } catch (error) {
      console.error('Update check failed:', getErrorMessage(error))
    } finally {
      updateCheckInFlightRef.current = false
    }
  }, [resetDownloadProgress])

  const restartForStartupUpdate = useCallback(async () => {
    setUpdatePhase('restarting')
    setUpdateError(null)

    try {
      await relaunchToApplyUpdate()
    } catch (error) {
      setUpdateError(getErrorMessage(error))
      setUpdatePhase('error')
    }
  }, [])

  const installAndRestartStartupUpdate = useCallback(async () => {
    if (updateInFlightRef.current) return

    if (readyUpdateVersionRef.current) {
      updateInFlightRef.current = true
      try {
        await restartForStartupUpdate()
      } finally {
        updateInFlightRef.current = false
      }
      return
    }

    if (!startupUpdate) return

    updateInFlightRef.current = true
    setUpdatePhase('downloading')
    setUpdateError(null)
    resetDownloadProgress()

    try {
      const version = startupUpdate.version
      await installUpdate(startupUpdate, onDownloadProgress)
      readyUpdateVersionRef.current = version
      setReadyUpdateVersion(version)
      setUpdatePhase('ready')
      await restartForStartupUpdate()
    } catch (error) {
      setUpdateError(getErrorMessage(error))
      setUpdatePhase('error')
    } finally {
      updateInFlightRef.current = false
    }
  }, [onDownloadProgress, resetDownloadProgress, restartForStartupUpdate, startupUpdate])

  const runStartupTasks = useCallback(() => {
    if (startupInFlightRef.current) return
    startupInFlightRef.current = true
    setStartupCompleted(false)
    setStartupInProgress(true)

    const recurringTask = materializeTransactions()
      .then(() => clearStartupError('recurring'))
      .catch((error) =>
        reportStartupError('recurring', 'Recurring transactions could not be prepared', error)
      )

    const rateTask = loadRates()
      .then(() => clearStartupError('rates'))
      .catch((error) =>
        reportStartupError(
          'rates',
          'Currency settings and manual exchange rates could not be loaded',
          error
        )
      )

    const accountTask = recurringTask
      .then(() => fetchAccounts())
      .then(() => {
        clearStartupError('accounts')

        return Promise.allSettled([
          snapshotBalances()
            .then(() => clearStartupError('snapshots'))
            .catch((error) =>
              reportStartupError('snapshots', 'Balance snapshots could not be updated', error)
            ),
          refreshNetWorth()
            .then(() => clearStartupError('netWorth'))
            .catch((error) =>
              reportStartupError('netWorth', 'Net worth data could not be refreshed', error)
            ),
        ])
      })
      .catch((error) => reportStartupError('accounts', 'Accounts could not be loaded', error))

    void Promise.allSettled([recurringTask, rateTask, accountTask]).finally(() => {
      startupInFlightRef.current = false
      setStartupInProgress(false)
      setStartupCompleted(true)
    })

    void checkStartupUpdate()
  }, [
    loadRates,
    checkStartupUpdate,
    clearStartupError,
    fetchAccounts,
    materializeTransactions,
    refreshNetWorth,
    reportStartupError,
    snapshotBalances,
  ])

  useEffect(() => {
    initPriceScheduler()
    const startupTimer = window.setTimeout(() => {
      void runStartupTasks()
    }, 0)

    return () => {
      window.clearTimeout(startupTimer)
      stopPriceScheduler()
    }
  }, [runStartupTasks])

  const startupMessages = Object.values(startupErrors)
  const startupState = startupInProgress
    ? 'running'
    : !startupCompleted
      ? 'pending'
      : startupMessages.length > 0
        ? 'error'
        : 'ready'

  return (
    <div
      className="relative flex h-full min-h-0 flex-col overflow-hidden"
      data-startup-state={startupState}
    >
      {startupCompleted && mainCurrency === null && (
        <div
          className="border-warning/30 bg-warning/10 shrink-0 border-b px-4 py-3"
          data-currency-setup-banner
        >
          <div className="mx-auto flex max-w-5xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-semibold">{t('currencySetup.title')}</p>
              <p className="text-muted-foreground mt-0.5 text-xs">
                {t('currencySetup.description')}
              </p>
            </div>
            <Link
              to="/settings?section=money#main-currency"
              className="border-warning/40 bg-background hover:bg-muted focus-visible:ring-ring inline-flex min-h-9 shrink-0 items-center justify-center rounded-lg border px-3 text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none"
            >
              {t('currencySetup.action')}
            </Link>
          </div>
        </div>
      )}

      {startupCompleted && recurringRefreshWarning && (
        <div
          role="status"
          className="border-warning/30 bg-warning/10 shrink-0 border-b px-4 py-3"
          data-recurring-refresh-warning
        >
          <div className="mx-auto max-w-5xl break-words">
            <p className="text-sm font-semibold">{t('recurringRefreshWarning.title')}</p>
            <p className="mt-0.5 text-xs">
              {t('recurringRefreshWarning.description', { error: recurringRefreshWarning })}
            </p>
          </div>
        </div>
      )}

      {startupMessages.length > 0 && (
        <div
          className="pointer-events-none sticky top-0 z-50 shrink-0 px-4 pt-4 sm:fixed sm:inset-x-0 sm:top-4 sm:pt-0"
          data-startup-error-banner
        >
          <div className="pointer-events-auto mx-auto max-w-3xl">
            <ErrorBanner
              title="Startup tasks need attention"
              messages={startupMessages}
              retryLabel={startupInProgress ? 'Retrying...' : 'Retry startup'}
              onRetry={startupInProgress ? undefined : runStartupTasks}
            />
          </div>
        </div>
      )}

      {startupUpdate &&
        (!updatePromptDismissed ||
          updatePhase === 'downloading' ||
          updatePhase === 'restarting') && (
          <OneClickUpdateCard
            version={readyUpdateVersion ?? startupUpdate.version}
            phase={updatePhase}
            error={updateError}
            downloadedBytes={downloadedBytes}
            totalBytes={downloadTotalBytes}
            readyToRestart={Boolean(readyUpdateVersion)}
            onUpdateAndRestart={() => {
              void installAndRestartStartupUpdate()
            }}
            onDismiss={() => setUpdatePromptDismissed(true)}
          />
        )}

      <Suspense fallback={<LoadingSpinner />}>
        <AppRoutes />
      </Suspense>
    </div>
  )
}

/**
 * A data router keeps the existing `<Routes>` and lets a screen hold navigation (Back, Forward,
 * links) while it has unsaved work.
 */
const router = createBrowserRouter([
  {
    path: '*',
    element: (
      <ErrorBoundary>
        <AppFrame />
      </ErrorBoundary>
    ),
  },
])

export default function App() {
  return (
    <ErrorBoundary>
      <RouterProvider router={router} />
      <Toaster
        position="bottom-right"
        theme="system"
        toastOptions={{
          style: {
            background: 'var(--color-popover)',
            border: '1px solid var(--color-border)',
            color: 'var(--color-popover-foreground)',
            borderRadius: 'var(--radius-lg)',
            boxShadow: 'var(--shadow-dialog)',
          },
        }}
      />
    </ErrorBoundary>
  )
}
