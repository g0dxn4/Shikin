import { useEffect, useState } from 'react'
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

  const selectTab = (next: ReportsTab) => {
    if (next === tab) return
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      if (next === 'overview') params.delete('tab')
      else params.set('tab', next)
      return params
    })
  }

  return (
    <div className="page-content min-w-0">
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
        className="page-content min-w-0"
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
