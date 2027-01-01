import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { PageToolbar } from '@/components/ui/native-layout'
import { HeatmapView } from '@/components/reports/heatmap-view'
import { ReportsOverview } from '@/components/reports/reports-overview'
import { ReportsTabs } from '@/components/reports/reports-tabs'
import {
  readReportsTab,
  reportsPanelId,
  reportsTabId,
  type ReportsTab,
} from '@/components/reports/reports-tab-location'
import { NetWorthView } from '@/components/net-worth/net-worth-view'
import { isTauri } from '@/lib/runtime'
import { cn } from '@/lib/utils'

/**
 * From xl the page is at least the window's height below the desktop title bar, when there is
 * one, so a tab's main visual can take the spare height instead of leaving a blank band.
 */
const WINDOW_HEIGHT_FLOOR = isTauri
  ? 'xl:min-h-[calc(100dvh-6.25rem)]'
  : 'xl:min-h-[calc(100dvh-3.75rem)]'

/**
 * Reports: Overview, Net worth, and Heatmap tabs held in `?tab=`, so Back and Forward switch
 * them. Each tab owns its filters and portals its own controls into the shared tab row.
 */
export function ReportsPage() {
  const { t } = useTranslation('analytics')
  const [searchParams, setSearchParams] = useSearchParams()
  const rawTab = searchParams.get('tab')
  const tab = readReportsTab(rawTab)
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null)

  // An unknown or redundant `?tab=` is rewritten once, without a history entry.
  useEffect(() => {
    if (rawTab === null || rawTab === tab) return
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete('tab')
        return next
      },
      { replace: true }
    )
  }, [rawTab, tab, setSearchParams])

  // Keyboard focus can move twice before the router renders the first navigation.
  // Compare against the latest request, then resync on committed Back/Forward changes.
  const requestedTab = useRef(tab)
  useLayoutEffect(() => {
    requestedTab.current = tab
  }, [tab])

  const selectTab = (next: ReportsTab) => {
    if (next === requestedTab.current) return
    requestedTab.current = next
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      if (next === 'overview') params.delete('tab')
      else params.set('tab', next)
      return params
    })
  }

  return (
    <div className={cn('page-content min-w-0', WINDOW_HEIGHT_FLOOR)}>
      <PageToolbar
        className="max-sm:flex-col max-sm:items-stretch"
        leading={
          <ReportsTabs
            label={t('tabs.label')}
            value={tab}
            labels={{
              overview: t('tabs.overview'),
              'net-worth': t('tabs.netWorth'),
              heatmap: t('tabs.heatmap'),
            }}
            onChange={selectTab}
          />
        }
        actions={<div ref={setActionsSlot} className="contents" />}
      />
      <div
        id={reportsPanelId(tab)}
        role="tabpanel"
        aria-labelledby={reportsTabId(tab)}
        className="page-content min-w-0 xl:flex-1"
      >
        {tab === 'net-worth' ? (
          <NetWorthView actionsSlot={actionsSlot} />
        ) : tab === 'heatmap' ? (
          <HeatmapView actionsSlot={actionsSlot} />
        ) : (
          <ReportsOverview actionsSlot={actionsSlot} />
        )}
      </div>
    </div>
  )
}
