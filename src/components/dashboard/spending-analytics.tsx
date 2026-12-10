import { useRef, useState, type KeyboardEvent } from 'react'
import { useFirstLoad } from '@/hooks/use-first-load'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import type { TFunction } from 'i18next'
import { AlertTriangle, Info } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ConversionState, DashboardAnalyticsResult } from '@/lib/dashboard-analytics'
import { OverviewCashFlow } from './overview-cash-flow'
import { SpendingPacePanel } from './spending-pace-panel'
import { SpendingTrendPanel } from './spending-trend-panel'
import { SpendingCategoriesPanel } from './spending-categories-panel'

type SpendingMode = 'pace' | 'trend' | 'categories' | 'cashflow'

const STORAGE_KEY = 'shikin_dashboard_spending_mode'
const MODES: SpendingMode[] = ['pace', 'trend', 'categories', 'cashflow']

function readStoredMode(): SpendingMode | null {
  try {
    if (typeof window === 'undefined') return null
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'pace' || raw === 'trend' || raw === 'categories' || raw === 'cashflow') return raw
  } catch {
    // Guarded access: ignore storage failures.
  }
  return null
}

function writeStoredMode(mode: SpendingMode): void {
  try {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // Guarded access: ignore storage failures.
  }
}

function conversionForMode(
  analytics: DashboardAnalyticsResult,
  mode: SpendingMode
): ConversionState {
  if (mode === 'pace') return analytics.pace.conversion
  if (mode === 'categories') return analytics.categories.conversion
  return analytics.trend.conversion
}

interface SpendingAnalyticsProps {
  analytics: DashboardAnalyticsResult | null
  isLoading: boolean
  /** The data shown comes from an earlier read while a fresh one is in flight. */
  refreshing?: boolean
  dataError?: string | null
  categoriesError?: string | null
}

export function SpendingAnalytics({
  analytics,
  isLoading,
  refreshing = false,
  dataError = null,
  categoriesError = null,
}: SpendingAnalyticsProps) {
  const { t } = useTranslation('dashboard')
  const [mode, setMode] = useState<SpendingMode>(() => readStoredMode() ?? 'pace')
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  // The placeholder covers the first read only; a re-read keeps the shown panel.
  const placeholder = useFirstLoad(isLoading, false) || !analytics

  const handleSetMode = (next: SpendingMode) => {
    setMode(next)
    writeStoredMode(next)
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % MODES.length
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + MODES.length) % MODES.length
    }
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = MODES.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    handleSetMode(MODES[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  const conversion = analytics ? conversionForMode(analytics, mode) : null
  const displayCurrency = conversion?.currency ?? ''
  const categoriesUnavailable = mode === 'categories' && categoriesError
  const conversionNotice = conversion ? getLocalizedConversionNotice(conversion, t) : null

  return (
    <section aria-labelledby="spending-analytics-heading" className="flex min-h-0 flex-1 flex-col">
      <div className="border-border mb-3 grid shrink-0 gap-3 border-b pb-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 lg:block">
            <h2 id="spending-analytics-heading" className="text-base font-semibold">
              {t('analytics.spendingAndCashFlow')}
            </h2>
            <Link
              to="/transactions"
              className="text-accent hover:text-accent/80 focus-visible:ring-ring shrink-0 rounded-sm text-xs font-semibold underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none lg:hidden"
            >
              {t('charts.drilldownTransactions')}
            </Link>
          </div>
          {analytics ? (
            <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
              {analytics.preferredCurrency ? (
                <span className="border-border bg-muted text-foreground inline-flex min-h-6 max-w-full items-center rounded-full border px-2 text-xs font-semibold tracking-wide">
                  {analytics.preferredCurrency}
                </span>
              ) : (
                <span
                  role="status"
                  className="border-warning/40 bg-warning/10 text-warning inline-flex min-h-6 max-w-full items-center rounded-full border px-2 text-xs font-semibold"
                >
                  {t('analytics.currencyUnconfigured')}
                </span>
              )}
              <details className="min-w-0">
                <summary className="text-accent focus-visible:ring-ring inline-flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-md px-1 text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none sm:min-h-8 [&::-webkit-details-marker]:hidden">
                  <Info size={13} aria-hidden="true" />
                  {t('analytics.rateBasis')}
                </summary>
                <p className="text-muted-foreground mt-1 max-w-prose text-xs leading-snug">
                  {analytics.preferredCurrency
                    ? t('analytics.datedManualFx', { currency: analytics.preferredCurrency })
                    : t('analytics.datedManualFxUnconfigured')}
                </p>
              </details>
            </div>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-1 items-center justify-between gap-3 lg:flex-none lg:justify-end">
          <Link
            to="/transactions"
            className="text-accent hover:text-accent/80 focus-visible:ring-ring hidden shrink-0 rounded-sm text-xs font-semibold underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none lg:block"
          >
            {t('charts.drilldownTransactions')}
          </Link>
          <div
            className="native-segmented grid w-full min-w-0 grid-cols-2 sm:grid-cols-4 lg:w-auto"
            role="tablist"
            aria-label={t('analytics.spendingModes')}
          >
            {MODES.map((tabMode, index) => (
              <button
                key={tabMode}
                ref={(element) => {
                  tabRefs.current[index] = element
                }}
                id={`spending-${tabMode}-tab`}
                type="button"
                role="tab"
                aria-selected={mode === tabMode}
                aria-controls={`spending-${tabMode}-panel`}
                tabIndex={mode === tabMode ? 0 : -1}
                disabled={placeholder}
                onClick={() => handleSetMode(tabMode)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                className={cn(
                  'min-h-11 min-w-0 px-2.5 text-center text-xs whitespace-normal sm:min-h-9',
                  placeholder && 'cursor-not-allowed opacity-60'
                )}
              >
                <span className="block [overflow-wrap:anywhere]">{t(`analytics.${tabMode}`)}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        id={`spending-${mode}-panel`}
        role="tabpanel"
        aria-labelledby={`spending-${mode}-tab`}
        aria-busy={(refreshing && !placeholder) || undefined}
        className="refresh-hold flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {placeholder ? (
          <div className="skeleton min-h-60 flex-1 rounded-xl" role="status">
            <span className="sr-only">{t('analytics.loading')}</span>
          </div>
        ) : dataError ? (
          <PanelMessage role="alert">
            {t('analytics.sourceUnavailable')}: {dataError}
          </PanelMessage>
        ) : categoriesUnavailable ? (
          <PanelMessage role="alert">
            {t('analytics.categoriesUnavailable')}: {categoriesError}
          </PanelMessage>
        ) : conversion?.kind !== 'complete' ? (
          <PanelMessage role="alert">
            {conversionNotice ?? t('analytics.noEligibleData')}
          </PanelMessage>
        ) : mode === 'pace' ? (
          <SpendingPacePanel
            pace={analytics.pace}
            displayCurrency={displayCurrency}
            notice={null}
          />
        ) : mode === 'trend' ? (
          <SpendingTrendPanel
            trend={analytics.trend}
            displayCurrency={displayCurrency}
            notice={null}
          />
        ) : mode === 'categories' ? (
          <SpendingCategoriesPanel
            categories={analytics.categories}
            displayCurrency={displayCurrency}
            notice={null}
          />
        ) : (
          <OverviewCashFlow
            months={analytics.trend.months.slice(-6)}
            displayCurrency={displayCurrency}
            embedded
          />
        )}
      </div>
    </section>
  )
}

function PanelMessage({ children, role }: { children: React.ReactNode; role: 'alert' | 'status' }) {
  return (
    <div className="native-callout" data-tone="warning" role={role}>
      <AlertTriangle aria-hidden="true" />
      <p className="max-w-prose min-w-0 text-sm">{children}</p>
    </div>
  )
}

function getLocalizedConversionNotice(
  conversion: ConversionState,
  t: TFunction<'dashboard'>
): string | null {
  if (conversion.kind === 'complete') return null
  if (conversion.kind === 'fallback') {
    return t('analytics.fallbackCurrency', {
      currency: conversion.currency,
      target: conversion.missingTarget,
    })
  }
  if (conversion.reason === 'main_currency_unconfigured') return t('currency.mainRequired')
  if (conversion.reason === 'invalid_currency_data') return t('currency.invalidEvidence')
  if (conversion.reason === 'invalid_category_allocations') {
    return t('analytics.invalidCategoryAllocations')
  }
  if (conversion.reason === 'ambiguous_repayment') return t('currency.ambiguousRepayments')
  if (conversion.missingCurrencies.length > 0) {
    return t('currency.missingDatedRates', {
      currencies: conversion.missingCurrencies.join(', '),
    })
  }
  return t('currency.derivedUnavailable')
}
